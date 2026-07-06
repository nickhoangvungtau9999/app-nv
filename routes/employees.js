// routes/employees.js
const express  = require('express');
const path     = require('path');
const fs       = require('fs');
const multer   = require('multer');
const { getDb } = require('../db/init');
const { requireLogin, requireAdmin, getSessionLevel, requireLevel } = require('../middleware/auth');
const { resolveLevel, MIN_LOGIN_LEVEL, MIN_MENTOR_LEVEL, MIN_TAB_MANAGE_LEVEL, PERFORMANCE_CRITERIA, RELATIONSHIP_TYPES } = require('../db/constants');
const router = express.Router();
router.use(requireLogin);

// Level-5+ (Casino Shift Manager) or admin — gate for add/edit/delete on the
// Training / Awards / Couple List / Exposure Time tabs.
const requireTabManage = requireLevel(MIN_TAB_MANAGE_LEVEL);

const PHOTOS_DIR = process.env.PHOTOS_DIR || path.join(__dirname, '..', 'uploads');
const PHOTO_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];

// Multer — stores uploaded photo as <empId>.jpg in PHOTOS_DIR
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdirSync(PHOTOS_DIR, { recursive: true });
    cb(null, PHOTOS_DIR);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg';
    cb(null, `${String(req.params.id).trim()}${ext}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  },
});

// GET /api/employees/:id/photo — streams the staff photo from the local folder.
// File naming convention: <EmployeeID>.<ext> (e.g. 00154.jpg)
router.get('/:id/photo', (req, res) => {
  const id = String(req.params.id).trim();
  for (const ext of PHOTO_EXTS) {
    const p = path.join(PHOTOS_DIR, `${id}${ext}`);
    if (fs.existsSync(p)) return res.sendFile(p);
  }
  return res.status(404).json({ error: 'Photo not found' });
});

// POST /api/employees/:id/photo — admin uploads a new photo for an employee
router.post('/:id/photo', requireAdmin, (req, res) => {
  const id = String(req.params.id).trim();
  upload.single('photo')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (!req.file) return res.status(400).json({ error: 'No file received' });
    // Delete old photos with different extensions
    for (const ext of PHOTO_EXTS) {
      const old = path.join(PHOTOS_DIR, `${id}${ext}`);
      if (old !== req.file.path && fs.existsSync(old)) fs.unlinkSync(old);
    }
    res.json({ ok: true, filename: req.file.filename });
  });
});

router.get('/positions', async (req, res) => {
  try {
    const rows = await getDb()('employees').distinct('position').orderBy('position');
    res.json(rows.map(r => r.position).filter(Boolean));
  } catch(e){ res.status(500).json({error:e.message}); }
});

// GET /api/employees/performance-criteria — master click-to-select checklist
// for the Performance tab (positive + negative criteria, grouped by category).
router.get('/performance-criteria', (req, res) => res.json(PERFORMANCE_CRITERIA));

// GET /api/employees/relationship-types — dropdown options for the Couple List tab.
router.get('/relationship-types', (req, res) => res.json(RELATIONSHIP_TYPES));

// GET /api/employees/search-lite?q=... — lightweight search for the Couple List
// "pick related employee" autocomplete (name or ID). Small payload, no counts.
router.get('/search-lite', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json([]);
  try {
    const rows = await getDb()('employees')
      .where(b => b.whereILike('name', `%${q}%`).orWhereILike('id', `%${q}%`))
      .select('id', 'name', 'position', 'status')
      .orderBy('name').limit(8);
    res.json(rows);
  } catch(e){ res.status(500).json({error:e.message}); }
});

// GET /api/employees/mentors — Active employees ranked PIT Manager (level 4) and above,
// for the "Mentor" dropdown on the employee form. We store mentor as an employee_id now
// (not a free-text name/nickname), so the picker only offers valid, resolvable targets.
router.get('/mentors', async (req, res) => {
  try {
    const all = await getDb()('employees').where('status', 'Active').select('id', 'name', 'position', 'level');
    const mentors = all
      .filter(e => resolveLevel(e) >= MIN_MENTOR_LEVEL)
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    res.json(mentors);
  } catch(e){ res.status(500).json({error:e.message}); }
});

// GET /api/employees/my-group
// Returns all employees where employees.mentor = (logged-in user's employee id).
// `mentor` stores the mentor's employee_id (not a name/nickname) so this is an exact match.
// Each employee comes with: incident_count, pending_incident_count, warning_count,
// and recent_pending_incidents (up to 5 Pending rows).
router.get('/my-group', async (req, res) => {
  try {
    const db = getDb();
    const empId = req.session.employeeId ? String(req.session.employeeId) : null;
    if (!empId) return res.json({ members: [], mentor_name: null });

    const me = await db('employees').where('id', empId).first();
    if (!me || !me.name) return res.json({ members: [], mentor_name: null });

    const mentorName = me.name.trim();

    // Find everyone whose mentor field is my employee id (exact match, no name ambiguity)
    const members = await db('employees')
      .where('mentor', empId)
      .select('*');

    // For each member, pull stats
    for (const m of members) {
      m.level_resolved = resolveLevel(m);
      const [incRow, pendRow, wrnRow] = await Promise.all([
        db('incidents').where('employee_id', m.id).count('* as c').first(),
        db('incidents').where('employee_id', m.id).where('status', 'Pending').count('* as c').first(),
        db('warnings').where('employee_id', m.id).count('* as c').first(),
      ]);
      m.incident_count         = incRow.c || 0;
      m.pending_incident_count = pendRow.c || 0;
      m.warning_count          = wrnRow.c || 0;

      // Recent pending incidents (up to 5)
      m.recent_pending = await db('incidents')
        .where('employee_id', m.id)
        .where('status', 'Pending')
        .orderBy('gaming_date', 'desc')
        .limit(5)
        .select('id', 'incident_no', 'specific', 'location', 'sublocation', 'gaming_date', 'status', 'narrative');
    }

    // Sort: members with pending incidents first, then by name
    members.sort((a, b) => {
      if (b.pending_incident_count !== a.pending_incident_count) return b.pending_incident_count - a.pending_incident_count;
      return (a.name || '').localeCompare(b.name || '');
    });

    res.json({ members, mentor_name: mentorName });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


router.get('/stats', async (req, res) => {
  try {
    const db = getDb();

    const [total, active, pending, warnings] = await Promise.all([
      db('employees').count('* as c').first(),
      db('employees').where('status','Active').count('* as c').first(),
      db('incidents').where('status','Pending').count('* as c').first(),
      db('warnings').count('* as c').first(),
    ]);

    const byPos = await db('employees')
      .where('status','Active').select('position')
      .count('* as count').groupBy('position').orderBy('count','desc').limit(10);

    const recentInc = await db('incidents as i')
      .leftJoin('employees as e','e.id','i.employee_id')
      .select('i.*','e.name as emp_name','e.position as emp_position')
      .orderBy('i.gaming_date','desc').orderBy('i.created_at','desc').limit(6);

    // Work anniversaries this month
    const nowMonth = String(new Date().getMonth() + 1).padStart(2,'0');
    const allActive = await db('employees').where('status','Active')
      .select('id','name','position','hire_date').whereNotNull('hire_date');
    const anniversaries = allActive
      .filter(e => e.hire_date && e.hire_date.slice(5,7) === nowMonth)
      .map(e => ({ ...e, years: new Date().getFullYear() - parseInt(e.hire_date.slice(0,4)) }))
      .filter(e => e.years > 0)
      .sort((a,b) => b.years - a.years)
      .slice(0, 6);

    // EOM latest winner
    const eomWinner = await db('eom_results as r')
      .leftJoin('employees as e','e.id','r.employee_id')
      .select('r.period','r.employee_id','e.name','e.position')
      .orderBy('r.period','desc').first();

    // Most senior active employee
    const spotlight = await db('employees').where('status','Active')
      .whereNotNull('hire_date').orderBy('hire_date','asc').first();

    // Incident breakdown by status
    const incByStatus = await db('incidents').select('status').count('* as count').groupBy('status');

    // Top 5 employees with most warnings
    const topWarnings = await db('warnings')
      .select('employee_id').count('* as count')
      .groupBy('employee_id').orderBy('count','desc').limit(5);
    const twIds = topWarnings.map(r=>r.employee_id).filter(Boolean);
    const twEmps = twIds.length ? await db('employees').whereIn('id', twIds).select('id','name','position') : [];
    const twMap = {}; twEmps.forEach(e => twMap[e.id]=e);
    const topWarningEmps = topWarnings.map(r => ({ ...twMap[r.employee_id], warning_count: r.count })).filter(e=>e.name);

    // Top 5 most common incident types (by `specific`)
    const topIncidentTypes = await db('incidents')
      .whereNotNull('specific').where('specific','<>','')
      .select('specific').count('* as count')
      .groupBy('specific').orderBy('count','desc').limit(5);

    // Attendance issues — counts by type (Late/UN are the "problem" types) + top offenders
    const attByType = await db('attendance_log').select('att_type').count('* as count').groupBy('att_type').orderBy('count','desc');
    const PROBLEM_ATT_TYPES = ['Late','UN'];
    const topAttEmps = await db('attendance_log')
      .whereIn('att_type', PROBLEM_ATT_TYPES)
      .select('employee_id','name').count('* as count')
      .groupBy('employee_id','name').orderBy('count','desc').limit(5);

    res.json({
      total: total.c, active: active.c, pending: pending.c, warnings: warnings.c,
      byPos, recentInc, anniversaries, eomWinner, spotlight, incByStatus, topWarningEmps,
      topIncidentTypes, attByType, topAttEmps,
    });
  } catch(e){ res.status(500).json({error:e.message}); }
});

// Sort keys the Employees list UI can request via ?sort=
// name_asc/name_desc, id_asc/id_desc, level_asc/level_desc, hire_asc/hire_desc.
const EMP_SORTERS = {
  name_asc:  (a, b) => String(a.name||'').localeCompare(String(b.name||'')),
  name_desc: (a, b) => String(b.name||'').localeCompare(String(a.name||'')),
  id_asc:    (a, b) => String(a.id||'').localeCompare(String(b.id||''), undefined, {numeric:true}),
  id_desc:   (a, b) => String(b.id||'').localeCompare(String(a.id||''), undefined, {numeric:true}),
  level_asc: (a, b) => (a.level_resolved - b.level_resolved) || String(a.name||'').localeCompare(String(b.name||'')),
  level_desc:(a, b) => (b.level_resolved - a.level_resolved) || String(a.name||'').localeCompare(String(b.name||'')),
  hire_asc:  (a, b) => String(a.hire_date||'').localeCompare(String(b.hire_date||'')),
  hire_desc: (a, b) => String(b.hire_date||'').localeCompare(String(a.hire_date||'')),
};

router.get('/', async (req, res) => {
  const { q='', position='', status='', page=1, limit=20, sort='name_asc' } = req.query;
  try {
    const db = getDb();
    let query = db('employees');
    if (q)        query = query.where(b => b.whereILike('name',`%${q}%`).orWhereILike('id',`%${q}%`).orWhereILike('position',`%${q}%`));
    if (position) query = query.where('position', position);
    if (status)   query = query.where('status', status);

    // Level is a computed (position-based) value, not a plain DB column, so we
    // fetch the full filtered set and sort/paginate in JS rather than in SQL.
    const all = await query.clone()
      .select('employees.*')
      .select(db('incidents').count('*').where('employee_id', db.ref('employees.id')).as('incident_count'))
      .select(db('warnings').count('*').where('employee_id', db.ref('employees.id')).as('warning_count'));

    // Resolve mentor (stored as employee_id) -> display name in one batch query
    const mentorIds = [...new Set(all.map(r => r.mentor).filter(Boolean))];
    const mentorRows = mentorIds.length ? await db('employees').whereIn('id', mentorIds).select('id', 'name') : [];
    const mentorNameById = Object.fromEntries(mentorRows.map(m => [String(m.id), m.name]));

    for (const r of all) {
      r.level_resolved      = resolveLevel(r);
      r.is_login_eligible   = resolveLevel(r) >= MIN_LOGIN_LEVEL;
      r.mentor_name         = r.mentor ? (mentorNameById[String(r.mentor)] || null) : null;
    }

    const sorter = EMP_SORTERS[sort] || EMP_SORTERS.name_asc;
    all.sort(sorter);

    const total  = all.length;
    const offset = (parseInt(page)-1)*parseInt(limit);
    const rows   = all.slice(offset, offset + parseInt(limit));

    res.json({ total, page: parseInt(page), rows });
  } catch(e){ res.status(500).json({error:e.message}); }
});

router.get('/:id', async (req, res) => {
  try {
    const db  = getDb();
    const emp = await db('employees').where('id', req.params.id).first();
    if (!emp) return res.status(404).json({ error: 'Not found' });
    emp.level_resolved = resolveLevel(emp);
    if (emp.mentor) {
      const mentorEmp = await db('employees').where('id', emp.mentor).select('id', 'name').first();
      emp.mentor_name = mentorEmp ? mentorEmp.name : null;
    } else {
      emp.mentor_name = null;
    }
    const incidents = await db('incidents').where('employee_id', req.params.id).orderBy('gaming_date','desc');
    const warningsRaw = await db('warnings').where('employee_id', req.params.id).orderBy('created_date','desc');
    const today = new Date().toISOString().slice(0,10);
    const warnings = warningsRaw.map(w => ({ ...w, is_active: !!(w.active_until && w.active_until >= today) }));
    // Work history timeline (imported from "TG Transactions" sheet) — oldest first
    const history   = await db('work_history').where('employee_id', req.params.id)
      .orderBy('effective_date','asc').orderBy('id','asc');
    // Attach notes to each incident
    for (const inc of incidents) {
      const notes = await db('incident_notes as n')
        .join('users as u','u.id','n.user_id')
        .where('n.incident_id', inc.id)
        .select('n.note','u.name as author','n.created_at')
        .orderBy('n.created_at');
      inc.notes = notes;
    }
    res.json({ employee: emp, incidents, warnings, history });
  } catch(e){ res.status(500).json({error:e.message}); }
});

// PUT /api/employees/:id — admin edits any employee field
const EDITABLE_FIELDS = [
  'name','position','level','mentor','email','phone','hire_date','last_work_date',
  'status','reward','game_skills','professional_level','pickup_point',
  'promotion_date','ad_user',
];
router.put('/:id', requireAdmin, async (req, res) => {
  try {
    const db = getDb();
    const exists = await db('employees').where('id', req.params.id).first();
    if (!exists) return res.status(404).json({ error: 'Not found' });
    const update = {};
    for (const f of EDITABLE_FIELDS) {
      if (req.body[f] !== undefined) update[f] = req.body[f];
    }
    update.updated_at = new Date().toISOString();
    await db('employees').where('id', req.params.id).update(update);
    const updated = await db('employees').where('id', req.params.id).first();
    updated.level_resolved = resolveLevel(updated);
    res.json({ ok: true, employee: updated });
  } catch(e){ res.status(500).json({error:e.message}); }
});

// ── WORK HISTORY (manual add/edit/delete) ──────────────────────────────────
// Read is served as part of GET /:id (see `history` in that response). Manual
// add/edit/delete of timeline entries is limited to level 5+ / admin, same as
// Training / Awards / Couple List / Exposure Time.
router.post('/:id/work-history', requireTabManage, async (req, res) => {
  const { effective_date, position, department, action_change } = req.body;
  if (!effective_date) return res.status(400).json({ error: 'Ngày hiệu lực là bắt buộc' });
  if (!position || !position.trim()) return res.status(400).json({ error: 'Vị trí là bắt buộc' });
  try {
    const db = getDb();
    const emp = await db('employees').where('id', req.params.id).first();
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    const [id] = await db('work_history').insert({
      employee_id: req.params.id,
      effective_date,
      position: position.trim(),
      department: department && department.trim() ? department.trim() : null,
      action_change: action_change && action_change.trim() ? action_change.trim() : null,
      source_file: 'manual',
    });
    const saved = await db('work_history').where('id', id).first();
    res.json(saved);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      return res.status(400).json({ error: 'Bản ghi trùng lặp (cùng ngày / vị trí / bộ phận) đã tồn tại' });
    }
    res.status(500).json({ error: e.message });
  }
});

router.put('/:id/work-history/:recordId', requireTabManage, async (req, res) => {
  const { effective_date, position, department, action_change } = req.body;
  if (!effective_date) return res.status(400).json({ error: 'Ngày hiệu lực là bắt buộc' });
  if (!position || !position.trim()) return res.status(400).json({ error: 'Vị trí là bắt buộc' });
  try {
    const db = getDb();
    const rec = await db('work_history').where('id', req.params.recordId).first();
    if (!rec) return res.status(404).json({ error: 'Record not found' });
    await db('work_history').where('id', req.params.recordId).update({
      effective_date,
      position: position.trim(),
      department: department && department.trim() ? department.trim() : null,
      action_change: action_change && action_change.trim() ? action_change.trim() : null,
    });
    const saved = await db('work_history').where('id', req.params.recordId).first();
    res.json(saved);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      return res.status(400).json({ error: 'Bản ghi trùng lặp (cùng ngày / vị trí / bộ phận) đã tồn tại' });
    }
    res.status(500).json({ error: e.message });
  }
});

router.delete('/:id/work-history/:recordId', requireTabManage, async (req, res) => {
  try {
    const db = getDb();
    const rec = await db('work_history').where('id', req.params.recordId).first();
    if (!rec) return res.status(404).json({ error: 'Record not found' });
    await db('work_history').where('id', req.params.recordId).del();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/employees — admin creates a new employee record manually
router.post('/', requireAdmin, async (req, res) => {
  const { id } = req.body;
  if (!id) return res.status(400).json({ error: 'id (EmployeeID) is required' });
  try {
    const db = getDb();
    const exists = await db('employees').where('id', id).first();
    if (exists) return res.status(409).json({ error: 'Employee ID already exists' });
    const insert = { id, status: 'Active' };
    for (const f of EDITABLE_FIELDS) {
      if (req.body[f] !== undefined) insert[f] = req.body[f];
    }
    await db('employees').insert(insert);
    res.json({ ok: true, employee: await db('employees').where('id', id).first() });
  } catch(e){ res.status(500).json({error:e.message}); }
});

// ── PERFORMANCE COMMENTS ──────────────────────────────────────────────
// Any logged-in user (admin or regular) can add a free-text performance note
// on an employee. Everyone can read them in the employee's detail page.
router.get('/:id/comments', async (req, res) => {
  try {
    const rows = await getDb()('employee_comments as c')
      .leftJoin('users as u', 'u.id', 'c.created_by')
      .where('c.employee_id', req.params.id)
      .select('c.id', 'c.comment', 'c.tag_type', 'c.criteria', 'c.note', 'c.created_by', 'c.created_at', 'u.name as author')
      .orderBy('c.created_at', 'desc');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Body accepts either:
//  - legacy free text: { comment }
//  - click-to-select:  { positive: [criteria text...], negative: [...], note }
// `comment` is always derived/stored so older clients/reports keep working.
router.post('/:id/comments', async (req, res) => {
  const { comment, note } = req.body;
  const positive = Array.isArray(req.body.positive) ? req.body.positive.filter(Boolean) : [];
  const negative = Array.isArray(req.body.negative) ? req.body.negative.filter(Boolean) : [];
  const noteTrim = note && note.trim() ? note.trim() : '';

  const parts = [];
  if (positive.length) parts.push(`✅ ${positive.join('; ')}`);
  if (negative.length) parts.push(`❌ ${negative.join('; ')}`);
  if (noteTrim) parts.push(noteTrim);
  const composed = (comment && comment.trim()) ? comment.trim() : parts.join('\n');

  if (!composed) return res.status(400).json({ error: 'Comment is empty' });

  let tagType = null;
  if (positive.length && negative.length) tagType = 'mixed';
  else if (positive.length) tagType = 'positive';
  else if (negative.length) tagType = 'negative';
  const criteriaJson = (positive.length || negative.length) ? JSON.stringify({ positive, negative }) : null;

  try {
    const db = getDb();
    const emp = await db('employees').where('id', req.params.id).first();
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    // A non-admin may only write performance notes for employees ranked
    // STRICTLY BELOW their own level (so never for peers, superiors, or self).
    if (req.session.role !== 'admin') {
      const myLvl = await getSessionLevel(req);
      const targetLvl = resolveLevel(emp);
      if (!(myLvl > targetLvl)) {
        return res.status(403).json({ error: 'Bạn chỉ có thể viết nhận xét cho nhân viên có level thấp hơn mình' });
      }
    }
    const [id] = await db('employee_comments').insert({
      employee_id: req.params.id,
      comment: composed,
      tag_type: tagType,
      criteria: criteriaJson,
      note: noteTrim || null,
      created_by: req.session.userId,
    });
    const saved = await db('employee_comments as c')
      .leftJoin('users as u', 'u.id', 'c.created_by')
      .where('c.id', id)
      .select('c.id', 'c.comment', 'c.tag_type', 'c.criteria', 'c.note', 'c.created_at', 'u.name as author')
      .first();
    res.json(saved);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT /api/employees/:id/comments/:commentId — edit a performance note.
// STRICTLY author-only: even admins may only edit notes they wrote themselves
// ("Sửa thì chỉ cái nào của mình đã viết"). Body is the same shape as POST.
router.put('/:id/comments/:commentId', async (req, res) => {
  const { comment, note } = req.body;
  const positive = Array.isArray(req.body.positive) ? req.body.positive.filter(Boolean) : [];
  const negative = Array.isArray(req.body.negative) ? req.body.negative.filter(Boolean) : [];
  const noteTrim = note && note.trim() ? note.trim() : '';

  const parts = [];
  if (positive.length) parts.push(`✅ ${positive.join('; ')}`);
  if (negative.length) parts.push(`❌ ${negative.join('; ')}`);
  if (noteTrim) parts.push(noteTrim);
  const composed = (comment && comment.trim()) ? comment.trim() : parts.join('\n');
  if (!composed) return res.status(400).json({ error: 'Comment is empty' });

  let tagType = null;
  if (positive.length && negative.length) tagType = 'mixed';
  else if (positive.length) tagType = 'positive';
  else if (negative.length) tagType = 'negative';
  const criteriaJson = (positive.length || negative.length) ? JSON.stringify({ positive, negative }) : null;

  try {
    const db = getDb();
    const existing = await db('employee_comments').where('id', req.params.commentId).first();
    if (!existing) return res.status(404).json({ error: 'Comment not found' });
    if (existing.created_by !== req.session.userId) {
      return res.status(403).json({ error: 'Bạn chỉ có thể sửa nhận xét do chính mình viết' });
    }
    await db('employee_comments').where('id', req.params.commentId).update({
      comment: composed,
      tag_type: tagType,
      criteria: criteriaJson,
      note: noteTrim || null,
    });
    const saved = await db('employee_comments as c')
      .leftJoin('users as u', 'u.id', 'c.created_by')
      .where('c.id', req.params.commentId)
      .select('c.id', 'c.comment', 'c.tag_type', 'c.criteria', 'c.note', 'c.created_by', 'c.created_at', 'u.name as author')
      .first();
    res.json(saved);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/:id/comments/:commentId', async (req, res) => {
  try {
    const db = getDb();
    const comment = await db('employee_comments').where('id', req.params.commentId).first();
    if (!comment) return res.status(404).json({ error: 'Comment not found' });
    // Only the author or an admin may delete a comment
    if (req.session.role !== 'admin' && comment.created_by !== req.session.userId) {
      return res.status(403).json({ error: 'You can only delete your own comments' });
    }
    await db('employee_comments').where('id', req.params.commentId).del();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── TRAINING RECORDS ─────────────────────────────────────────────────────────
// GET /api/employees/:id/training — list, newest first
router.get('/:id/training', async (req, res) => {
  try {
    const rows = await getDb()('training_records as t')
      .leftJoin('users as u', 'u.id', 't.created_by')
      .where('t.employee_id', req.params.id)
      .select('t.id', 't.date_graduated', 't.game_or_skill', 't.remark', 't.created_by', 't.created_at', 'u.name as author')
      .orderBy('t.date_graduated', 'desc')
      .orderBy('t.created_at', 'desc');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/employees/:id/training — { date_graduated, game_or_skill, remark }
router.post('/:id/training', requireTabManage, async (req, res) => {
  const { date_graduated, game_or_skill, remark } = req.body;
  if (!game_or_skill || !game_or_skill.trim()) {
    return res.status(400).json({ error: 'Game/skill is required' });
  }
  try {
    const db = getDb();
    const emp = await db('employees').where('id', req.params.id).first();
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    const [id] = await db('training_records').insert({
      employee_id: req.params.id,
      date_graduated: date_graduated || null,
      game_or_skill: game_or_skill.trim(),
      remark: remark && remark.trim() ? remark.trim() : null,
      created_by: req.session.userId,
    });
    const saved = await db('training_records as t')
      .leftJoin('users as u', 'u.id', 't.created_by')
      .where('t.id', id)
      .select('t.id', 't.date_graduated', 't.game_or_skill', 't.remark', 't.created_by', 't.created_at', 'u.name as author')
      .first();
    res.json(saved);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT /api/employees/:id/training/:recordId — level 5+ edits any training record
router.put('/:id/training/:recordId', requireTabManage, async (req, res) => {
  const { date_graduated, game_or_skill, remark } = req.body;
  if (!game_or_skill || !game_or_skill.trim()) {
    return res.status(400).json({ error: 'Game/skill is required' });
  }
  try {
    const db = getDb();
    const rec = await db('training_records').where('id', req.params.recordId).first();
    if (!rec) return res.status(404).json({ error: 'Record not found' });
    await db('training_records').where('id', req.params.recordId).update({
      date_graduated: date_graduated || null,
      game_or_skill: game_or_skill.trim(),
      remark: remark && remark.trim() ? remark.trim() : null,
    });
    const saved = await db('training_records as t')
      .leftJoin('users as u', 'u.id', 't.created_by')
      .where('t.id', req.params.recordId)
      .select('t.id', 't.date_graduated', 't.game_or_skill', 't.remark', 't.created_by', 't.created_at', 'u.name as author')
      .first();
    res.json(saved);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/employees/:id/training/:recordId — level 5+ / admin
router.delete('/:id/training/:recordId', requireTabManage, async (req, res) => {
  try {
    const db = getDb();
    const rec = await db('training_records').where('id', req.params.recordId).first();
    if (!rec) return res.status(404).json({ error: 'Record not found' });
    // requireTabManage already ensured level 5+ / admin — they may delete any record.
    await db('training_records').where('id', req.params.recordId).del();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── AWARDS ────────────────────────────────────────────────────────────────────
// GET /api/employees/:id/awards — list, newest first
router.get('/:id/awards', async (req, res) => {
  try {
    const rows = await getDb()('awards as a')
      .leftJoin('users as u', 'u.id', 'a.created_by')
      .where('a.employee_id', req.params.id)
      .select('a.id', 'a.award_name', 'a.award_date', 'a.reason', 'a.created_by', 'a.created_at', 'u.name as author')
      .orderBy('a.award_date', 'desc')
      .orderBy('a.created_at', 'desc');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/employees/:id/awards — { award_name, award_date, reason }
router.post('/:id/awards', requireTabManage, async (req, res) => {
  const { award_name, award_date, reason } = req.body;
  if (!award_name || !award_name.trim()) {
    return res.status(400).json({ error: 'Award name is required' });
  }
  try {
    const db = getDb();
    const emp = await db('employees').where('id', req.params.id).first();
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    const [id] = await db('awards').insert({
      employee_id: req.params.id,
      award_name: award_name.trim(),
      award_date: award_date || null,
      reason: reason && reason.trim() ? reason.trim() : null,
      created_by: req.session.userId,
    });
    const saved = await db('awards as a')
      .leftJoin('users as u', 'u.id', 'a.created_by')
      .where('a.id', id)
      .select('a.id', 'a.award_name', 'a.award_date', 'a.reason', 'a.created_by', 'a.created_at', 'u.name as author')
      .first();
    res.json(saved);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT /api/employees/:id/awards/:awardId — level 5+ edits any award
router.put('/:id/awards/:awardId', requireTabManage, async (req, res) => {
  const { award_name, award_date, reason } = req.body;
  if (!award_name || !award_name.trim()) {
    return res.status(400).json({ error: 'Award name is required' });
  }
  try {
    const db = getDb();
    const award = await db('awards').where('id', req.params.awardId).first();
    if (!award) return res.status(404).json({ error: 'Award not found' });
    await db('awards').where('id', req.params.awardId).update({
      award_name: award_name.trim(),
      award_date: award_date || null,
      reason: reason && reason.trim() ? reason.trim() : null,
    });
    const saved = await db('awards as a')
      .leftJoin('users as u', 'u.id', 'a.created_by')
      .where('a.id', req.params.awardId)
      .select('a.id', 'a.award_name', 'a.award_date', 'a.reason', 'a.created_by', 'a.created_at', 'u.name as author')
      .first();
    res.json(saved);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/employees/:id/awards/:awardId — level 5+ / admin
router.delete('/:id/awards/:awardId', requireTabManage, async (req, res) => {
  try {
    const db = getDb();
    const award = await db('awards').where('id', req.params.awardId).first();
    if (!award) return res.status(404).json({ error: 'Award not found' });
    // requireTabManage already ensured level 5+ / admin — they may delete any record.
    await db('awards').where('id', req.params.awardId).del();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── COUPLE LIST ───────────────────────────────────────────────────────────────
// A relationship row is stored once (employee_id = the profile it was added
// from, related_employee_id = the picked colleague) but shown on BOTH sides —
// GET matches either column so the pair is visible from either employee's page.
router.get('/:id/couples', async (req, res) => {
  try {
    const db = getDb();
    const empId = req.params.id;
    const rows = await db('employee_couples as c')
      .leftJoin('users as u', 'u.id', 'c.created_by')
      .where('c.employee_id', empId).orWhere('c.related_employee_id', empId)
      .select('c.id', 'c.employee_id', 'c.related_employee_id', 'c.relationship_type', 'c.note', 'c.created_by', 'c.created_at', 'u.name as author')
      .orderBy('c.created_at', 'desc');

    // Resolve the "other side" employee's name/position for display
    const otherIds = [...new Set(rows.map(r => r.employee_id === empId ? r.related_employee_id : r.employee_id))];
    const others = otherIds.length ? await db('employees').whereIn('id', otherIds).select('id', 'name', 'position') : [];
    const byId = Object.fromEntries(others.map(o => [String(o.id), o]));

    const out = rows.map(r => {
      const otherId = r.employee_id === empId ? r.related_employee_id : r.employee_id;
      const other = byId[String(otherId)];
      return {
        id: r.id,
        related_employee_id: otherId,
        related_employee_name: other ? other.name : null,
        related_employee_position: other ? other.position : null,
        relationship_type: r.relationship_type,
        note: r.note,
        author: r.author,
        created_at: r.created_at,
      };
    });
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/employees/:id/couples — { related_employee_id, relationship_type, note }
router.post('/:id/couples', requireTabManage, async (req, res) => {
  const { related_employee_id, relationship_type, note } = req.body;
  if (!related_employee_id || !String(related_employee_id).trim()) {
    return res.status(400).json({ error: 'Chưa chọn nhân viên liên quan' });
  }
  if (!relationship_type || !relationship_type.trim()) {
    return res.status(400).json({ error: 'Chưa chọn loại quan hệ' });
  }
  if (String(related_employee_id).trim() === String(req.params.id).trim()) {
    return res.status(400).json({ error: 'Không thể chọn chính nhân viên này' });
  }
  try {
    const db = getDb();
    const emp = await db('employees').where('id', req.params.id).first();
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    const related = await db('employees').where('id', related_employee_id).first();
    if (!related) return res.status(404).json({ error: 'Related employee not found' });

    const [id] = await db('employee_couples').insert({
      employee_id: req.params.id,
      related_employee_id: String(related_employee_id).trim(),
      relationship_type: relationship_type.trim(),
      note: note && note.trim() ? note.trim() : null,
      created_by: req.session.userId,
    });
    res.json({
      id, related_employee_id: related.id, related_employee_name: related.name,
      related_employee_position: related.position, relationship_type: relationship_type.trim(),
      note: note && note.trim() ? note.trim() : null,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// PUT /api/employees/:id/couples/:coupleId — level 5+ edits relationship type / note.
// The related employee itself is not changed here (delete + re-add for that).
router.put('/:id/couples/:coupleId', requireTabManage, async (req, res) => {
  const { relationship_type, note } = req.body;
  if (!relationship_type || !relationship_type.trim()) {
    return res.status(400).json({ error: 'Chưa chọn loại quan hệ' });
  }
  try {
    const db = getDb();
    const row = await db('employee_couples').where('id', req.params.coupleId).first();
    if (!row) return res.status(404).json({ error: 'Record not found' });
    await db('employee_couples').where('id', req.params.coupleId).update({
      relationship_type: relationship_type.trim(),
      note: note && note.trim() ? note.trim() : null,
    });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/:id/couples/:coupleId', requireTabManage, async (req, res) => {
  try {
    const db = getDb();
    const row = await db('employee_couples').where('id', req.params.coupleId).first();
    if (!row) return res.status(404).json({ error: 'Record not found' });
    // requireTabManage already ensured level 5+ / admin — they may delete any record.
    await db('employee_couples').where('id', req.params.coupleId).del();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── EXPOSURE ───────────────────────────────────────────────────────────────
// Total number of distinct days an employee was rostered on each game, plus
// the flat detail list (Import Data page — file/sheet name containing
// "Exposure"). Read-only here; there is no manual add/edit/delete — all
// data comes from Import Data.
router.get('/:id/exposure', async (req, res) => {
  try {
    const db = getDb();
    const totals = await db('exposure_time')
      .where('employee_id', req.params.id)
      .select('game_name').countDistinct('exposure_date as total_days')
      .groupBy('game_name').orderBy('total_days', 'desc');
    const entries = await db('exposure_time')
      .where('employee_id', req.params.id)
      .select('id', 'game_name', 'function', 'exposure_date')
      .orderBy('exposure_date', 'desc').orderBy('id', 'desc');
    res.json({ totals, entries });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/employees/:id/delete-impact — admin previews what a permanent
// delete would touch: counts per related table, mentees who would lose their
// mentor reference, and whether a login account is linked (it gets detached,
// not deleted). The frontend shows this in the confirmation warning.
router.get('/:id/delete-impact', requireAdmin, async (req, res) => {
  const id = req.params.id;
  try {
    const db = getDb();
    const emp = await db('employees').where('id', id).first();
    if (!emp) return res.status(404).json({ error: 'Not found' });

    const count = async (table, col = 'employee_id') => {
      const r = await db(table).where(col, id).count('* as n').first();
      return Number(r && r.n) || 0;
    };
    const couplesRow = await db('employee_couples')
      .where('employee_id', id).orWhere('related_employee_id', id)
      .count('* as n').first();

    const votes =
      (await count('eom_votes')) +
      (await count('eom_results')) +
      (await count('promotion_votes')) +
      (await count('monthly_votes')) +
      (await count('monthly_vote_decisions'));

    const impact = {
      incidents:        await count('incidents'),
      incident_actions: await count('incident_actions'),
      warnings:         await count('warnings'),
      work_history:     await count('work_history'),
      training_records: await count('training_records'),
      awards:           await count('awards'),
      comments:         await count('employee_comments'),
      exposure_time:    await count('exposure_time'),
      couples:          Number(couplesRow && couplesRow.n) || 0,
      attendance:       await count('attendance_log'),
      votes,
      mentees:          await count('employees', 'mentor'),
      linked_account:   !!(await db('users').where('employee_id', id).first()),
    };
    res.json({ employee: { id: emp.id, name: emp.name, position: emp.position }, impact });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// DELETE /api/employees/:id — admin permanently removes an employee record.
// This cascades cleanup across every table that references the employee
// (incidents, warnings, work history, comments, training, awards, couples,
// exposure time, votes...), un-links them as anyone's mentor, and un-links
// (but does NOT delete) any login account that was pointed at this employee,
// so the account itself is left for the admin to handle separately.
router.delete('/:id', requireAdmin, async (req, res) => {
  const id = req.params.id;
  try {
    const db = getDb();
    const emp = await db('employees').where('id', id).first();
    if (!emp) return res.status(404).json({ error: 'Not found' });

    await db.transaction(async trx => {
      await trx('incidents').where('employee_id', id).del();
      await trx('incident_actions').where('employee_id', id).del();
      await trx('warnings').where('employee_id', id).del();
      await trx('work_history').where('employee_id', id).del();
      await trx('training_records').where('employee_id', id).del();
      await trx('awards').where('employee_id', id).del();
      await trx('employee_comments').where('employee_id', id).del();
      await trx('exposure_time').where('employee_id', id).del();
      await trx('employee_couples').where('employee_id', id).orWhere('related_employee_id', id).del();
      await trx('eom_votes').where('employee_id', id).del();
      await trx('eom_results').where('employee_id', id).del();
      await trx('promotion_votes').where('employee_id', id).del();
      await trx('monthly_votes').where('employee_id', id).del();
      await trx('monthly_vote_decisions').where('employee_id', id).del();
      await trx('attendance_log').where('employee_id', id).del();
      // Anyone who had this employee set as their mentor loses that reference.
      await trx('employees').where('mentor', id).update({ mentor: null });
      // Keep the login account, just detach it from the deleted employee record.
      await trx('users').where('employee_id', id).update({ employee_id: null });
      await trx('employees').where('id', id).del();
    });

    // Best-effort photo cleanup — not critical if it fails.
    for (const ext of PHOTO_EXTS) {
      const p = path.join(PHOTOS_DIR, `${id}${ext}`);
      if (fs.existsSync(p)) { try { fs.unlinkSync(p); } catch (_) {} }
    }

    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;

