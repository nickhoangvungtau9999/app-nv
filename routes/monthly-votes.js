// routes/monthly-votes.js
// Monthly Manager Vote: each manager (level >= 4) picks 2 employees (level 1–2)
// per month. SSM+ (level >= 6) reviews the aggregated list and agrees/disagrees
// per employee, then the period can be marked "submitted" (printed for HR).
const express = require('express');
const { getDb } = require('../db/init');
const { requireLogin } = require('../middleware/auth');
const { resolveLevel } = require('../db/constants');
const router = express.Router();
router.use(requireLogin);

const MIN_VOTER_LEVEL   = 4;  // PIT Manager+
const MIN_REVIEWER_LEVEL = 6; // Casino Senior Shift Manager+
const VOTE_LIMIT        = 2;  // picks per manager per month
const VOTE_CLOSE_DAY    = 29; // last day inclusive
// Employees eligible to be voted for: level 1 or 2 (Dealer, Inspector)
const ELIGIBLE_MAX_LEVEL = 2;

function currentPeriod() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// Get caller's resolved level from DB
async function myLevel(db, session) {
  if (session.role === 'admin') return Infinity;
  if (!session.employeeId) return -1;
  const emp = await db('employees').where('id', session.employeeId).first();
  return resolveLevel(emp);
}

