'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const multer = require('multer');
const config = require('./config');
const { db, one, all, run, audit } = require('./db');
const auth = require('./auth');
const settings = require('./settings');
const lk = require('./livekit');
const rt = require('./realtime');
const { sendTestMail } = require('./mailer');

const router = express.Router();
router.use(auth.requireAdmin);
const started = Date.now();
const logsDir = () => process.env.OM_LOGS || path.join(config.paths.root, '..', 'logs');

// ---------- settings
router.get('/settings', (_req, res) => res.json(settings.getAll()));
router.put('/settings/:section', (req, res) => {
  if (!settings.SCHEMA[req.params.section]) return res.status(404).json({ error: 'not_found' });
  try {
    const changed = settings.save(req.params.section, req.body || {}, req.user.id);
    audit(req.user.id, 'settings_update', { section: req.params.section, fields: changed }, req.ip);
    res.json({ ok: true, changed, values: settings.get(req.params.section) });
  } catch (e) { res.status(400).json({ error: 'validation', message: e.message }); }
});
router.post('/ldap/test', async (req, res) => {
  const c = settings.preview('ldap', req.body.values || {});
  if (!c.url || !c.bindDN || !c.baseDN) return res.status(400).json({ error: 'validation' });
  res.json(await auth.testLdap(c, req.body.testUser, req.body.testPassword));
});
router.post('/smtp/test', async (req, res) => {
  try {
    const c = settings.preview('smtp', req.body.values || {});
    await sendTestMail(req.body.to || req.user.email, { ...c, enabled: true });
    audit(req.user.id, 'smtp_test', { to: req.body.to }, req.ip);
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: 'smtp', message: e.message }); }
});

// ---------- branding logo
const brandDir = () => path.join(config.paths.data, 'branding');
const logoUpload = multer({ dest: path.join(config.paths.data, 'tmp'), limits: { fileSize: 2 * 1024 * 1024 } });
router.post('/branding/logo/:kind', logoUpload.single('file'), (req, res) => {
  const kind = req.params.kind;
  if (!['logo', 'logo-white', 'mark', 'email'].includes(kind) || !req.file) return res.status(400).json({ error: 'validation' });
  const ext = { 'image/png': 'png', 'image/svg+xml': 'svg', 'image/jpeg': 'jpg' }[req.file.mimetype];
  if (!ext || (kind === 'email' && ext !== 'png' && ext !== 'jpg')) { fs.unlink(req.file.path, () => {}); return res.status(400).json({ error: 'bad_type' }); }
  fs.mkdirSync(brandDir(), { recursive: true });
  for (const f of fs.readdirSync(brandDir())) if (f.startsWith(kind + '.')) fs.unlinkSync(path.join(brandDir(), f));
  fs.renameSync(req.file.path, path.join(brandDir(), `${kind}.${ext}`));
  audit(req.user.id, 'branding_logo', { kind }, req.ip);
  res.json({ ok: true });
});
router.delete('/branding/logo/:kind', (req, res) => {
  if (fs.existsSync(brandDir())) for (const f of fs.readdirSync(brandDir())) if (f.startsWith(req.params.kind + '.')) fs.unlinkSync(path.join(brandDir(), f));
  res.json({ ok: true });
});

// ---------- dashboard
// ---- HTTPS certificate
const certs = require('./certs');
const certUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 256 * 1024, files: 4 } });
router.get('/cert', (_req, res) => res.json(certs.info()));
router.get('/cert/download', (_req, res) => {
  const pem = certs.exportPem();
  if (!pem) return res.status(404).json({ error: 'not_found' });
  res.setHeader('Content-Type', 'application/x-x509-ca-cert');
  res.setHeader('Content-Disposition', 'attachment; filename="OpenMeet-Certificate.cer"');
  res.send(pem);
});
router.post('/cert', certUpload.fields([{ name: 'pfx' }, { name: 'cert' }, { name: 'key' }, { name: 'chain' }]), (req, res) => {
  const f = (n) => (req.files && req.files[n] && req.files[n][0] ? req.files[n][0].buffer : null);
  try {
    const out = certs.install({ pfx: f('pfx'), cert: f('cert'), key: f('key'), chain: f('chain'),
      passphrase: req.body.passphrase, keyPassphrase: req.body.keyPassphrase }, { force: req.body.force === '1' });
    audit(req.user.id, 'cert_install', { subject: out.cert.subject, issuer: out.cert.issuer, validTo: out.cert.validTo, fingerprint: out.cert.fingerprint }, req.ip);
    res.json(out);
  } catch (e) {
    const known = ['missing_files', 'cert_not_pem', 'key_not_pem', 'bad_password', 'key_mismatch', 'bad_format', 'invalid_cert', 'expired', 'host_mismatch'];
    if (!known.includes(e.message)) { console.error('[cert]', e); return res.status(500).json({ error: 'server' }); }
    res.status(400).json({ error: e.message, cert: e.detail });
  }
});

