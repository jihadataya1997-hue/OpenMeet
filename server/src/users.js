'use strict';
const express = require('express');
const config = require('./config');
const { one, all, run, audit } = require('./db');
const auth = require('./auth');
const rt = require('./realtime');
const lk = require('./livekit');
const { sendTestMail } = require('./mailer');

const router = express.Router();
const dirUser = (u) => ({ id: u.id, displayName: u.display_name, email: u.email, department: u.department, title: u.title, phone: u.phone,
  status: rt.statusOf(u.id) });

// ---- session
router.post('/auth/login', async (req, res) => {
  const r = await auth.login(req.body.username, req.body.password, req.ip);
  if (!r.ok) return res.status(r.reason === 'locked' ? 429 : 401).json({ error: r.reason });
  const secure = req.secure;
  res.setHeader('Set-Cookie', `${auth.COOKIE}=${encodeURIComponent(r.token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${config.sessionHours * 3600}${secure ? '; Secure' : ''}`);
  res.json({ user: auth.publicUser(r.user), token: r.token });
});
router.post('/auth/logout', (_req, res) => {
  res.setHeader('Set-Cookie', `${auth.COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});
router.get('/auth/me', auth.requireAuth, (req, res) => res.json({ user: auth.publicUser(req.user), token: auth.issueToken(req.user) }));
router.get('/config', (_req, res) => res.json({ serverName: config.serverName, defaultLanguage: config.defaultLanguage,
  ldapEnabled: !!config.auth.ldap.enabled, ldapDomain: config.auth.ldap.domain, timezone: config.timezone, version: require('../package.json').version,
  branding: config.branding, features: config.features, meetings: { defaultDurationMinutes: config.meetings.defaultDurationMinutes, allowGuestsByDefault: config.meetings.allowGuestsByDefault },
  minPasswordLength: config.security.minPasswordLength, maxFileMB: config.uploads.maxFileMB,
  clientDownload: require('fs').existsSync(require('path').join(config.paths.web, 'downloads', 'OpenMeet-Setup.exe')) }));

router.patch('/me', auth.requireAuth, (req, res) => {
  if (req.body.language && ['ar', 'en'].includes(req.body.language)) run('UPDATE users SET language=? WHERE id=?', req.body.language, req.user.id);
  res.json({ ok: true });
});
router.post('/me/password', auth.requireAuth, (req, res) => {
  if (req.user.source !== 'local') return res.status(400).json({ error: 'ldap_account' });
  const { current, next } = req.body;
  if (!require('bcryptjs').compareSync(String(current || ''), req.user.password_hash || '')) return res.status(400).json({ error: 'bad_password' });
  if (String(next || '').length < (config.security.minPasswordLength || 8)) return res.status(400).json({ error: 'weak_password' });
  auth.setPassword(req.user.id, next);
  audit(req.user.id, 'password_change', null, req.ip);
  res.json({ ok: true });
});

// ---- directory
router.get('/users', auth.requireAuth, (req, res) => {
  const q = `%${String(req.query.q || '').trim()}%`;
  const rows = all(`SELECT * FROM users WHERE disabled=0 AND (display_name LIKE ? OR username LIKE ? OR IFNULL(email,'') LIKE ? OR IFNULL(department,'') LIKE ?)
    ORDER BY display_name LIMIT 1000`, q, q, q, q);
  res.json(rows.map(dirUser));
});

router.get('/calls', auth.requireAuth, (req, res) => {
  const rows = all(`SELECT c.*, a.display_name AS caller_name, b.display_name AS callee_name FROM call_logs c
    JOIN users a ON a.id=c.caller_id LEFT JOIN users b ON b.id=c.callee_id
    WHERE c.caller_id=? OR c.callee_id=? ORDER BY c.id DESC LIMIT 100`, req.user.id, req.user.id);
  res.json(rows.map((c) => ({ id: c.id, outgoing: c.caller_id === req.user.id, peerId: c.caller_id === req.user.id ? c.callee_id : c.caller_id,
    peerName: c.caller_id === req.user.id ? c.callee_name : c.caller_name, video: !!c.video, status: c.status, startedAt: c.started_at,
    answeredAt: c.answered_at, endedAt: c.ended_at })));
});

// ---- admin
router.get('/admin/users', auth.requireAdmin, (_req, res) => {
  res.json(all('SELECT * FROM users ORDER BY display_name').map((u) => ({ ...auth.publicUser(u), disabled: !!u.disabled, lastLogin: u.last_login, createdAt: u.created_at, status: rt.statusOf(u.id) })));
});
router.post('/admin/users', auth.requireAdmin, (req, res) => {
  const { username, displayName, email, password, role, department, title } = req.body;
  if (!/^[a-zA-Z0-9._-]{2,64}$/.test(username || '') || !displayName || String(password || '').length < (config.security.minPasswordLength || 8)) return res.status(400).json({ error: 'validation' });
  if (one('SELECT 1 FROM users WHERE username=?', username)) return res.status(409).json({ error: 'exists' });
  const u = auth.createLocalUser({ username, displayName, email, password, role: role === 'admin' ? 'admin' : 'user', department, title });
  audit(req.user.id, 'admin_user_create', { username }, req.ip);
  res.status(201).json(auth.publicUser(u));
});
router.patch('/admin/users/:id', auth.requireAdmin, (req, res) => {
  const u = one('SELECT * FROM users WHERE id=?', Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'not_found' });
  const b = req.body;
  if (u.id === req.user.id && (b.disabled || b.role === 'user')) return res.status(400).json({ error: 'self' });
  if (b.role && ['user', 'admin'].includes(b.role)) run('UPDATE users SET role=? WHERE id=?', b.role, u.id);
  if (b.disabled != null) run('UPDATE users SET disabled=? WHERE id=?', b.disabled ? 1 : 0, u.id);
  if (u.source === 'local') {
    if (b.displayName) run('UPDATE users SET display_name=? WHERE id=?', String(b.displayName).slice(0, 120), u.id);
    if (b.email !== undefined) run('UPDATE users SET email=? WHERE id=?', b.email || null, u.id);
    if (b.department !== undefined) run('UPDATE users SET department=? WHERE id=?', b.department || null, u.id);
    if (b.title !== undefined) run('UPDATE users SET title=? WHERE id=?', b.title || null, u.id);
    if (b.password) { if (String(b.password).length < (config.security.minPasswordLength || 8)) return res.status(400).json({ error: 'weak_password' }); auth.setPassword(u.id, b.password); }
  }
  audit(req.user.id, 'admin_user_update', { id: u.id, fields: Object.keys(b).filter((k) => k !== 'password') }, req.ip);
  res.json(auth.publicUser(one('SELECT * FROM users WHERE id=?', u.id)));
});
router.post('/admin/ldap-sync', auth.requireAdmin, async (req, res) => {
  try { res.json(await auth.syncDirectory()); } catch (e) { res.status(502).json({ error: 'ldap', message: e.message }); }
});
router.post('/admin/test-email', auth.requireAdmin, async (req, res) => {
  try { await sendTestMail(req.body.to || req.user.email); res.json({ ok: true }); } catch (e) { res.status(502).json({ error: 'smtp', message: e.message }); }
});
router.get('/admin/stats', auth.requireAdmin, async (_req, res) => {
  const rooms = await lk.listRooms();
  res.json({
    users: one('SELECT COUNT(*) AS n FROM users WHERE disabled=0').n,
    online: rt.onlineCount(),
    meetingsToday: one("SELECT COUNT(*) AS n FROM meetings WHERE date(start_at)=date('now') AND status='scheduled'").n,
    callsToday: one("SELECT COUNT(*) AS n FROM call_logs WHERE date(started_at)=date('now')").n,
    messagesToday: one("SELECT COUNT(*) AS n FROM messages WHERE date(created_at)=date('now')").n,
    activeRooms: Array.isArray(rooms) ? rooms.map((r) => ({ name: r.name, participants: r.numParticipants, createdAt: Number(r.creationTime) * 1000 })) : [],
    mediaServer: Array.isArray(rooms) ? 'ok' : `error: ${rooms.error}`,
    smtp: config.smtp.enabled ? 'enabled' : 'disabled', ldap: config.auth.ldap.enabled ? 'enabled' : 'disabled',
  });
});

module.exports = router;
