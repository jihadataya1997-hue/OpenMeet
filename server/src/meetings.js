'use strict';
const crypto = require('crypto');
const express = require('express');
const config = require('./config');
const { one, all, run, tx, audit, isMeetingHost } = require('./db');
const { requireAuth, userFromToken, tokenFromReq } = require('./auth');
const { sendMeetingMail } = require('./mailer');
const lk = require('./livekit');

const router = express.Router();
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function newCode() {
  // 3 groups of 3 digits, easy to read on phone: 482-193-557
  for (;;) {
    const n = crypto.randomInt(100000000, 999999999).toString();
    const code = `${n.slice(0, 3)}-${n.slice(3, 6)}-${n.slice(6)}`;
    if (!one('SELECT 1 FROM meetings WHERE code=?', code)) return code;
  }
}

function participantsOf(meetingId) {
  return all(`SELECT mp.user_id, mp.cohost, COALESCE(u.email, mp.email) AS email, COALESCE(u.display_name, mp.name, mp.email) AS name
    FROM meeting_participants mp LEFT JOIN users u ON u.id = mp.user_id WHERE mp.meeting_id=?`, meetingId);
}

function serialize(m, viewer) {
  const org = one('SELECT id, display_name, email FROM users WHERE id=?', m.organizer_id);
  return {
    id: m.id, code: m.code, title: m.title, description: m.description, startAt: m.start_at, endAt: m.end_at,
    isInstant: !!m.is_instant, allowGuests: !!m.allow_guests, status: m.status,
    organizer: { id: org.id, displayName: org.display_name, email: org.email },
    participants: participantsOf(m.id).map((p) => ({ userId: p.user_id, email: p.email, name: p.name, cohost: !!p.cohost })),
    isHost: viewer ? isMeetingHost(m, viewer) : false,
    joinUrl: `${config.publicUrl}/join/${m.code}`,
    canEdit: viewer ? viewer.id === m.organizer_id || viewer.role === 'admin' : false,
  };
}

function canSee(m, user) {
  return user.role === 'admin' || m.organizer_id === user.id || !!one('SELECT 1 FROM meeting_participants WHERE meeting_id=? AND user_id=?', m.id, user.id);
}

function validate(body, { partial = false } = {}) {
  const errors = [];
  const title = body.title != null ? String(body.title).trim().slice(0, 200) : undefined;
  if (!partial || body.title != null) if (!title) errors.push('title');
  const start = body.startAt ? new Date(body.startAt) : null;
  const end = body.endAt ? new Date(body.endAt) : null;
  if (!partial || body.startAt != null) if (!start || isNaN(start)) errors.push('startAt');
  if (!partial || body.endAt != null) if (!end || isNaN(end)) errors.push('endAt');
  if (start && end && !(end > start)) errors.push('endAt');
  if (start && end && end - start > 24 * 3600e3) errors.push('duration');
  const userIds = Array.isArray(body.participantIds) ? [...new Set(body.participantIds.map(Number).filter(Number.isInteger))] : undefined;
  const emails = Array.isArray(body.externalEmails) ? [...new Set(body.externalEmails.map((e) => String(e).trim().toLowerCase()).filter(Boolean))] : undefined;
  if (emails && emails.some((e) => !EMAIL_RE.test(e))) errors.push('externalEmails');
  if (userIds && userIds.length > 500) errors.push('participantIds');
  const cohostIds = Array.isArray(body.cohostIds) ? [...new Set(body.cohostIds.map(Number).filter(Number.isInteger))].slice(0, 20) : undefined;
  return { errors, title, start, end, userIds, emails, cohostIds, description: body.description != null ? String(body.description).slice(0, 5000) : undefined };
}

function setParticipants(meetingId, organizerId, userIds = [], emails = [], cohostIds) {
  if (cohostIds === undefined) cohostIds = all('SELECT user_id FROM meeting_participants WHERE meeting_id=? AND cohost=1', meetingId).map((r) => r.user_id);
  const co = new Set(cohostIds);
  run('DELETE FROM meeting_participants WHERE meeting_id=?', meetingId);
  // a co-organizer is always an invited participant
  const valid = [...new Set([...userIds, ...co])].filter((id) => id !== organizerId && one('SELECT 1 FROM users WHERE id=? AND disabled=0', id));
  for (const id of valid) run('INSERT INTO meeting_participants (meeting_id, user_id, cohost) VALUES (?,?,?)', meetingId, id, co.has(id) ? 1 : 0);
  for (const e of emails) {
    const u = one('SELECT id FROM users WHERE email=? COLLATE NOCASE AND disabled=0', e);
    if (u) { if (u.id !== organizerId) run('INSERT OR IGNORE INTO meeting_participants (meeting_id, user_id) VALUES (?,?)', meetingId, u.id); }
    else run('INSERT OR IGNORE INTO meeting_participants (meeting_id, email, name) VALUES (?,?,?)', meetingId, e, e);
  }
}