router.get('/dashboard', async (_req, res) => {
  const days = 14;
  const series = (sql) => {
    const rows = all(sql, `-${days - 1} days`);
    const map = new Map(rows.map((r) => [r.d, r.n]));
    const out = [];
    for (let i = days - 1; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10); out.push({ d, n: map.get(d) || 0 }); }
    return out;
  };
  const rooms = await lk.listRooms();
  const activeRooms = Array.isArray(rooms) ? rooms : [];
  res.json({
    kpi: {
      users: one('SELECT COUNT(*) n FROM users WHERE disabled=0').n,
      adUsers: one("SELECT COUNT(*) n FROM users WHERE disabled=0 AND source='ldap'").n,
      online: rt.onlineCount(),
      inMeetings: activeRooms.reduce((a, r) => a + (r.numParticipants || 0), 0),
      activeRooms: activeRooms.length,
      meetingsToday: one("SELECT COUNT(*) n FROM meetings WHERE date(start_at)=date('now') AND status='scheduled'").n,
      upcoming: one("SELECT COUNT(*) n FROM meetings WHERE start_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') AND status='scheduled'").n,
      callsToday: one("SELECT COUNT(*) n FROM call_logs WHERE date(started_at)=date('now')").n,
      messagesToday: one("SELECT COUNT(*) n FROM messages WHERE date(created_at)=date('now')").n,
      failedLogins24h: one("SELECT COUNT(*) n FROM audit_log WHERE action='login_failed' AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')").n,
    },
    series: {
      meetings: series("SELECT date(start_at) d, COUNT(*) n FROM meetings WHERE start_at >= date('now', ?) AND status='scheduled' GROUP BY d"),
      calls: series("SELECT date(started_at) d, COUNT(*) n FROM call_logs WHERE started_at >= date('now', ?) GROUP BY d"),
      messages: series("SELECT date(created_at) d, COUNT(*) n FROM messages WHERE created_at >= date('now', ?) GROUP BY d"),
      logins: series("SELECT date(created_at) d, COUNT(DISTINCT user_id) n FROM audit_log WHERE action='login' AND created_at >= date('now', ?) GROUP BY d"),
    },
    topDepartments: all(`SELECT COALESCE(u.department,'—') dept, COUNT(*) n FROM meeting_participants mp JOIN users u ON u.id=mp.user_id
      JOIN meetings m ON m.id=mp.meeting_id WHERE m.start_at >= date('now','-30 days') GROUP BY dept ORDER BY n DESC LIMIT 6`),
    health: {
      web: 'ok',
      media: Array.isArray(rooms) ? 'ok' : `error: ${rooms.error}`,
      ldap: config.auth.ldap.enabled ? 'enabled' : 'disabled',
      smtp: config.smtp.enabled ? 'enabled' : 'disabled',
      https: config.https.enabled ? 'enabled' : 'disabled',
    },
    system: systemInfo(),
  });
});

function dirSize(p) {
  let n = 0;
  try { for (const f of fs.readdirSync(p, { withFileTypes: true })) n += f.isDirectory() ? dirSize(path.join(p, f.name)) : fs.statSync(path.join(p, f.name)).size; } catch { /* missing */ }
  return n;
}
function systemInfo() {
  let dbSize = 0; try { dbSize = fs.statSync(config.paths.db).size; } catch { /* */ }
  return {
    version: require('../package.json').version, node: process.version, platform: `${os.type()} ${os.release()}`, host: os.hostname(),
    uptimeSec: Math.round((Date.now() - started) / 1000), osUptimeSec: Math.round(os.uptime()),
    cpus: os.cpus().length, load: os.loadavg()[0], memTotal: os.totalmem(), memFree: os.freemem(), procMem: process.memoryUsage().rss,
    dbSize, uploadsSize: dirSize(config.paths.uploads), recordingsSize: require('./recordings').usage().bytes, recordingsCount: require('./recordings').usage().count, publicUrl: config.publicUrl, httpsPort: config.https.port,
  };
}
router.get('/system', (_req, res) => res.json(systemInfo()));

// ---------- meetings (all)
router.get('/meetings', (req, res) => {
  const scope = req.query.scope || 'upcoming';
  const q = `%${String(req.query.q || '').trim()}%`;
  const where = scope === 'past' ? "m.end_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')" : scope === 'cancelled' ? "m.status='cancelled'"
    : "m.end_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now') AND m.status='scheduled'";
  const rows = all(`SELECT m.*, u.display_name organizer, (SELECT COUNT(*) FROM meeting_participants WHERE meeting_id=m.id) participants
    FROM meetings m JOIN users u ON u.id=m.organizer_id WHERE ${where} AND (m.title LIKE ? OR m.code LIKE ? OR u.display_name LIKE ?)
    ORDER BY m.start_at ${scope === 'upcoming' ? 'ASC' : 'DESC'} LIMIT 500`, q, q, q);
  res.json(rows.map((m) => ({ code: m.code, title: m.title, organizer: m.organizer, startAt: m.start_at, endAt: m.end_at, status: m.status,
    participants: m.participants + 1, allowGuests: !!m.allow_guests, isInstant: !!m.is_instant })));
});

