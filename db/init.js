// db/init.js — Knex + sqlite3 (no compile needed, prebuilt binaries)
const knex    = require('knex');
const bcrypt  = require('bcryptjs');
const path    = require('path');

const DB_PATH = path.join(__dirname, 'casino.db');

let _db = null;

function getDb() {
  if (!_db) {
    _db = knex({
      client: 'sqlite3',
      connection: { filename: DB_PATH },
      useNullAsDefault: true,
      pool: { min: 1, max: 1 }
    });
  }
  return _db;
}

async function initDb() {
  const db = getDb();

  await db.raw('PRAGMA journal_mode = WAL');
  await db.raw('PRAGMA foreign_keys = ON');

  // Helper: only create table if it doesn't exist yet
  async function createIfMissing(tableName, builder) {
    const exists = await db.schema.hasTable(tableName);
    if (!exists) await db.schema.createTable(tableName, builder);
  }

  await createIfMissing('users', t => {
    t.increments('id');
    t.string('username').unique().notNullable();
    t.string('password').notNullable();
    t.string('name').notNullable();
    t.string('role').defaultTo('user');
    t.string('employee_id'); // links to employees.id — determines this user's rank/position for incident visibility
    t.timestamp('created_at').defaultTo(db.fn.now());
  });

  await createIfMissing('employees', t => {
    t.string('id').primary();
    t.string('name'); t.string('position'); t.string('level');
    t.string('mentor'); t.string('email'); t.string('phone');
    t.string('hire_date'); t.string('last_work_date');
    t.string('status').defaultTo('Active');
    t.string('reward'); t.string('game_skills');
    t.string('professional_level'); t.string('pickup_point');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('updated_at').defaultTo(db.fn.now());
  });

  await createIfMissing('incidents', t => {
    t.string('id').primary();
    t.string('gaming_date'); t.string('incident_no');
    t.string('specific'); t.string('pos');
    t.string('employee_id'); t.string('nick_name');
    t.text('narrative'); t.string('location'); t.string('sublocation');
    t.string('action_taken'); t.string('by_id'); t.string('mgr_remark');
    // status lifecycle: Pending -> Reviewed -> Action Taken
    t.string('status').defaultTo('Pending');
    t.string('source_file');
    t.integer('reviewed_by'); t.timestamp('reviewed_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.timestamp('updated_at').defaultTo(db.fn.now());
  });

  // One row per employee disciplined within an incident_no group.
  // A single incident_no can have several employees; each can get a different
  // penalty, and not every related employee has to be actioned. error_type is
  // now optional — the inline per-employee Action Taken dropdown on the CCTV
  // Report page only picks a penalty, no error type. Old shape required
  // error_type; rebuild since the table is always empty right after a fresh
  // wipe/first boot (knex/sqlite3 can't just relax a NOT NULL in place).
  if (await db.schema.hasTable('incident_actions')) {
    const hasRows = (await db('incident_actions').count('* as n').first()).n > 0;
    if (!hasRows) await db.schema.dropTable('incident_actions');
  }
  await createIfMissing('incident_actions', t => {
    t.increments('id');
    t.string('incident_no').notNullable();
    t.string('employee_id').notNullable();
    t.string('error_type');                 // optional — Table Monitoring, Table Error, Payment Error, Serious Violation, Procedure Violation, Attendance/Administration, Security Breach, Fail to Follow Grooming Standard, Minor Error, Other
    t.string('penalty').notNullable();      // None, Spoken, Comment, 1st Counseling, 2nd Counseling, Verbal Warning, Written Warning, Final Written Warning, Suspension, Termination
    t.string('warning_id'); // FK to warnings.id when penalty >= Comment (None/Spoken never set this)
    t.text('remark');       // Ghi chú người dùng tự nhập khi ra quyết định (đặc biệt hữu ích khi escalate)
    t.integer('created_by');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_iact_incno ON incident_actions(incident_no)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_iact_emp   ON incident_actions(employee_id)');

  // Migration: add new columns to tables that may already exist from an older version
  async function addColIfMissing(table, col, builderFn) {
    const has = await db.schema.hasColumn(table, col);
    if (!has) await db.schema.alterTable(table, t => builderFn(t));
  }
  await addColIfMissing('users', 'employee_id', t => t.string('employee_id'));
  await addColIfMissing('incidents', 'reviewed_by', t => t.integer('reviewed_by'));
  await addColIfMissing('incidents', 'reviewed_at', t => t.timestamp('reviewed_at'));
  // "Incident Type" column from the CCTV Daily Record sheet (e.g. GAMING) —
  // was previously discarded on import, not just unshown in the UI.
  await addColIfMissing('incidents', 'incident_type', t => t.string('incident_type'));
  // New employee columns from the consolidated data_excel workbook ("Employee Info" sheet)
  await addColIfMissing('employees', 'promotion_date', t => t.string('promotion_date'));
  await addColIfMissing('employees', 'ad_user',        t => t.string('ad_user'));

  // Work history timeline per employee (imported from the "TG Transactions" sheet:
  // ID, Action Change, Effective Date, Position, Department). One row per career
  // event — Begin / transfer / promotion etc. Composite unique key makes re-imports
  // of the same workbook idempotent (duplicates are skipped, not doubled).
  await createIfMissing('work_history', t => {
    t.increments('id');
    t.string('employee_id').notNullable();
    t.string('action_change');     // Begin, Transfer, Promotion, ...
    t.string('effective_date');    // YYYY-MM-DD
    t.string('position');
    t.string('department');
    t.string('source_file');
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.unique(['employee_id','effective_date','action_change','position','department'], 'uq_workhist_row');
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_wh_emp  ON work_history(employee_id)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_wh_date ON work_history(effective_date)');

  await db.raw('CREATE INDEX IF NOT EXISTS idx_inc_emp    ON incidents(employee_id)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_inc_date   ON incidents(gaming_date)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_inc_status ON incidents(status)');

  await createIfMissing('incident_notes', t => {
    t.increments('id');
    t.string('incident_id'); t.integer('user_id');
    t.text('note');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_notes_inc ON incident_notes(incident_id)');

  // Training records — completed training courses / game-skill sign-offs per
  // employee (replaces the old computed "Violations" tab on the profile page).
  await createIfMissing('training_records', t => {
    t.increments('id');
    t.string('employee_id').notNullable();
    t.string('date_graduated');              // YYYY-MM-DD — date the training was completed
    t.string('game_or_skill').notNullable(); // e.g. "Baccarat", "Roulette", "Customer Service"
    t.text('remark');
    t.integer('created_by');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_train_emp ON training_records(employee_id)');

  // Awards / recognitions given to an employee.
  await createIfMissing('awards', t => {
    t.increments('id');
    t.string('employee_id').notNullable();
    t.string('award_name').notNullable();
    t.string('award_date');   // YYYY-MM-DD
    t.text('reason');
    t.integer('created_by');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_award_emp ON awards(employee_id)');

  await createIfMissing('warnings', t => {
    t.string('id').primary();
    t.string('employee_id'); t.string('employee_name');
    t.string('warning_ref'); t.string('subject'); // warning_ref = incident_no, subject = error_type
    t.string('location'); t.text('memo');
    // Chi tiết CCTV Report đi kèm — để sau này xem lại "bị warning vì lý do gì"
    // mà không phải lục lại incident gốc (incident có thể đã archive/xoá).
    t.string('penalty');       // None..Dismissal — mức action đã ra quyết định
    t.string('gaming_date');   // Ngày xảy ra sự việc (theo CCTV report gốc)
    t.string('sublocation');
    t.text('narrative');       // Mô tả chi tiết CCTV report gốc
    t.text('remark');          // Ghi chú người ra quyết định tự nhập
    t.string('active_until');  // YYYY-MM-DD — hết hiệu lực; NULL = không tính hiệu lực (vd Dismissal)
    t.string('created_by'); t.string('created_date');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await addColIfMissing('warnings', 'penalty',      t => t.string('penalty'));
  await addColIfMissing('warnings', 'gaming_date',  t => t.string('gaming_date'));
  await addColIfMissing('warnings', 'sublocation',  t => t.string('sublocation'));
  await addColIfMissing('warnings', 'narrative',    t => t.text('narrative'));
  await addColIfMissing('warnings', 'remark',       t => t.text('remark'));
  await addColIfMissing('warnings', 'active_until', t => t.string('active_until'));
  await addColIfMissing('incident_actions', 'remark', t => t.text('remark'));
  await db.raw('CREATE INDEX IF NOT EXISTS idx_wrn_emp ON warnings(employee_id)');

  await createIfMissing('import_log', t => {
    t.increments('id');
    t.string('filename'); t.string('file_type');
    t.integer('rows_added').defaultTo(0);
    t.integer('rows_skip').defaultTo(0);
    t.string('status'); t.text('error');
    t.integer('imported_by');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });

  // Performance notes on an employee (anyone logged in can add). `comment`
  // is the always-present human-readable composed text (kept for backward
  // compatibility with the old free-text version). `tag_type`/`criteria`/`note`
  // store the structured click-to-select data from the Performance tab:
  // tag_type = 'positive' | 'negative' | 'mixed' | null (old free-text entries),
  // criteria = JSON {positive:[...], negative:[...]} of the picked checklist items,
  // note = optional extra free text the user typed alongside the picks.
  await createIfMissing('employee_comments', t => {
    t.increments('id');
    t.string('employee_id').notNullable();
    t.text('comment').notNullable();
    t.integer('created_by');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_ecom_emp ON employee_comments(employee_id)');
  await addColIfMissing('employee_comments', 'tag_type', t => t.string('tag_type'));
  await addColIfMissing('employee_comments', 'criteria', t => t.text('criteria'));
  await addColIfMissing('employee_comments', 'note', t => t.text('note'));

  // Employee of the Month votes. One vote per voter per month (period = "YYYY-MM").
  // Only employees at level 1-3 (Dealer..Floater) are votable; voters must be logged-in users.
  await createIfMissing('eom_votes', t => {
    t.increments('id');
    t.string('period').notNullable();       // "YYYY-MM"
    t.integer('voter_user_id').notNullable();
    t.string('employee_id').notNullable();  // who they voted for
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.unique(['period', 'voter_user_id']);  // one vote per voter per month
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_eom_period ON eom_votes(period)');

  // Employee of the Month — final result, set/approved by admin per period.
  await createIfMissing('eom_results', t => {
    t.string('period').primary();           // "YYYY-MM"
    t.string('employee_id').notNullable();
    t.integer('approved_by');
    t.timestamp('approved_at').defaultTo(db.fn.now());
  });

  // Promotion proposals: a PIT Manager+ (level >= 4) proposes promoting someone
  // ranked below them; admin approves or rejects.
  await createIfMissing('promotion_votes', t => {
    t.increments('id');
    t.string('employee_id').notNullable();
    t.string('proposed_position');  // proposed new position/title (optional free text)
    t.text('reason');
    t.integer('proposed_by').notNullable();
    t.string('status').defaultTo('Pending'); // Pending -> Approved / Rejected
    t.integer('decided_by');
    t.timestamp('decided_at');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_promo_emp ON promotion_votes(employee_id)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_promo_status ON promotion_votes(status)');

  // ── Monthly Manager Vote (2 picks per manager per month, level < 3) ──────────
  // Voting window: day 1–29 of each month (closes EOD day 29).
  // Only managers (level >= 4) can vote; they pick exactly 2 employees (level 1-2).
  await createIfMissing('monthly_votes', t => {
    t.increments('id');
    t.string('period').notNullable();           // "YYYY-MM"
    t.integer('voter_user_id').notNullable();   // users.id of the voting manager
    t.string('employee_id').notNullable();      // employees.id of the voted employee
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.unique(['period', 'voter_user_id', 'employee_id']); // no duplicate picks
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_mv_period ON monthly_votes(period)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_mv_voter  ON monthly_votes(voter_user_id)');

  // SSM+ decision on each employee aggregated across all manager votes for a period.
  // One row per (period, employee_id) — SSM can flip their decision any time before submit.
  // `submitted` on the period level is stored in app_settings key "mv_submitted_<period>".
  await createIfMissing('monthly_vote_decisions', t => {
    t.increments('id');
    t.string('period').notNullable();
    t.string('employee_id').notNullable();
    t.string('decision').notNullable();         // 'agree' | 'disagree'
    t.integer('decided_by').notNullable();      // users.id of SSM who decided
    t.timestamp('decided_at').defaultTo(db.fn.now());
    t.unique(['period', 'employee_id']);
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_mvd_period ON monthly_vote_decisions(period)');

  // Attendance log (imported from Attendance_Log.xlsx)
  await createIfMissing('attendance_log', t => {
    t.increments('id');
    t.timestamp('notice_date');
    t.string('position');
    t.string('name');
    t.string('employee_id');
    t.string('shift');
    t.string('att_type');    // SL, EL, Late, AL, UN, PL ...
    t.string('start_date');
    t.string('end_date');
    t.float('days');
    t.text('reason');
    t.string('document_type');
    t.string('mgr_acknowledge');
    t.string('source_file');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_att_empid  ON attendance_log(employee_id)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_att_type   ON attendance_log(att_type)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_att_date   ON attendance_log(start_date)');

  // Couple List — relationships between employees (e.g. spouse, sibling,
  // close friend) flagged for conflict-of-interest / floor-assignment awareness.
  // Stored once per pair from the creator's point of view; displayed on BOTH
  // employees' profile pages (see GET /:id/couples which matches either side).
  await createIfMissing('employee_couples', t => {
    t.increments('id');
    t.string('employee_id').notNullable();
    t.string('related_employee_id').notNullable();
    t.string('relationship_type').notNullable(); // Vợ/chồng, Người yêu, Anh/chị/em, Bạn thân, Người thân khác, Khác
    t.text('note');
    t.integer('created_by');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_couple_emp ON employee_couples(employee_id)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_couple_rel ON employee_couples(related_employee_id)');

  // Exposure — which game(s) an employee was rostered on each day, and in
  // what function (SUP/DLR). Data is uploaded monthly (Employee ID, Function,
  // Game, Game_Date); every upload INSERTS additive rows, never overwritten.
  // Old shape (hours/period) never held real data anywhere — the real import
  // file has no Hours column at all (Function + Game_Date instead). Safe to
  // rebuild since exposure_time has always been empty.
  if (await db.schema.hasTable('exposure_time')) {
    const hasFunction = await db.schema.hasColumn('exposure_time', 'function');
    if (!hasFunction) await db.schema.dropTable('exposure_time');
  }
  await createIfMissing('exposure_time', t => {
    t.increments('id');
    t.string('employee_id').notNullable();
    t.string('game_name').notNullable();     // GameX
    t.string('function');                    // SUP / DLR, as-is from file
    t.string('exposure_date');               // YYYY-MM-DD, from Game_Date
    t.string('source_file');
    t.integer('created_by');
    t.timestamp('created_at').defaultTo(db.fn.now());
  });
  await db.raw('CREATE INDEX IF NOT EXISTS idx_exp_emp  ON exposure_time(employee_id)');
  await db.raw('CREATE INDEX IF NOT EXISTS idx_exp_game ON exposure_time(game_name)');

  // Admin-configurable key-value settings (thresholds, EOM rules, etc.)
  await createIfMissing('app_settings', t => {
    t.string('key').primary();
    t.text('value').notNullable();
    t.timestamp('updated_at').defaultTo(db.fn.now());
  });

  // Seed default users
  const existing = await db('users').where('username', 'admin').first();
  if (!existing) {
    await db('users').insert([
      { username: 'admin', password: bcrypt.hashSync('admin123', 10), name: 'Admin',    role: 'admin' },
      { username: 'user',  password: bcrypt.hashSync('user123',  10), name: 'Reviewer', role: 'user'  },
    ]);
    console.log('✓ Default users created  (admin/admin123  user/user123)');
  }

  console.log('✓ Database ready:', DB_PATH);
}

module.exports = { getDb, initDb };
