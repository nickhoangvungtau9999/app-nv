// routes/import.js
const express  = require('express');
const multer   = require('multer');
const path     = require('path');
const fs       = require('fs');
const { importFile } = require('../db/importer');
const { requireLogin, requireLevel } = require('../middleware/auth');
const { MIN_TAB_MANAGE_LEVEL } = require('../db/constants');
// Level 5+ (Casino Shift Manager) or admin may import data / view the log.
const requireImporter = requireLevel(MIN_TAB_MANAGE_LEVEL);
const { getDb } = require('../db/init');
const router   = express.Router();

const UPLOADS = path.join(__dirname, '../uploads');
fs.mkdirSync(UPLOADS, { recursive: true });

const storage = multer.diskStorage({
  destination: UPLOADS,
  filename: (_, file, cb) => cb(null, `${Date.now()}_${file.originalname}`),
});
const upload = multer({
  storage,
  fileFilter: (_, file, cb) => { const ok=/\.(xlsx|xls)$/i.test(file.originalname); cb(ok?null:new Error('xlsx only'),ok); },
  limits: { fileSize: 20*1024*1024 },
});

router.post('/upload', requireLogin, requireImporter, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file' });
  try {
    const result = await importFile(req.file.path, req.session.userId);
    res.json(result);
  } catch(e){ res.status(500).json({error:e.message}); }
});

// Power Automate sends raw bytes
router.post('/webhook-file', (req, res) => {
  const key = req.headers['x-api-key'];
  if (key !== process.env.WEBHOOK_KEY) return res.status(401).json({ error: 'Unauthorized' });
  const filename = req.headers['x-filename'] || `upload_${Date.now()}.xlsx`;
  const dest = path.join(UPLOADS, `${Date.now()}_${filename}`);
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', async () => {
    fs.writeFileSync(dest, Buffer.concat(chunks));
    try {
      const result = await importFile(dest, null);
      res.json(result);
    } catch(e){ res.status(500).json({error:e.message}); }
  });
});

router.get('/log', requireLogin, requireImporter, async (req, res) => {
  try {
    const rows = await getDb()('import_log as l')
      .leftJoin('users as u','u.id','l.imported_by')
      .select('l.*','u.name as imported_by_name')
      .orderBy('l.created_at','desc').limit(30);
    res.json(rows);
  } catch(e){ res.status(500).json({error:e.message}); }
});

module.exports = router;
