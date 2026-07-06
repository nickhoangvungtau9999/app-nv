// routes/attendance.js
const express = require('express');
const { requireLogin } = require('../middleware/auth');
const { getDb } = require('../db/init');
const router = express.Router();

// GET /api/attendance  — paginated list with filters
router.get('/', requireLogin, async (req, res) => {
  try {
    const db = getDb();
    const { page = 1, limit = 50, att_type, position, search, date_from, date_to, sort = 'date_desc' } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);

    const ATT_ORDER_BY = {
      date_desc: ['notice_date', 'desc'],
      date_asc:  ['notice_date', 'asc'],
      name_asc:  ['name', 'asc'],
      name_desc: ['name', 'desc'],
      id_asc:    ['employee_id', 'asc'],
      id_desc:   ['employee_id', 'desc'],
    };
    const [orderCol, orderDir] = ATT_ORDER_BY[sort] || ATT_ORDER_BY.date_desc;
    let q = db('attendance_log').orderBy(orderCol, orderDir);
    if (att_type)   q = q.where('att_type', att_type);
    if (position)   q = q.where('position', position);
    if (date_from)  q = q.where('start_date', '>=', date_from);
    if (date_to)    q = q.where('start_date', '<=', date_to);
    if (search)     q = q.where(b => b.where('name','like',`%${search}%`).orWhere('employee_id','like',`%${search}%`).orWhere('reason','like',`%${search}%`));

    const [{ total }] = await q.clone().count('* as total');
    const rows = await q.limit(parseInt(limit)).offset(offset);
    res.json({ total, rows });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// GET /api/attendance/stats — summary counts
router.get('/stats', requireLogin, async (req, res) => {
  try {
    const db = getDb();
    const byType  = await db('attendance_log').select('att_type').count('* as count').groupBy('att_type');
    const byPos   = await db('attendance_log').select('position').count('* as count').groupBy('position');
    const byMonth = await db.raw(`
      SELECT substr(start_date,1,7) as month, COUNT(*) as count
      FROM attendance_log WHERE start_date IS NOT NULL
      GROUP BY month ORDER BY month DESC LIMIT 6
    `);
    const total   = await db('attendance_log').count('* as count').first();
    res.json({ total: total.count, byType, byPos, byMonth: byMonth });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