async function mail(kind, m, recipients) {
  const organizer = one('SELECT * FROM users WHERE id=?', m.organizer_id);
  const attendees = participantsOf(m.id);
  try { await sendMeetingMail({ kind, meeting: m, organizer, attendees, recipients: recipients || [...attendees, { email: organizer.email, name: organizer.display_name }] }); }
  catch (e) { console.error(`[mail] ${kind} ${m.code} failed:`, e.message); }
}

let notify = () => {};
router.setNotifier = (fn) => { notify = fn; };

// ---- list my meetings
router.get('/', requireAuth, (req, res) => {
  const scope = req.query.scope === 'past' ? 'past' : 'upcoming';
  const now = new Date().toISOString();
  const rows = all(`SELECT DISTINCT m.* FROM meetings m LEFT JOIN meeting_participants mp ON mp.meeting_id = m.id
    WHERE (m.organizer_id = ? OR mp.user_id = ?) AND ${scope === 'upcoming' ? "m.end_at >= ? AND m.status='scheduled'" : 'm.end_at < ?'}
    ORDER BY m.start_at ${scope === 'upcoming' ? 'ASC' : 'DESC'} LIMIT 200`, req.user.id, req.user.id, now);
  res.json(rows.map((m) => serialize(m, req.user)));
});

// ---- create
router.post('/', requireAuth, async (req, res) => {
  const instant = !!req.body.instant;
  if (instant) {
    req.body.startAt = new Date().toISOString();
    req.body.endAt = new Date(Date.now() + 60 * 60e3).toISOString();
    req.body.title = req.body.title || `${req.user.display_name} – Meet now`;
  }
  const v = validate(req.body);
  if (v.errors.length) return res.status(400).json({ error: 'validation', fields: v.errors });
  const m = tx(() => {
    const r = run(`INSERT INTO meetings (code, title, description, organizer_id, start_at, end_at, is_instant, allow_guests)
      VALUES (?,?,?,?,?,?,?,?)`, newCode(), v.title, v.description || '', req.user.id, v.start.toISOString(), v.end.toISOString(),
      instant ? 1 : 0, (req.body.allowGuests ?? config.meetings.allowGuestsByDefault) ? 1 : 0);
    setParticipants(r.lastInsertRowid, req.user.id, v.userIds, v.emails, v.cohostIds || []);
    return one('SELECT * FROM meetings WHERE id=?', r.lastInsertRowid);
  });
  audit(req.user.id, 'meeting_create', { code: m.code }, req.ip);
  const out = serialize(m, req.user);
  for (const p of out.participants) if (p.userId) notify(p.userId, 'meeting:invited', out);
  if (!instant || req.body.sendInvites) mail('invite', m);
  res.status(201).json(out);
});

// ---- get by code (participants, or any signed-in employee holding the link)
router.get('/:code', (req, res) => {
  const m = one('SELECT * FROM meetings WHERE code=?', req.params.code);
  if (!m) return res.status(404).json({ error: 'not_found' });
  const user = userFromToken(tokenFromReq(req));
  if (!user) {
    // guests only get the public info needed for the join page
    return res.json({ code: m.code, title: m.title, startAt: m.start_at, endAt: m.end_at, status: m.status, allowGuests: !!m.allow_guests });
  }
  res.json(serialize(m, user));
});

