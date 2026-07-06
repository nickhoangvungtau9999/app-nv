// middleware/auth.js
function requireLogin(req, res, next) {
  if (req.session && req.session.userId) return next();
  res.status(401).json({ error: 'Not authenticated' });
}

function requireAdmin(req, res, next) {
  if (req.session && req.session.role === 'admin') return next();
  res.status(403).json({ error: 'Admin only' });
}

// Resolve the logged-in user's rank level.
// admin => Infinity (no ceiling), no linked employee => -1.
async function getSessionLevel(req) {
  if (!req.session || !req.session.userId) return -1;
  if (req.session.role === 'admin') return Infinity;
  if (!req.session.employeeId) return -1;
  // Lazy requires to avoid any circular-import surprises at module load time.
  const { getDb } = require('../db/init');
  const { resolveLevel } = require('../db/constants');
  const emp = await getDb()('employees').where('id', req.session.employeeId).first();
  return resolveLevel(emp);
}

// Factory: only users at `min` level or above (or admins) may proceed.
function requireLevel(min) {
  return async (req, res, next) => {
    try {
      const lvl = await getSessionLevel(req);
      if (lvl >= min) return next();
      res.status(403).json({ error: `Chỉ level ${min} trở lên (hoặc admin) mới được thực hiện thao tác này` });
    } catch (e) { res.status(500).json({ error: e.message }); }
  };
}

module.exports = { requireLogin, requireAdmin, getSessionLevel, requireLevel };
