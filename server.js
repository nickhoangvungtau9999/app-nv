require('dotenv').config();
const express = require('express');
const session = require('express-session');
const path    = require('path');
const { initDb } = require('./db/init');

const app  = express();
const PORT = process.env.PORT || 3000;

(async () => {
  await initDb();

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.raw({ type: 'application/octet-stream', limit: '50mb' }));
  app.use(session({
    secret:            process.env.SESSION_SECRET || 'casino-secret-change-me',
    resave:            false,
    saveUninitialized: false,
    cookie:            { maxAge: 8*60*60*1000 },
  }));

  app.use('/api/auth',       require('./routes/auth'));
  app.use('/api/users',      require('./routes/users'));
  app.use('/api/employees',  require('./routes/employees'));
  app.use('/api/incidents',  require('./routes/incidents'));
  app.use('/api/warnings',   require('./routes/warnings'));
  app.use('/api/votes',      require('./routes/votes'));
  app.use('/api/monthly-votes', require('./routes/monthly-votes'));
  app.use('/api/import',     require('./routes/import'));
  app.use('/api/attendance', require('./routes/attendance'));
  app.use('/api/settings',   require('./routes/settings'));

  app.use(express.static(path.join(__dirname, 'public')));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n✓ Casino Staff App running`);
    console.log(`  Local:   http://localhost:${PORT}`);
    console.log(`  Webhook: POST http://<IP>:${PORT}/api/import/webhook-file`);
    console.log(`  API key: ${process.env.WEBHOOK_KEY || '(set WEBHOOK_KEY in .env)'}\n`);
  });
})();
