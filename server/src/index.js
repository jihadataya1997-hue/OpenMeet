'use strict';
process.removeAllListeners('warning'); // hide node:sqlite experimental notice
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const express = require('express');
const httpProxy = require('http-proxy');
const config = require('./config');
require('./db');
const settings = require('./settings');
const mailer = require('./mailer');
const auth = require('./auth');
const meetings = require('./meetings');
const chat = require('./chat');
const users = require('./users');
const realtime = require('./realtime');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

// ---- LiveKit signaling proxy: one HTTPS origin for everything (/rtc -> 127.0.0.1:7880)
const proxy = httpProxy.createProxyServer({ target: config.livekit.internalUrl, ws: true, xfwd: true });
proxy.on('error', (err, _req, res) => {
  console.error('[rtc-proxy]', err.message);
  if (res && res.writeHead && !res.headersSent) { res.writeHead(502); res.end('media server unavailable'); }
  else if (res && res.destroy) res.destroy();
});
const isRtc = (url) => url.startsWith('/rtc');
app.use((req, res, next) => (isRtc(req.url) ? proxy.web(req, res) : next()));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self)');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});
app.use(express.json({ limit: '1mb' }));

// CSRF guard for cookie-authenticated state changes: require same-origin for non-GET API calls
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.headers.authorization) return next();
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'bad_origin' });
  next();
});

app.use('/api/admin', require('./admin'));
app.use('/api', users);
app.use('/api/meetings', meetings.router);
app.use('/api/recordings', require('./recordings').router);
app.use('/api', chat.router);
app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));

// ---- branding: uploaded logos override the defaults shipped in web/assets
const BRAND_DEFAULTS = { logo: 'logo-h.png', 'logo-white': 'logo-h-white.png', mark: 'logo-mark.png', email: 'logo-email.png' };
app.get('/branding/:kind', (req, res) => {
  const kind = req.params.kind.replace(/\.\w+$/, '');
  if (!BRAND_DEFAULTS[kind]) return res.status(404).end();
  const dir = path.join(config.paths.data, 'branding');
  const custom = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => f.startsWith(kind + '.'));
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(custom ? path.join(dir, custom) : path.join(config.paths.web, 'assets', BRAND_DEFAULTS[kind]));
});
app.get('/branding.css', (_req, res) => {
  const b = config.branding || {};
  res.type('text/css').setHeader('Cache-Control', 'no-cache');
  res.send(`:root{--brand:${b.primary || '#4F46E5'};--accent:${b.accent || '#06B6D4'};}`);
});

// ---- web client
const lkDist = path.dirname(require.resolve('livekit-client'));
app.get('/vendor/livekit-client.umd.js', (_req, res) => res.sendFile(path.join(lkDist, 'livekit-client.umd.js')));
app.use(express.static(config.paths.web, { index: 'index.html', maxAge: '1h' }));
app.get(['/join/:code', '/app', '/app/*'], (_req, res) => res.sendFile(path.join(config.paths.web, 'index.html')));

app.use((err, _req, res, _next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'file_too_large' });
  console.error('[http]', err);
  res.status(500).json({ error: 'server' });
});

function onUpgrade(req, socket, head) {
  if (isRtc(req.url)) proxy.ws(req, socket, head);
}

const servers = [];
if (config.https.enabled) {
  const tls = config.https.pfxPath
    ? { pfx: fs.readFileSync(config.https.pfxPath), passphrase: config.https.pfxPassphrase }
    : { cert: fs.readFileSync(config.https.certPath), key: fs.readFileSync(config.https.keyPath) };
  const s = https.createServer(tls, app);
  require('./certs').setServer(s, tls);
  s.on('upgrade', onUpgrade);
  realtime.attach(s);
  s.listen(config.https.port, () => console.log(`[openmeet] HTTPS listening on :${config.https.port}`));
  servers.push(s);
  if (config.http.redirectToHttps) {
    http.createServer((req, res) => {
      const host = (req.headers.host || '').replace(/:\d+$/, '');
      res.writeHead(301, { Location: `https://${host}${config.https.port === 443 ? '' : ':' + config.https.port}${req.url}` });
      res.end();
    }).listen(config.http.port, () => console.log(`[openmeet] HTTP redirect on :${config.http.port}`));
  }
} else {
  const s = http.createServer(app);
  s.on('upgrade', onUpgrade);
  realtime.attach(s);
  s.listen(config.http.port, () => console.log(`[openmeet] HTTP listening on :${config.http.port} (no TLS – camera/mic only work on localhost)`));
  servers.push(s);
}

meetings.router.setNotifier(realtime.notifyUser);
meetings.startReminderLoop();

let ldapTimer = null;
function scheduleLdap(runNow) {
  clearInterval(ldapTimer); ldapTimer = null;
  if (!config.auth.ldap.enabled) return;
  const sync = () => auth.syncDirectory().catch((e) => console.error('[ldap] sync failed:', e.message));
  if (runNow) setTimeout(sync, 3000);
  ldapTimer = setInterval(sync, Math.max(1, config.auth.ldap.syncIntervalHours) * 3600e3); ldapTimer.unref();
}
scheduleLdap(true);
settings.onChange((section) => {
  if (section === 'ldap') scheduleLdap(true);
  if (section === 'smtp') mailer.resetTransport();
  if (section === 'general') config.publicUrl = String(config.publicUrl).replace(/\/+$/, '');
});

const { one } = require('./db');
if (!one('SELECT 1 FROM users LIMIT 1')) {
  console.log('[openmeet] No users yet. Create the first administrator with:  node src/cli.js create-admin <username> <password>');
}
process.on('unhandledRejection', (e) => console.error('[unhandled]', e));
