// routes/users.js — admin manages login accounts and links them to an employee record
const express  = require('express');
const bcrypt   = require('bcryptjs');
const { getDb } = require('../db/init');
const { resolveLevel, MIN_LOGIN_LEVEL } = require('../db/constants');
const { requireLogin, requireAdmin } = require('../middleware/auth');
const router = express.Router();
router.use(requireLogin, requireAdmin);

const DEFAULT_PASSWORD = '1234';

// Build a username from the part before "@" in the employee's email,
// e.g. "VuHoang.Nguyen@thegrandhotram.com" -> "vuhoang.nguyen"
function usernameFromEmail(email) {
  const at = String(email || '').trim().split('@')[0];
  if (!at) return '';
  return at.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9.]/g, '');
}

// Fallback when the employee has no email on file: build from their name,
// e.g. "NGUYEN HOANG HIEP" -> "hiep.nguyen" (firstname = last word, lastname = first word)
function usernameFromName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  const firstName = parts[parts.length - 1].toLowerCase();
  const lastName  = parts[0].toLowerCase();
  const base = lastName ? `${firstName}.${lastName}` : firstName;
  return base.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9.]/g, '');
}

// List all users (with linked employee info)
router.get('/', async (req, res) => {
  try {
    const rows = await getDb()('users as u')
      .leftJoin('employees as e', 'e.id', 'u.employee_id')
      .select('u.id', 'u.username', 'u.name', 'u.role', 'u.employee_id', 'u.created_at',
               'e.name as emp_name', 'e.position as emp_position', 'e.level as emp_level');
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Helper: employees eligible for a login (Floater / level 3 and above)
router.get('/eligible-employees', async (req, res) => {
  try {
    const all = await getDb()('employees').where('status', 'Active').select('id', 'name', 'position', 'level', 'email');
    const eligible = all.filter(e => resolveLevel(e) >= MIN_LOGIN_LEVEL);
    res.json(eligible.sort((a, b) => a.name.localeCompare(b.name)));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Bulk-create login accounts for every active employee ranked Floater (level 3) and above
// who doesn't already have a linked user account. Username is derived from the employee's
// name; password defaults to "1234" and the employee can change it themselves afterward.
router.post('/bulk-create-from-floater', async (req, res) => {
  try {
    const db = getDb();
    const employees = await db('employees').where('status', 'Active').select('id', 'name', 'position', 'level', 'email');
    const eligible = employees.filter(e => resolveLevel(e) >= MIN_LOGIN_LEVEL);

    const linkedIds = new Set(
      (await db('users').whereNotNull('employee_id').select('employee_id')).map(u => String(u.employee_id))
    );
    const existingUsernames = new Set(
      (await db('users').select('username')).map(u => u.username)
    );

    const created = [];
    const skippedAlready = [];
    const skippedNoName = [];

    for (const emp of eligible) {
      if (linkedIds.has(String(emp.id))) { skippedAlready.push({ id: emp.id, name: emp.name }); continue; }
      let base = usernameFromEmail(emp.email) || usernameFromName(emp.name);
      if (!base) { skippedNoName.push({ id: emp.id, name: emp.name }); continue; }

      let username = base;
      let n = 2;
      while (existingUsernames.has(username)) { username = `${base}${n}`; n++; }
      existingUsernames.add(username);

      const [id] = await db('users').insert({
        username,
        password: bcrypt.hashSync(DEFAULT_PASSWORD, 10),
        name: emp.name,
        role: 'user',
        employee_id: emp.id,
      });
      created.push({ id, username, employee_id: emp.id, name: emp.name, position: emp.position });
    }

    res.json({
      ok: true,
      created_count: created.length,
      created,
      skipped_already_linked: skippedAlready.length,
      skipped_no_name: skippedNoName.length,
      default_password: DEFAULT_PASSWORD,
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/', async (req, res) => {
  const { username, password, name, role, employee_id } = req.body;
  if (!username || !password || !name) return res.status(400).json({ error: 'username, password, name are required' });
  try {
    const db = getDb();
    if (employee_id) {
      const emp = await db('employees').where('id', employee_id).first();
      if (!emp) return res.status(400).json({ error: 'employee_id not found' });
      if (resolveLevel(emp) < MIN_LOGIN_LEVEL) return res.status(400).json({ error: 'Employee rank is below Floater — not eligible for a login' });
    }
    const [id] = await db('users').insert({
      username: username.trim().toLowerCase(),
      password: bcrypt.hashSync(password, 10),
      name: name.trim(),
      role: role === 'admin' ? 'admin' : 'user',
      employee_id: employee_id || null,
    });
    res.json({ ok: true, id });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'Username already exists' });
    res.status(500).json({ error: e.message });
  }
});

router.put('/:id', async (req, res) => {
  const { name, role, employee_id, password } = req.body;
  try {
    const db = getDb();
    if (employee_id) {
      const emp = await db('employees').where('id', employee_id).first();
      if (!emp) return res.status(400).json({ error: 'employee_id not found' });
      if (resolveLevel(emp) < MIN_LOGIN_LEVEL) return res.status(400).json({ error: 'Employee rank is below Floater — not eligible for a login' });
    }
    const update = {};
    if (name !== undefined) update.name = name.trim();
    if (role !== undefined) update.role = role === 'admin' ? 'admin' : 'user';
    if (employee_id !== undefined) update.employee_id = employee_id || null;
    if (password) update.password = bcrypt.hashSync(password, 10);
    await db('users').where('id', req.params.id).update(update);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/:id', async (req, res) => {
  try {
    if (Number(req.params.id) === req.session.userId) return res.status(400).json({ error: 'Cannot delete your own account' });
    await getDb()('users').where('id', req.params.id).del();
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

module.exports = router;
