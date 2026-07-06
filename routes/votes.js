// routes/votes.js — Employee of the Month voting
const express  = require('express');
const { getDb } = require('../db/init');
const { requireLogin, requireAdmin } = require('../middleware/auth');
const { resolveLevel, EOM_MAX_VOTABLE_LEVEL } = require('../db/constants');
const router = express.Router();
router.use(requireLogin);

function currentPeriod() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// ════════════════════ EOM (Employee of the Month) ════════════════════

// GET /api/votes/eom?period=YYYY-MM — votable employees (level 1-3, active),
// current tally, whether I've voted, and the approved result (if any).
router.get('/eom', async (req, res) => {
  const period = req.query.period || currentPeriod();
  try {
    const db = getDb();
    const candidates = (await db('employees').where('status', 'Active').select('id', 'name', 'position', 'level'))
      .filter(e => resolveLevel(e) >= 1 && resolveLevel(e) <= EOM_MAX_VOTABLE_LEVEL);

    const votes = await db('eom_votes').where('period', period);
    const tally = {};
    for (const v of votes) tally[v.employee_id] = (tally[v.employee_id] || 0) + 1;

    const myVote = await db('eom_votes').where({ period, voter_user_id: req.session.userId }).first();
    const result = await db('eom_results as r')
      .leftJoin('employees as e', 'e.id', 'r.employee_id')
      .where('r.period', period).select('r.*', 'e.name as employee_name').first();

    const ranked = candidates
      .map(c => ({ ...c, votes: tally[c.id] || 0 }))
      .sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name));

    res.json({
      period, candidates: ranked, total_votes: votes.length,
      my_vote_employee_id: myVote ? myVote.employee_id : null,
      result: result || null,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/votes/eom — { employee_id, period? } — one vote per user per month
router.post('/eom', async (req, res) => {
  const period = req.body.period || currentPeriod();
  const { employee_id } = req.body;
  if (!employee_id) return res.status(400).json({ error: 'employee_id is required' });
  try {
    const db = getDb();
    const emp = await db('employees').where('id', employee_id).first();
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    const level = resolveLevel(emp);
    if (level < 1 || level > EOM_MAX_VOTABLE_LEVEL) {
      return res.status(400).json({ error: 'Chỉ được vote cho nhân viên cấp Dealer đến Floor Supervisor (level 1-3)' });
    }
    const existing = await db('eom_votes').where({ period, voter_user_id: req.session.userId }).first();
    if (existing) {
      await db('eom_votes').where('id', existing.id).update({ employee_id });
    } else {
      await db('eom_votes').insert({ period, voter_user_id: req.session.userId, employee_id });
    }
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/votes/eom/approve — admin only — { period, employee_id } — locks in the winner
router.post('/eom/approve', requireAdmin, async (req, res) => {
  const { period, employee_id } = req.body;
  if (!period || !employee_id) return res.status(400).json({ error: 'period and employee_id are required' });
  try {
    const db = getDb();
    const emp = await db('employees').where('id', employee_id).first();
    if (!emp) return res.status(404).json({ error: 'Employee not found' });
    await db('eom_results').where('period', period).del();
    await db('eom_results').insert({ period, employee_id, approved_by: req.session.userId });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
