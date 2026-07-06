// routes/settings.js — Admin Settings (alert thresholds, EOM config, etc.)
const express = require('express');
const { getDb } = require('../db/init');
const { requireAdmin } = require('../middleware/auth');
const { getDefaults, setSetting } = require('../db/appSettings');
const router = express.Router();
router.use(requireAdmin);

// ── GET /api/settings — return all settings as a flat object ─────────────────
router.get('/', async (req, res) => {
  try {
    const db = getDb();
    const rows = await db('app_settings').select('key', 'value');
    const obj = {};
    for (const r of rows) obj[r.key] = r.value;
    // Apply defaults for any missing key
    const defaults = getDefaults();
    for (const [k, v] of Object.entries(defaults)) {
      if (!(k in obj)) obj[k] = String(v);
    }
    res.json(obj);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── POST /api/settings — upsert one or many settings ─────────────────────────
router.post('/', async (req, res) => {
  try {
    const db = getDb();
    const updates = req.body; // { key: value, ... }
    if (!updates || typeof updates !== 'object') return res.status(400).json({ error: 'body must be an object' });
    for (const [key, value] of Object.entries(updates)) {
      await setSetting(db, key, value);
    }
    res.json({ ok: true, updated: Object.keys(updates).length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── GET /api/settings/defaults — return factory defaults ─────────────────────
router.get('/defaults', (req, res) => res.json(getDefaults()));

module.exports = router;
