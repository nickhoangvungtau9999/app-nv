// db/seed.js — node db/seed.js
const path = require('path');
const fs   = require('fs');
const { initDb } = require('./init');
const { importFile } = require('./importer');

const SEED_DIR = path.join(__dirname, '../seed-files');

(async () => {
  console.log('\n━━━ Casino Staff DB Seeder ━━━\n');
  await initDb();

  if (!fs.existsSync(SEED_DIR)) {
    fs.mkdirSync(SEED_DIR);
    console.log(`\n⚠  Created: ${SEED_DIR}`);
    console.log('   Copy your 4 Excel files there, then run this script again.\n');
    process.exit(0);
  }

  const files = fs.readdirSync(SEED_DIR).filter(f => /\.(xlsx|xls)$/i.test(f));
  if (!files.length) { console.log('No Excel files in seed-files\\'); process.exit(1); }

  // Import Employee first, then CCTV, then Warnings, then Attendance
  const ordered = [
    ...files.filter(f => /employee|staff/i.test(f)),
    ...files.filter(f => /cctv|daily/i.test(f)),
    ...files.filter(f => /warning/i.test(f)),
    ...files.filter(f => /attendance/i.test(f)),
    ...files.filter(f => /mentor/i.test(f)), // must come after employee — it only updates existing rows
    ...files.filter(f => !/employee|staff|cctv|daily|warning|attendance|mentor/i.test(f)),
  ];

  for (const f of ordered) {
    process.stdout.write(`  Importing ${f} ... `);
    try {
      const r = await importFile(path.join(SEED_DIR, f), null);
      if (r.ok) console.log(`✓  +${r.added} rows  (${r.skipped} skipped)`);
      else       console.log(`✗  ${r.error}`);
    } catch(e) { console.log(`✗  ${e.message}`); }
  }

  console.log('\n✓ Done. Run: node server.js\n');
  process.exit(0);
})();