// ---- update
router.patch('/:code', requireAuth, async (req, res) => {
  const m = one('SELECT * FROM meetings WHERE code=?', req.params.code);
  if (!m) return res.status(404).json({ error: 'not_found' });
  if (m.organizer_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  if (m.status === 'cancelled') return res.status(409).json({ error: 'cancelled' });
  const merged = { title: req.body.title ?? m.title, startAt: req.body.startAt ?? m.start_at, endAt: req.body.endAt ?? m.end_at,
    participantIds: req.body.participantIds, externalEmails: req.body.externalEmails, cohostIds: req.body.cohostIds, description: req.body.description };
  const v = validate(merged);
  if (v.errors.length) return res.status(400).json({ error: 'validation', fields: v.errors });
  const before = participantsOf(m.id);
  const updated = tx(() => {
    run(`UPDATE meetings SET title=?, description=?, start_at=?, end_at=?, allow_guests=?, sequence=sequence+1, reminder_sent=0 WHERE id=?`,
      v.title, v.description ?? m.description, v.start.toISOString(), v.end.toISOString(),
      req.body.allowGuests != null ? (req.body.allowGuests ? 1 : 0) : m.allow_guests, m.id);
    if (v.userIds || v.emails) setParticipants(m.id, m.organizer_id, v.userIds || [], v.emails || [], v.cohostIds);
    else if (v.cohostIds) {
      run('UPDATE meeting_participants SET cohost=0 WHERE meeting_id=?', m.id);
      for (const id of v.cohostIds) if (id !== m.organizer_id && one('SELECT 1 FROM users WHERE id=? AND disabled=0', id)) {
        run('INSERT OR IGNORE INTO meeting_participants (meeting_id, user_id) VALUES (?,?)', m.id, id);
        run('UPDATE meeting_participants SET cohost=1 WHERE meeting_id=? AND user_id=?', m.id, id);
      }
    }
    return one('SELECT * FROM meetings WHERE id=?', m.id);
  });
  const after = participantsOf(m.id);
  const key = (p) => p.user_id ? `u${p.user_id}` : `e${p.email}`;
  const removed = before.filter((b) => !after.some((a) => key(a) === key(b)));
  audit(req.user.id, 'meeting_update', { code: m.code }, req.ip);
  mail('update', updated);
  if (removed.length) mail('cancel', { ...updated, sequence: updated.sequence }, removed);
  const out = serialize(updated, req.user);
  for (const p of after) if (p.user_id) notify(p.user_id, 'meeting:updated', out);
  res.json(out);
});

// ---- cancel
router.delete('/:code', requireAuth, async (req, res) => {
  const m = one('SELECT * FROM meetings WHERE code=?', req.params.code);
  if (!m) return res.status(404).json({ error: 'not_found' });
  if (m.organizer_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  run("UPDATE meetings SET status='cancelled', sequence=sequence+1 WHERE id=?", m.id);
  const c = one('SELECT * FROM meetings WHERE id=?', m.id);
  audit(req.user.id, 'meeting_cancel', { code: m.code }, req.ip);
  if (!m.is_instant) mail('cancel', c);
  for (const p of participantsOf(m.id)) if (p.user_id) notify(p.user_id, 'meeting:cancelled', { code: m.code, title: m.title });
  lk.endRoom(`meet-${m.code}`);
  res.json({ ok: true });
});

// ---- join token (employees)
router.post('/:code/token', requireAuth, async (req, res) => {
  const m = one('SELECT * FROM meetings WHERE code=?', req.params.code);
  if (!m) return res.status(404).json({ error: 'not_found' });
  if (m.status === 'cancelled') return res.status(410).json({ error: 'cancelled' });
  const isHost = isMeetingHost(m, req.user);
  // Any authenticated employee with the meeting ID may join (like a corporate bridge); add them as participant for history.
  if (!canSee(m, req.user)) run('INSERT OR IGNORE INTO meeting_participants (meeting_id, user_id) VALUES (?,?)', m.id, req.user.id);
  const token = await lk.joinToken({ room: `meet-${m.code}`, identity: `u${req.user.id}`, name: req.user.display_name, admin: isHost,
    metadata: { userId: req.user.id, host: isHost, department: req.user.department } });
  res.json({ token, url: wsUrl(req), room: `meet-${m.code}`, title: m.title, isHost });
});

// ---- guest join token
router.post('/:code/guest-token', async (req, res) => {
  const m = one('SELECT * FROM meetings WHERE code=?', req.params.code);
  if (!m || m.status === 'cancelled') return res.status(404).json({ error: 'not_found' });
  if (!m.allow_guests) return res.status(403).json({ error: 'guests_not_allowed' });
  const name = String(req.body.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'validation', fields: ['name'] });
  const now = Date.now();
  if (now < new Date(m.start_at) - 30 * 60e3 || now > new Date(m.end_at).getTime() + 60 * 60e3) return res.status(403).json({ error: 'outside_window' });
  const identity = `g${crypto.randomBytes(5).toString('hex')}`;
  const token = await lk.joinToken({ room: `meet-${m.code}`, identity, name: `${name} (Guest)`, metadata: { guest: true } });
  audit(null, 'guest_join', { code: m.code, name }, req.ip);
  res.json({ token, url: wsUrl(req), room: `meet-${m.code}`, title: m.title, isHost: false });
});

// ---- host moderation
router.post('/:code/moderate', requireAuth, async (req, res) => {
  const m = one('SELECT * FROM meetings WHERE code=?', req.params.code);
  if (!m) return res.status(404).json({ error: 'not_found' });
  if (m.organizer_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  const { action, identity } = req.body;
  try {
    if (action === 'kick') await lk.removeParticipant(`meet-${m.code}`, identity);
    else if (action === 'mute') await lk.muteParticipant(`meet-${m.code}`, identity);
    else if (action === 'end') await lk.endRoom(`meet-${m.code}`);
    else return res.status(400).json({ error: 'bad_action' });
    audit(req.user.id, 'meeting_moderate', { code: m.code, action, identity }, req.ip);
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: 'media_server', message: e.message }); }
});

function wsUrl(req) {
  // Signaling is proxied by this server under /rtc, so clients only need the one HTTPS origin.
  const proto = req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'wss' : 'ws';
  return `${proto}://${req.headers.host}`;
}

// ---- reminders
function startReminderLoop() {
  setInterval(() => {
    const now = Date.now();
    const horizon = new Date(now + config.meetings.reminderMinutes * 60e3).toISOString();
    const due = all("SELECT * FROM meetings WHERE status='scheduled' AND is_instant=0 AND reminder_sent=0 AND start_at <= ? AND start_at > ?",
      horizon, new Date(now).toISOString());
    for (const m of due) {
      run('UPDATE meetings SET reminder_sent=1 WHERE id=?', m.id);
      mail('reminder', m);
      const out = serialize(m, null);
      notify(m.organizer_id, 'meeting:reminder', out);
      for (const p of participantsOf(m.id)) if (p.user_id) notify(p.user_id, 'meeting:reminder', out);
    }
  }, 30e3).unref();
}

module.exports = { router, startReminderLoop, wsUrl };