// ─── GET /api/monthly-votes/periods ──────────────────────────────────────────
// Returns a list of all periods that have at least one vote, plus current period.
// Used by SSM history view.
router.get('/periods', async (req, res) => {
  try {
    const db = getDb();
    const level = await myLevel(db, req.session);
    if (req.session.role !== 'admin' && level < MIN_REVIEWER_LEVEL) {
      return res.status(403).json({ error: 'SSM trở lên mới xem được danh sách này' });
    }
    const rows = await db('monthly_votes').distinct('period').orderBy('period', 'desc');
    const periods = rows.map(r => r.period);
    const cur = currentPeriod();
    if (!periods.includes(cur)) periods.unshift(cur);
    res.json({ periods, current: cur });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── GET /api/monthly-votes/my?period=YYYY-MM ────────────────────────────────
// Returns the current manager's own picks for the period.
router.get('/my', async (req, res) => {
  const period = req.query.period || currentPeriod();
  try {
    const db = getDb();
    const level = await myLevel(db, req.session);
    if (req.session.role !== 'admin' && level < MIN_VOTER_LEVEL) {
      return res.status(403).json({ error: 'Chỉ PIT Manager trở lên mới được vote' });
    }

    // Voting window: day 1–VOTE_CLOSE_DAY of the period month.
    // If period === current month and today > VOTE_CLOSE_DAY → closed.
    const now = new Date();
    const cur = currentPeriod();
    const votingOpen = period !== cur || now.getDate() <= VOTE_CLOSE_DAY;
    const voteCloseDay = VOTE_CLOSE_DAY;

    // My picks this period
    const picks = await db('monthly_votes as mv')
      .leftJoin('employees as e', 'e.id', 'mv.employee_id')
      .where({ 'mv.period': period, 'mv.voter_user_id': req.session.userId })
      .select('mv.id', 'mv.employee_id', 'e.name as employee_name', 'e.position', 'mv.created_at');

    // Eligible candidates: Active, level 1–2
    const candidates = (await db('employees').where('status', 'Active').select('id', 'name', 'position', 'level'))
      .filter(e => { const lv = resolveLevel(e); return lv >= 1 && lv <= ELIGIBLE_MAX_LEVEL; })
      .sort((a, b) => a.name.localeCompare(b.name));

    res.json({ period, picks, candidates, voting_open: votingOpen, vote_close_day: voteCloseDay, vote_limit: VOTE_LIMIT });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── POST /api/monthly-votes/my ──────────────────────────────────────────────
// Body: { period?, employee_ids: [id1, id2] }
// Replaces the caller's picks for the period entirely (upsert).
router.post('/my', async (req, res) => {
  const period = req.body.period || currentPeriod();
  const { employee_ids } = req.body;
  if (!Array.isArray(employee_ids) || employee_ids.length !== VOTE_LIMIT) {
    return res.status(400).json({ error: `Phải chọn đúng ${VOTE_LIMIT} nhân viên` });
  }
  if (new Set(employee_ids).size !== VOTE_LIMIT) {
    return res.status(400).json({ error: 'Không được chọn trùng nhân viên' });
  }
  try {
    const db = getDb();
    const level = await myLevel(db, req.session);
    if (req.session.role !== 'admin' && level < MIN_VOTER_LEVEL) {
      return res.status(403).json({ error: 'Chỉ PIT Manager trở lên mới được vote' });
    }

    // Check voting window
    const now = new Date();
    const cur = currentPeriod();
    if (period === cur && now.getDate() > VOTE_CLOSE_DAY) {
      return res.status(400).json({ error: `Đã hết thời gian vote (đóng ngày ${VOTE_CLOSE_DAY})` });
    }
    if (period < cur) {
      return res.status(400).json({ error: 'Không thể vote cho tháng đã qua' });
    }

    // Validate employees
    for (const eid of employee_ids) {
      const emp = await db('employees').where('id', eid).first();
      if (!emp) return res.status(404).json({ error: `Không tìm thấy nhân viên ${eid}` });
      const lv = resolveLevel(emp);
      if (lv < 1 || lv > ELIGIBLE_MAX_LEVEL) {
        return res.status(400).json({ error: `${emp.name} không đủ điều kiện (level 1–2 only)` });
      }
    }

    // Atomic replace: delete old picks → insert new picks
    await db.transaction(async trx => {
      await trx('monthly_votes').where({ period, voter_user_id: req.session.userId }).del();
      await trx('monthly_votes').insert(
        employee_ids.map(eid => ({ period, voter_user_id: req.session.userId, employee_id: eid }))
      );
    });

    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── GET /api/monthly-votes/review?period=YYYY-MM ────────────────────────────
// SSM+ view: aggregated vote counts per employee + decision status.
router.get('/review', async (req, res) => {
  const period = req.query.period || currentPeriod();
  try {
    const db = getDb();
    const level = await myLevel(db, req.session);
    if (req.session.role !== 'admin' && level < MIN_REVIEWER_LEVEL) {
      return res.status(403).json({ error: 'SSM trở lên mới xem được' });
    }

    // All votes for this period with voter info
    const votes = await db('monthly_votes as mv')
      .leftJoin('employees as e', 'e.id', 'mv.employee_id')
      .leftJoin('users as u', 'u.id', 'mv.voter_user_id')
      .where('mv.period', period)
      .select(
        'mv.employee_id', 'e.name as employee_name', 'e.position as employee_position',
        'mv.voter_user_id', 'u.name as voter_name', 'mv.created_at'
      )
      .orderBy('e.name');

    // Group by employee
    const byEmp = {};
    for (const v of votes) {
      if (!byEmp[v.employee_id]) {
        byEmp[v.employee_id] = {
          employee_id: v.employee_id,
          employee_name: v.employee_name,
          employee_position: v.employee_position,
          vote_count: 0,
          voters: [],
          decision: null,
          decided_by_name: null,
          decided_at: null,
        };
      }
      byEmp[v.employee_id].vote_count++;
      byEmp[v.employee_id].voters.push({ name: v.voter_name, at: v.created_at });
    }

    // Merge decisions
    const decisions = await db('monthly_vote_decisions as d')
      .leftJoin('users as u', 'u.id', 'd.decided_by')
      .where('d.period', period)
      .select('d.employee_id', 'd.decision', 'u.name as decided_by_name', 'd.decided_at');
    for (const dec of decisions) {
      if (byEmp[dec.employee_id]) {
        byEmp[dec.employee_id].decision = dec.decision;
        byEmp[dec.employee_id].decided_by_name = dec.decided_by_name;
        byEmp[dec.employee_id].decided_at = dec.decided_at;
      }
    }

    // Sorted: most votes first, then name
    const list = Object.values(byEmp).sort((a, b) => b.vote_count - a.vote_count || a.employee_name.localeCompare(b.employee_name));

    // Manager participation summary
    const managerVotes = await db('monthly_votes as mv')
      .leftJoin('users as u', 'u.id', 'mv.voter_user_id')
      .where('mv.period', period)
      .select('mv.voter_user_id', 'u.name as voter_name')
      .groupBy('mv.voter_user_id');

    // Submitted flag
    const submittedKey = `mv_submitted_${period}`;
    const submittedRow = await db('app_settings').where('key', submittedKey).first();
    const submitted = submittedRow ? JSON.parse(submittedRow.value) : null;

    // Voting window status
    const now = new Date();
    const cur = currentPeriod();
    const votingOpen = period !== cur || now.getDate() <= VOTE_CLOSE_DAY;

    res.json({ period, list, managers_voted: managerVotes, submitted, voting_open: votingOpen, vote_close_day: VOTE_CLOSE_DAY });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── POST /api/monthly-votes/review/decide ───────────────────────────────────
// Body: { period, employee_id, decision: 'agree'|'disagree' }
router.post('/review/decide', async (req, res) => {
  const { period, employee_id, decision } = req.body;
  if (!period || !employee_id || !['agree', 'disagree'].includes(decision)) {
    return res.status(400).json({ error: 'period, employee_id, decision(agree|disagree) required' });
  }
  try {
    const db = getDb();
    const level = await myLevel(db, req.session);
    if (req.session.role !== 'admin' && level < MIN_REVIEWER_LEVEL) {
      return res.status(403).json({ error: 'SSM trở lên mới được duyệt' });
    }

    // Block if already submitted
    const submittedRow = await db('app_settings').where('key', `mv_submitted_${period}`).first();
    if (submittedRow) return res.status(400).json({ error: 'Tháng này đã submit, không thể thay đổi' });

    // Upsert decision
    const existing = await db('monthly_vote_decisions').where({ period, employee_id }).first();
    const now = new Date().toISOString();
    if (existing) {
      await db('monthly_vote_decisions').where({ period, employee_id })
        .update({ decision, decided_by: req.session.userId, decided_at: now });
    } else {
      await db('monthly_vote_decisions').insert({ period, employee_id, decision, decided_by: req.session.userId, decided_at: now });
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ─── POST /api/monthly-votes/review/submit ───────────────────────────────────
// Marks the period as submitted (for HR). Idempotent.
router.post('/review/submit', async (req, res) => {
  const { period } = req.body;
  if (!period) return res.status(400).json({ error: 'period required' });
  try {
    const db = getDb();
    const level = await myLevel(db, req.session);
    if (req.session.role !== 'admin' && level < MIN_REVIEWER_LEVEL) {
      return res.status(403).json({ error: 'SSM trở lên mới được submit' });
    }
    const key = `mv_submitted_${period}`;
    const existing = await db('app_settings').where('key', key).first();
    const val = JSON.stringify({ submitted_by: req.session.name, submitted_at: new Date().toISOString() });
    if (existing) {
      await db('app_settings').where('key', key).update({ value: val });
    } else {
      await db('app_settings').insert({ key, value: val });
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
