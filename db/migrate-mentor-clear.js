// db/migrate-mentor-clear.js
//
// One-time migration: the `employees.mentor` column used to store a free-text
// nickname typed by HR (e.g. "Alex", "Tommy", "Jenny") — these don't match any
// employee record, so "My Group" could never resolve them correctly.
//
// As of this update, `mentor` stores a real employee_id (chosen via dropdown
// in the app), so My Group can match it exactly. This script clears out any
// old value that is NOT a valid, existing employee_id — i.e. all the old
// nicknames — so the column starts clean. Admins then re-assign each
// employee's mentor via the dropdown on the Edit Employee screen.
//
// Safe to run on a live production DB:
//   - Read-only check first (dry run), prints what WOULD change.
//   - Pass --apply to actually write the changes.
//   - Idempotent: running it twice does nothing the second time.
//
// Usage:
//   node db/migrate-mentor-clear.js           # dry run, just reports
//   node db/migrate-mentor-clear.js --apply   # actually clears bad values

const { getDb, initDb } = require('./init');

const ID_RE = /^[0-9]+$/; // employee_id is always digits (e.g. "00154")

(async () => {
  const apply = process.argv.includes('--apply');
  console.log(`\n━━━ Mentor column cleanup (${apply ? 'APPLY' : 'DRY RUN'}) ━━━\n`);

  await initDb();
  const db = getDb();

  const all = await db('employees').select('id', 'name', 'mentor');
  const validIds = new Set(all.map(e => String(e.id)));

  const toClear = [];
  for (const e of all) {
    if (!e.mentor) continue; // already empty, nothing to do
    const raw = String(e.mentor).trim();
    const isValid = ID_RE.test(raw) && validIds.has(raw);
    if (!isValid) toClear.push({ id: e.id, name: e.name, old_mentor: raw });
  }

  console.log(`Total employees: ${all.length}`);
  console.log(`Employees with a mentor value to clear: ${toClear.length}\n`);

  if (toClear.length) {
    console.log('Sample of values being cleared (old nickname/text -> NULL):');
    toClear.slice(0, 15).forEach(r => console.log(`  #${r.id}  ${r.name}  —  "${r.old_mentor}"`));
    if (toClear.length > 15) console.log(`  ... and ${toClear.length - 15} more`);
  }

  if (!apply) {
    console.log('\nDry run only — no changes written. Re-run with --apply to clear these values.\n');
    process.exit(0);
  }

  const ids = toClear.map(r => r.id);
  if (ids.length) {
    await db('employees').whereIn('id', ids).update({ mentor: null });
  }
  console.log(`\n✓ Cleared mentor on ${toClear.length} employee record(s).`);
  console.log('  Admins can now re-assign mentors via the dropdown on the Edit Employee screen.\n');
  process.exit(0);
})().catch(e => {
  console.error('Migration failed:', e);
  process.exit(1);
});
