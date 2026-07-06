// routes/auth.js
const express = require('express');
const bcrypt  = require('bcryptjs');
const { getDb } = require('../db/init');
const { resolveLevel } = require('../db/constants');
const router  = express.Router();

async function myLevelResolved(db, session) {
  if (session.role === 'admin') return null; // admin has no ceiling — null means "unlimited" to the frontend
  if (!session.employeeId) return -1;
  const emp = await db('employees').where('id', session.employeeId).first();
  return resolveLevel(emp);
}

router.post('/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Missing credentials' });
  try {
    const db   = getDb();
    const user = await db('users').where('username', username.trim().toLowerCase()).first();
    if (!user || !bcrypt.compareSync(password, user.password))
      return res.status(401).json({ error: 'Invalid username or password' });
    req.session.userId     = user.id;
    req.session.username   = user.username;
    req.session.name       = user.name;
    req.session.role       = user.role;
    req.session.employeeId = user.employee_id || null;
    const level_resolved = await myLevelResolved(db, req.session);
    res.json({ ok: true, user: { id: user.id, username: user.username, name: user.name, role: user.role, employee_id: user.employee_id || null, level_resolved } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));

router.get('/me', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const db = getDb();
    const level_resolved = await myLevelResolved(db, req.session);
    res.json({ id: req.session.userId, username: req.session.username, name: req.session.name, role: req.session.role, employee_id: req.session.employeeId || null, level_resolved });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Logged-in user changes their own password — requires current password for verification
router.post('/change-password', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Not authenticated' });
  const { current_password, new_password } = req.body;
  if (!current_password || !new_password) return res.status(400).json({ error: 'Current and new password are required' });
  if (String(new_password).length < 4) return res.status(400).json({ error: 'New password must be at least 4 characters' });
  try {
    const db   = getDb();
    const user = await db('users').where('id', req.session.userId).first();
    if (!user || !bcrypt.compareSync(current_password, user.password))
      return res.status(401).json({ error: 'Current password is incorrect' });
    await db('users').where('id', user.id).update({ password: bcrypt.hashSync(new_password, 10) });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
