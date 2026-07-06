// routes/warnings.js
const express = require('express');
const { getDb } = require('../db/init');
const { requireLogin } = require('../middleware/auth');
const router = express.Router();
router.use(requireLogin);

router.get('/', async (req, res) => {
  try {
    const rows = await getDb()('warnings as w')
      .leftJoin('employees as e','e.id','w.employee_id')
      .select('w.*','e.position as emp_position')
      .orderBy('w.created_date','desc');
    const today = new Date().toISOString().slice(0,10);
    const withStatus = rows.map(w => ({ ...w, is_active: !!(w.active_until && w.active_until >= today) }));
    res.json(withStatus);
  } catch(e){ res.status(500).json({error:e.message}); }
});

module.exports = router;