// ---------- live rooms
router.get('/rooms', async (_req, res) => {
  const rooms = await lk.listRooms();
  if (!Array.isArray(rooms)) return res.status(502).json({ error: 'media', message: rooms.error });
  const out = [];
  for (const r of rooms) {
    const ps = await lk.listParticipants(r.name).catch(() => []);
    const code = r.name.startsWith('meet-') ? r.name.slice(5) : null;
    const m = code ? one('SELECT title FROM meetings WHERE code=?', code) : null;
    out.push({ name: r.name, code, title: m ? m.title : r.name.startsWith('call-') ? 'Call' : r.name, createdAt: Number(r.creationTime) * 1000,
      participants: ps.map((p) => ({ identity: p.identity, name: p.name, joinedAt: Number(p.joinedAt) * 1000,
        audio: p.tracks.some((t) => t.type === 0 && !t.muted), video: p.tracks.some((t) => t.type === 1 && t.source !== 3 && !t.muted), screen: p.tracks.some((t) => t.source === 3) })) });
  }
  res.json(out);
});
router.post('/rooms/:name/end', async (req, res) => { await lk.endRoom(req.params.name); audit(req.user.id, 'room_end', { room: req.params.name }, req.ip); res.json({ ok: true }); });
router.post('/rooms/:name/kick', async (req, res) => {
  try { await lk.removeParticipant(req.params.name, req.body.identity); audit(req.user.id, 'room_kick', { room: req.params.name, identity: req.body.identity }, req.ip); res.json({ ok: true }); }
  catch (e) { res.status(502).json({ error: 'media', message: e.message }); }
});
router.post('/rooms/:name/mute', async (req, res) => {
  try { await lk.muteParticipant(req.params.name, req.body.identity); res.json({ ok: true }); } catch (e) { res.status(502).json({ error: 'media', message: e.message }); }
});

// ---------- users extras
router.post('/users/:id/logout', (req, res) => {
  rt.disconnectUser(Number(req.params.id)); audit(req.user.id, 'force_logout', { id: Number(req.params.id) }, req.ip); res.json({ ok: true });
});
router.post('/users/import', (req, res) => {
  // CSV lines: username,displayName,email,department,title,password
  const lines = String(req.body.csv || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let created = 0; const errors = [];
  for (const [i, l] of lines.entries()) {
    const [username, displayName, email, department, title, password] = l.split(',').map((x) => (x || '').trim());
    if (i === 0 && /username/i.test(username)) continue;
    if (!/^[a-zA-Z0-9._-]{2,64}$/.test(username || '') || !displayName || (password || '').length < (config.security.minPasswordLength || 8)) { errors.push(`line ${i + 1}`); continue; }
    if (one('SELECT 1 FROM users WHERE username=?', username)) { errors.push(`line ${i + 1}: exists`); continue; }
    auth.createLocalUser({ username, displayName, email, department, title, password }); created++;
  }
  audit(req.user.id, 'users_import', { created }, req.ip);
  res.json({ created, errors });
});

// ---------- logs / maintenance
router.get('/logs/:file', (req, res) => {
  const name = { web: 'web.log', media: 'media.log', setup: 'setup.log' }[req.params.file];
  if (!name) return res.status(404).end();
  const p = path.join(logsDir(), name);
  if (!fs.existsSync(p)) return res.json({ lines: [], path: p });
  const st = fs.statSync(p); const size = Math.min(st.size, 256 * 1024);
  const fd = fs.openSync(p, 'r'); const buf = Buffer.alloc(size); fs.readSync(fd, buf, 0, size, st.size - size); fs.closeSync(fd);
  res.json({ path: p, lines: buf.toString('utf8').split(/\r?\n/).slice(-500) });
});
router.get('/backup', (req, res) => {
  const tmp = path.join(os.tmpdir(), `openmeet-backup-${Date.now()}.db`);
  db.exec(`VACUUM INTO '${tmp.replace(/\\/g, '/').replace(/'/g, "''")}'`);
  audit(req.user.id, 'backup_download', null, req.ip);
  res.download(tmp, `openmeet-${new Date().toISOString().slice(0, 10)}.db`, () => fs.unlink(tmp, () => {}));
});
router.post('/restart', (req, res) => {
  audit(req.user.id, 'service_restart', null, req.ip);
  res.json({ ok: true });
  setTimeout(() => process.exit(0), 500); // the Windows service host restarts the process
});
router.get('/audit', (req, res) => {
  const q = `%${String(req.query.q || '').trim()}%`;
  res.json(all(`SELECT a.id, a.action, a.detail, a.ip, a.created_at, u.display_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
    WHERE a.action LIKE ? OR IFNULL(u.display_name,'') LIKE ? OR IFNULL(a.detail,'') LIKE ? ORDER BY a.id DESC LIMIT 1000`, q, q, q));
});

module.exports = router;
