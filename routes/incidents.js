// routes/incidents.js
const express = require('express');
const { getDb } = require('../db/init');
const { requireLogin, requireAdmin } = require('../middleware/auth');
const { resolveLevel, ERROR_TYPES, PENALTIES, penaltyCreatesWarning, PENALTY_DURATION_KEYS } = require('../db/constants');
const { getSettingNumber } = require('../db/appSettings');
const { buildIncidentGroups } = require('../db/incidentAccess');
const router = express.Router();
router.use(requireLogin);

router.get('/error-types', (req, res) => res.json(ERROR_TYPES));
router.get('/penalties',   (req, res) => res.json(PENALTIES));

// Tính ngày hết hiệu lực (active_until) của 1 warning, dựa trên ma trận "số
// ngày hiệu lực treo" theo penalty (Settings > Cảnh báo CCTV Reports).
// Mốc tính là NGÀY RA QUYẾT ĐỊNH (hôm nay), không phải ngày xảy ra sự việc.
// Trả về null nếu penalty không tạo warning hoặc số ngày cấu hình = 0
// (0 = không áp dụng hiệu lực, dùng cho Dismissal).
async function computeActiveUntil(db, penalty) {
  const key = PENALTY_DURATION_KEYS[penalty];
  if (!key) return null;
  const days = await getSettingNumber(db, key, 0);
  if (!days) return null;
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// GET /api/incidents/active-warnings?employee_ids=00123,00456,...
// Trả về, cho mỗi employee_id, danh sách warning ĐANG CÒN HIỆU LỰC (active_until
// >= hôm nay) — bất kỳ loại lỗi nào. Dùng để hiển thị banner nhắc nhở trong modal
// Take Action: nhân viên đang có warning hiệu lực → cân nhắc chọn action cao hơn
// (người dùng vẫn tự chọn penalty + remark, hệ thống chỉ nhắc, không tự động).
router.get('/active-warnings', async (req, res) => {
  const ids = String(req.query.employee_ids || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!ids.length) return res.json({});
  try {
    const db = getDb();
    const today = new Date().toISOString().slice(0, 10);
    const rows = await db('warnings')
      .whereIn('employee_id', ids)
      .whereNotNull('active_until')
      .where('active_until', '>=', today)
      .orderBy('active_until', 'desc');
    const byEmp = {};
    for (const r of rows) {
      if (!byEmp[r.employee_id]) byEmp[r.employee_id] = [];
      byEmp[r.employee_id].push(r);
    }
    res.json(byEmp);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/incidents/my-pending-count
// Returns the number of Pending incidents that involve the logged-in user's
// linked employee_id. Only meaningful for non-admin users who have an
// employee_id linked (Floater, PM, SM, etc.).
router.get('/my-pending-count', async (req, res) => {
  try {
    const db = getDb();
    const empId = req.session.employeeId ? String(req.session.employeeId) : null;

    // Admins see total pending count (global), linked employees see their own.
    if (req.session.role === 'admin') {
      const row = await db('incidents').where('status', 'Pending').count('* as c').first();
      return res.json({ count: row.c || 0, employee_id: null });
    }

    if (!empId) {
      return res.json({ count: 0, employee_id: null });
    }

    // Count distinct incident_no (cases) that are still Pending and involve this employee.
    const rows = await db('incidents')
      .where('employee_id', empId)
      .where('status', 'Pending')
      .select('incident_no', 'id');

    // Deduplicate by incident_no (one case = one notification)
    const seen = new Set();
    let count = 0;
    for (const r of rows) {
      const key = r.incident_no || r.id;
      if (!seen.has(key)) { seen.add(key); count++; }
    }

    res.json({ count, employee_id: empId });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Resolve the rank level of the logged-in user (via their linked employee_id).
// Admins are treated as having no ceiling — they outrank everyone.
async function getCurrentUserLevel(db, req) {
  if (req.session.role === 'admin') return Infinity;
  if (!req.session.employeeId) return -1; // a "user" with no linked employee can't action anyone
  const emp = await db('employees').where('id', req.session.employeeId).first();
  return resolveLevel(emp);
}

// Build a lookup of incident_no -> { topLevel, topEmployeeIds, employeeIds }
// across the WHOLE table (not just the current page) — used to tag rows with
// rank info for the UI (which related employees are actionable for the
// current viewer), no longer used to restrict visibility.
async function loadAllGroups(db) {
  const allRows = await db('incidents').select('incident_no', 'employee_id').whereNotNull('incident_no');
  const empIds = [...new Set(allRows.map(r => r.employee_id).filter(Boolean))];
  const employees = empIds.length
    ? await db('employees').whereIn('id', empIds).select('id', 'position', 'level')
    : [];
  const employeesById = {};
  for (const e of employees) employeesById[e.id] = e;
  return buildIncidentGroups(allRows, employeesById);
}

// GET /api/incidents — returns ONE row per incident_no (grouped case), with
// the list of related employees attached. Every logged-in user (admin or
// not) sees ALL cases; what differs is who they're allowed to action
// (handled separately, by rank, when submitting actions).
// sort=date_desc (default, newest first) / date_asc (oldest first) / status
// (Pending cases bubble to the top — handy to triage the queue quickly).
const INC_STATUS_RANK = { 'Pending': 0, 'Reviewed': 1, 'Action Taken': 2 };

router.get('/', async (req, res) => {
  const { q='', status='', page=1, limit=15, mine='', sort='date_desc', from='', to='' } = req.query;
  try {
    const db = getDb();
    const groups = await loadAllGroups(db);
    const myLevel = await getCurrentUserLevel(db, req);

    let query = db('incidents as i').leftJoin('employees as e','e.id','i.employee_id');
    if (status) query = query.where('i.status', status);
    // mine=1 — restrict to incident rows involving the logged-in user's own
    // linked employee_id. Used by the "my incidents" toast/badge shortcut so
    // clicking it actually shows the person's own cases instead of the
    // full unfiltered list (admins have no employee_id, so this is a no-op for them).
    if (mine === '1' && req.session.employeeId) {
      query = query.where('i.employee_id', String(req.session.employeeId));
    }
    // Gaming date range filter — both bounds optional, "YYYY-MM-DD" strings
    // compare correctly as lexicographic == chronological order.
    if (from) query = query.where('i.gaming_date', '>=', from);
    if (to)   query = query.where('i.gaming_date', '<=', to);
    if (q) query = query.where(b => b
      .whereILike('i.specific',`%${q}%`).orWhereILike('i.incident_no',`%${q}%`).orWhereILike('i.nick_name',`%${q}%`)
      .orWhereILike('i.employee_id',`%${q}%`).orWhereILike('i.location',`%${q}%`)
      .orWhereILike('i.sublocation',`%${q}%`).orWhereILike('e.name',`%${q}%`));

    const dateDir = sort === 'date_asc' ? 'asc' : 'desc';
    const allMatching = await query.clone()
      .select('i.*','e.name as emp_name','e.position as emp_position','e.level as emp_level')
      .orderBy('i.gaming_date', dateDir).orderBy('i.created_at', dateDir);

    // Pull real per-employee disciplinary actions (created via the app) for
    // every incident_no on this result set, so we can tell which specific
    // related employees are actually "Done" — the legacy action_taken column
    // only reflects rows imported from Excel and is never updated by the app.
    const incNos = [...new Set(allMatching.map(r => r.incident_no).filter(Boolean))];
    const actionRows = incNos.length
      ? await db('incident_actions').whereIn('incident_no', incNos)
          .select('incident_no','employee_id','error_type','penalty','created_at')
          .orderBy('created_at','desc')
      : [];
    // Keep only the latest action per (incident_no, employee_id)
    const actionsByKey = {};
    for (const a of actionRows) {
      const key = `${a.incident_no}::${a.employee_id}`;
      if (!actionsByKey[key]) actionsByKey[key] = a;
    }

    // Group rows client-side into one case per incident_no, preserving order.
    const casesByNo = new Map();
    for (const r of allMatching) {
      const key = r.incident_no || r.id; // fall back to row id if no incident_no
      if (!casesByNo.has(key)) {
        casesByNo.set(key, {
          incident_no: r.incident_no, gaming_date: r.gaming_date, specific: r.specific,
          location: r.location, sublocation: r.sublocation, narrative: r.narrative,
          mgr_remark: r.mgr_remark, source_file: r.source_file, incident_type: r.incident_type,
          status: r.status, // we'll reconcile to the "worst" status across the group below
          employees: [],
        });
      }
      const c = casesByNo.get(key);
      const realAction = actionsByKey[`${r.incident_no}::${r.employee_id}`];
      c.employees.push({
        incident_id: r.id, employee_id: r.employee_id, nick_name: r.nick_name,
        emp_name: r.emp_name, emp_position: r.emp_position, pos: r.pos,
        by_id: r.by_id, status: r.status,
        // action_taken: prefer a real per-employee action recorded via the app
        // (incident_actions), fall back to the legacy imported-from-Excel text.
        action_taken: realAction
          ? (realAction.error_type ? `${realAction.error_type} — ${realAction.penalty}` : realAction.penalty)
          : (r.action_taken || ''),
        // Raw penalty value (no error_type) so the inline Action Taken dropdown
        // on the CCTV Report page can pre-select the employee's current pick.
        current_penalty: realAction ? realAction.penalty : null,
        actioned: !!realAction || !!r.action_taken,
        emp_level_resolved: resolveLevel({ position: r.emp_position, level: r.emp_level }),
      });
      // Case-level status: Pending if any row pending; else Reviewed if any reviewed; else Action Taken
      const rank = { 'Pending': 0, 'Reviewed': 1, 'Action Taken': 2 };
      if ((rank[r.status] ?? 0) < (rank[c.status] ?? 0)) c.status = r.status;
    }

    let allCases = [...casesByNo.values()];
    if (sort === 'status') {
      allCases = allCases.map((c, idx) => ({ c, idx })) // stable sort — keep original order within same status
        .sort((a, b) => (INC_STATUS_RANK[a.c.status] ?? 0) - (INC_STATUS_RANK[b.c.status] ?? 0) || a.idx - b.idx)
        .map(x => x.c);
    }
    const total = allCases.length;
    const lim = parseInt(limit) || 15;
    const offset = (parseInt(page)-1) * lim;
    const pageCases = allCases.slice(offset, offset + lim);

    // Attach note_count per case (sum across its incident rows) + tag which
    // related employees THIS viewer is allowed to action (rank below them).
    for (const c of pageCases) {
      const ids = c.employees.map(e => e.incident_id);
      const noteCount = ids.length
        ? (await db('incident_notes').whereIn('incident_id', ids).count('* as c').first()).c
        : 0;
      c.note_count = noteCount;
      const g = groups[c.incident_no];
      c.top_employee_ids = g ? [...g.topEmployeeIds] : [];
      for (const e of c.employees) {
        e.actionable_by_me = myLevel > (e.emp_level_resolved ?? -1);
      }
      c.any_actionable_by_me = c.employees.some(e => e.actionable_by_me);
    }

    res.json({ total, page: parseInt(page), rows: pageCases, my_level: myLevel === Infinity ? 'admin' : myLevel });
  } catch(e){ res.status(500).json({error:e.message}); }
});

router.get('/:id/notes', async (req, res) => {
  try {
    const notes = await getDb()('incident_notes as n')
      .join('users as u','u.id','n.user_id')
      .where('n.incident_id', req.params.id)
      .select('n.*','u.name as author').orderBy('n.created_at');
    res.json(notes);
  } catch(e){ res.status(500).json({error:e.message}); }
});

router.post('/:id/notes', async (req, res) => {
  const { note } = req.body;
  if (!note?.trim()) return res.status(400).json({ error: 'Note is empty' });
  try {
    const db = getDb();
    const [id] = await db('incident_notes').insert({ incident_id: req.params.id, user_id: req.session.userId, note: note.trim() });
    const saved = await db('incident_notes as n').join('users as u','u.id','n.user_id').where('n.id',id).select('n.*','u.name as author').first();
    res.json(saved);
  } catch(e){ res.status(500).json({error:e.message}); }
});

// PATCH /api/incidents/:id/status — mark a single row Reviewed (auto-fires on open).
// Also accepts marking the WHOLE case (by incident_no) reviewed at once.
router.patch('/:id/status', async (req, res) => {
  const { status } = req.body;
  if (!['Pending','Reviewed'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
  try {
    const db = getDb();
    await db('incidents').where('id', req.params.id)
      .update({ status, reviewed_by: req.session.userId, reviewed_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    res.json({ ok: true, status });
  } catch(e){ res.status(500).json({error:e.message}); }
});

// PATCH /api/incidents/by-no/:incidentNo/review — marks every row in the case Reviewed
router.patch('/by-no/:incidentNo/review', async (req, res) => {
  try {
    const db = getDb();
    await db('incidents').where('incident_no', req.params.incidentNo).andWhere('status', 'Pending')
      .update({ status: 'Reviewed', reviewed_by: req.session.userId, reviewed_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    res.json({ ok: true });
  } catch(e){ res.status(500).json({error:e.message}); }
});

// PATCH /api/incidents/by-no/:incidentNo/done — đánh dấu case là "Action Taken" mà không cần action nhân viên cụ thể.
// Chỉ dành cho người có rank cao nhất trong incident (top-rank) hoặc admin.
router.patch('/by-no/:incidentNo/done', async (req, res) => {
  const incidentNo = req.params.incidentNo;
  try {
    const db = getDb();
    const caseRows = await db('incidents').where('incident_no', incidentNo);
    if (caseRows.length === 0) return res.status(404).json({ error: 'Incident not found' });
    if (caseRows[0].status === 'Action Taken') return res.status(400).json({ error: 'Case already done' });

    // Kiểm tra người dùng có phải top-rank không
    if (req.session.role !== 'admin') {
      const myLevel = await getCurrentUserLevel(db, req);
      if (myLevel < 0) return res.status(403).json({ error: 'Tài khoản chưa liên kết với nhân viên' });

      const empIds = [...new Set(caseRows.map(r => r.employee_id).filter(Boolean))];
      const employees = empIds.length
        ? await db('employees').whereIn('id', empIds).select('id', 'position', 'level')
        : [];
      const employeesById = {};
      for (const e of employees) employeesById[e.id] = e;
      const { buildIncidentGroups } = require('../db/incidentAccess');
      const groups = buildIncidentGroups(caseRows, employeesById);
      const g = groups[incidentNo];
      const myEmpId = req.session.employeeId ? String(req.session.employeeId) : null;
      const iAmTop = g && myEmpId && g.topEmployeeIds.has(myEmpId);
      if (!iAmTop) return res.status(403).json({ error: 'Chỉ người có cấp bậc cao nhất trong incident mới được đánh dấu Done' });
    }

    await db('incidents').where('incident_no', incidentNo)
      .update({ status: 'Action Taken', updated_at: new Date().toISOString() });
    res.json({ ok: true });
  } catch(e){ res.status(500).json({error:e.message}); }
});

// GET /api/incidents/by-no/:incidentNo/actions — existing disciplinary actions for this case
router.get('/by-no/:incidentNo/actions', async (req, res) => {
  try {
    const rows = await getDb()('incident_actions as a')
      .leftJoin('employees as e','e.id','a.employee_id')
      .leftJoin('users as u','u.id','a.created_by')
      .where('a.incident_no', req.params.incidentNo)
      .select('a.*','e.name as employee_name','u.name as created_by_name')
      .orderBy('a.created_at','desc');
    res.json(rows);
  } catch(e){ res.status(500).json({error:e.message}); }
});

// POST /api/incidents/by-no/:incidentNo/actions
// Body: { actions: [ { employee_id, error_type, penalty, remark }, ... ] }
// Only the employees the reviewer picked get an action row; others in the
// same case are left alone. Every row in the case is flipped to "Action Taken".
// Any action whose penalty is Comment or more severe (None/Spoken excluded)
// also creates a row in `warnings`, carrying the full CCTV report detail plus
// an `active_until` date computed from the Settings duration matrix — while
// that date hasn't passed, a similar new report for the same employee shows
// a reminder banner so the reviewer can consider a higher action themselves.
// A reviewer may only action employees ranked STRICTLY BELOW their own rank
// (admins have no ceiling).
router.post('/by-no/:incidentNo/actions', async (req, res) => {
  const incidentNo = req.params.incidentNo;
  const { actions } = req.body;
  if (!Array.isArray(actions) || actions.length === 0) return res.status(400).json({ error: 'actions[] is required' });
  for (const a of actions) {
    if (!a.employee_id || !PENALTIES.includes(a.penalty)) {
      return res.status(400).json({ error: 'Each action needs a valid employee_id and penalty' });
    }
  }
  try {
    const db = getDb();
    const caseRows = await db('incidents').where('incident_no', incidentNo);
    if (caseRows.length === 0) return res.status(404).json({ error: 'Incident not found' });

    const myLevel = await getCurrentUserLevel(db, req);
    if (myLevel < 0) return res.status(403).json({ error: 'Your account is not linked to an employee record — cannot take action' });

    const created = [];
    for (const a of actions) {
      const emp = await db('employees').where('id', a.employee_id).first();
      const targetLevel = resolveLevel(emp);
      if (myLevel <= targetLevel) {
        return res.status(403).json({ error: `Bạn không có quyền action nhân viên cấp ${targetLevel} (${emp ? emp.name : a.employee_id}) — chỉ được action người cấp thấp hơn bạn` });
      }
      const remark = (a.remark || '').trim() || null;
      const errorType = (a.error_type || '').trim() || null;
      const [actionId] = await db('incident_actions').insert({
        incident_no: incidentNo, employee_id: a.employee_id,
        error_type: errorType, penalty: a.penalty, remark, created_by: req.session.userId,
      });

      let warningId = null;
      if (penaltyCreatesWarning(a.penalty)) {
        warningId = `WRN-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
        const activeUntil = await computeActiveUntil(db, a.penalty);
        await db('warnings').insert({
          id: warningId, employee_id: a.employee_id, employee_name: emp ? emp.name : '',
          warning_ref: incidentNo, subject: errorType || caseRows[0].specific || '',
          location: caseRows[0].location || '', memo: `Penalty: ${a.penalty}. ${caseRows[0].narrative || ''}`.trim(),
          penalty: a.penalty, gaming_date: caseRows[0].gaming_date || null,
          sublocation: caseRows[0].sublocation || null, narrative: caseRows[0].narrative || null,
          remark, active_until: activeUntil,
          created_by: req.session.name || String(req.session.userId), created_date: new Date().toISOString().slice(0,10),
        });
        await db('incident_actions').where('id', actionId).update({ warning_id: warningId });
      }
      created.push({ id: actionId, employee_id: a.employee_id, error_type: errorType, penalty: a.penalty, warning_id: warningId });
    }

    await db('incidents').where('incident_no', incidentNo)
      .update({ status: 'Action Taken', updated_at: new Date().toISOString() });

    res.json({ ok: true, actions: created });
  } catch(e){ res.status(500).json({error:e.message}); }
});

// Power Automate webhook — no session, uses API key
router.post('/webhook', async (req, res) => {
  if (req.headers['x-api-key'] !== process.env.WEBHOOK_KEY) return res.status(401).json({ error: 'Unauthorized' });
  const rows = Array.isArray(req.body) ? req.body : [req.body];
  try {
    const db = getDb();
    let added = 0;
    for (const r of rows) {
      const id = `INC-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;
      await db('incidents').insert({
        id, gaming_date: r.gaming_date||r.gamingDate||null,
        incident_no: r.incident_no||r.incidentNo||'',
        specific: r.specific||'', pos: r.pos||'',
        employee_id: String(r.employee_id||r.employeeId||'').padStart(5,'0'),
        nick_name: r.nick_name||r.nickName||'',
        narrative: r.narrative||'', location: r.location||'',
        sublocation: r.sublocation||'', action_taken: r.action_taken||r.actionTaken||'',
        by_id: r.by_id||r.byId||'', mgr_remark: r.mgr_remark||r.mgrRemark||'',
        status: 'Pending', source_file: r.source_file||'webhook',
      }).onConflict('id').ignore();
      added++;
    }
    res.json({ ok: true, added });
  } catch(e){ res.status(500).json({error:e.message}); }
});


// ============================================================
// routes/incidents.js  — THÊM VÀO CUỐI FILE, TRƯỚC module.exports
// POST /api/incidents/manual
// Tạo case thủ công — actions[] BẮT BUỘC, case luôn kết thúc ở "Action Taken".
// Không có flow Pending trung gian khi tạo tay.
//
// Body shape:
// {
//   // --- Thông tin case ---
//   gaming_date:  "2026-06-30",            // bắt buộc
//   specific:     "Nhân viên rời bàn...",   // bắt buộc — free text
//   location:     "Casino Floor",           // tuỳ chọn
//   sublocation:  "Table 12",              // tuỳ chọn
//   narrative:    "Mô tả chi tiết...",     // tuỳ chọn
//
//   // --- Nhân viên liên quan (ít nhất 1) ---
//   employees: [
//     { employee_id: "00154" },
//     { employee_id: "00201" },
//   ],
//
//   // --- Actions (BẮT BUỘC, ít nhất 1) ---
//   // Không cần phải action hết tất cả nhân viên trong danh sách employees,
//   // nhưng phải có ít nhất 1 action.
//   actions: [
//     {
//       employee_id: "00154",
//       error_type:  "Procedure Violation",
//       penalty:     "Counselling"
//     }
//   ]
// }
//
// Rules:
//   1. Bất kỳ ai đã đăng nhập VÀ có employee_id liên kết đều tạo được.
//   2. Chỉ được action (penalty) nhân viên có rank THẤP HƠN mình.
//   3. actions[] rỗng hoặc thiếu → 400, không tạo case.
//   4. Case luôn ở trạng thái "Action Taken" ngay khi tạo.
//   5. incident_no được sinh tự động (MANUAL-YYYYMMDD-xxxx).
// ============================================================

router.post('/manual', async (req, res) => {
  const {
    gaming_date, specific, location, sublocation, narrative,
    employees = [],
    actions   = [],
  } = req.body;

  // ── 1. Validate bắt buộc ──────────────────────────────────
  if (!gaming_date || !specific?.trim()) {
    return res.status(400).json({ error: 'gaming_date và specific là bắt buộc' });
  }
  if (!Array.isArray(employees) || employees.length === 0) {
    return res.status(400).json({ error: 'Cần ít nhất 1 nhân viên trong danh sách employees[]' });
  }

  // ── 2. Kiểm tra người tạo có employee_id chưa ────────────
  if (!req.session.employeeId) {
    return res.status(403).json({
      error: 'Tài khoản chưa liên kết với nhân viên — không thể tạo case thủ công',
    });
  }

  // ── 3. Validate actions — bắt buộc, ít nhất 1 ───────────
  if (!Array.isArray(actions) || actions.length === 0) {
    return res.status(400).json({ error: 'Case tạo tay phải có ít nhất 1 action — chọn nhân viên, error type và penalty' });
  }
  for (const a of actions) {
    if (!a.employee_id) {
      return res.status(400).json({ error: 'Mỗi action cần có employee_id' });
    }
    if (!ERROR_TYPES.includes(a.error_type)) {
      return res.status(400).json({ error: `error_type không hợp lệ: "${a.error_type}"` });
    }
    if (!PENALTIES.includes(a.penalty)) {
      return res.status(400).json({ error: `penalty không hợp lệ: "${a.penalty}"` });
    }
    // employee bị action phải nằm trong danh sách employees
    const inList = employees.some(e => String(e.employee_id) === String(a.employee_id));
    if (!inList) {
      return res.status(400).json({
        error: `employee_id "${a.employee_id}" trong actions không có trong danh sách employees`,
      });
    }
  }

  try {
    const db = getDb();
    const myLevel = await getCurrentUserLevel(db, req);

    // myLevel < 0 → không có employee row nào khớp (edge case)
    if (myLevel < 0) {
      return res.status(403).json({ error: 'Không xác định được cấp bậc tài khoản' });
    }

    // ── 4. Kiểm tra rank cho từng action ─────────────────────
    for (const a of actions) {
      const emp = await db('employees').where('id', String(a.employee_id)).first();
      if (!emp) {
        return res.status(404).json({ error: `Không tìm thấy nhân viên: ${a.employee_id}` });
      }
      const targetLevel = resolveLevel(emp);
      if (myLevel <= targetLevel) {
        return res.status(403).json({
          error: `Bạn không có quyền action nhân viên "${emp.name}" (cấp ${targetLevel}) — chỉ được action người cấp thấp hơn bạn`,
        });
      }
    }

    // ── 5. Sinh incident_no duy nhất ─────────────────────────
    const datePart  = (gaming_date || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
    const randPart  = Math.random().toString(36).slice(2, 6).toUpperCase();
    const incidentNo = `MANUAL-${datePart}-${randPart}`;

    // Case tạo tay luôn là "Action Taken" — không qua Pending.
    const initialStatus = 'Action Taken';

    // ── 7. Insert rows vào incidents (1 row/nhân viên) ────────
    const insertedIds = [];
    for (const emp of employees) {
      const empId = String(emp.employee_id).padStart(5, '0');
      const empRow = await db('employees').where('id', empId).first();
      const rowId  = `INC-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      await db('incidents').insert({
        id:          rowId,
        gaming_date: gaming_date,
        incident_no: incidentNo,
        specific:    specific.trim(),
        location:    location  || '',
        sublocation: sublocation || '',
        narrative:   narrative || '',
        employee_id: empId,
        nick_name:   empRow?.nick_name || empRow?.name || '',
        status:      initialStatus,
        source_file: 'manual',
        // created_at, updated_at → default db.fn.now()
      });
      insertedIds.push(rowId);
    }

    // ── 8. Insert incident_actions + tạo warnings nếu cần ────
    const createdActions = [];
    for (const a of actions) {
      const empId  = String(a.employee_id).padStart(5, '0');
      const empRow = await db('employees').where('id', empId).first();
      const remark = (a.remark || '').trim() || null;

      const [actionId] = await db('incident_actions').insert({
        incident_no: incidentNo,
        employee_id: empId,
        error_type:  a.error_type,
        penalty:     a.penalty,
        remark,
        created_by:  req.session.userId,
      });

      let warningId = null;
      if (penaltyCreatesWarning(a.penalty)) {
        warningId = `WRN-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const activeUntil = await computeActiveUntil(db, a.penalty);
        await db('warnings').insert({
          id:            warningId,
          employee_id:   empId,
          employee_name: empRow?.name || '',
          warning_ref:   incidentNo,
          subject:       a.error_type,
          location:      location || '',
          memo:          `Penalty: ${a.penalty}. ${narrative || ''}`.trim(),
          penalty:       a.penalty,
          gaming_date:   gaming_date || null,
          sublocation:   sublocation || null,
          narrative:     narrative || null,
          remark,
          active_until:  activeUntil,
          created_by:    req.session.name || String(req.session.userId),
          created_date:  new Date().toISOString().slice(0, 10),
        });
        await db('incident_actions').where('id', actionId).update({ warning_id: warningId });
      }

      createdActions.push({
        id: actionId,
        employee_id: empId,
        error_type:  a.error_type,
        penalty:     a.penalty,
        warning_id:  warningId,
      });
    }

    // ── 9. Trả về kết quả ─────────────────────────────────────
    res.json({
      ok:          true,
      incident_no: incidentNo,
      status:      initialStatus,
      rows_created: insertedIds.length,
      actions:      createdActions,
    });

  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
