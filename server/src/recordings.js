'use strict';
// Meeting recordings. The host's browser composes the meeting (video grid + mixed audio) with MediaRecorder
// and streams the file here in small ordered chunks, so a recording survives even if the browser closes.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const config = require('./config');
const { one, all, run, audit, isMeetingHost } = require('./db');
const { requireAuth } = require('./auth');

const router = express.Router();
const dir = () => path.join(config.paths.data, 'recordings');
const fileOf = (r) => path.join(dir(), `${r.id}.${r.ext}`);
const enabled = () => !(config.features && config.features.recording === false);
const now = () => new Date().toISOString();

// Mark a recording ready and tell the organizer, co-organizers and the recorder that it can be downloaded.
function finalize(r, durationSec, endedAt) {
  run("UPDATE recordings SET status='ready', duration_sec=?, ended_at=?, updated_at=? WHERE id=? AND status='recording'", durationSec, endedAt, now(), r.id);
  const m = r.meeting_id ? one('SELECT * FROM meetings WHERE id=?', r.meeting_id) : null;
  const ids = new Set([r.owner_id]);
  if (m) {
    ids.add(m.organizer_id);
    for (const p of all('SELECT user_id FROM meeting_participants WHERE meeting_id=? AND cohost=1', m.id)) ids.add(p.user_id);
  }
  try {
    const rt = require('./realtime');
    for (const id of ids) rt.notifyUser(id, 'recording:ready', { id: r.id, title: r.title, code: r.meeting_code, ownerId: r.owner_id });
  } catch { /* realtime not attached (tests) */ }
}

function canManage(r, user) { return user.role === 'admin' || r.owner_id === user.id; }
function canView(r, user) {
  if (canManage(r, user)) return true;
  // the meeting organizer can always see recordings of their meeting
  return !!(r.meeting_id && isMeetingHost(one('SELECT * FROM meetings WHERE id=?', r.meeting_id), user));
}
function serialize(r) {
  const owner = one('SELECT display_name FROM users WHERE id=?', r.owner_id);
  return { id: r.id, code: r.meeting_code, title: r.title, owner: owner ? owner.display_name : '', ownerId: r.owner_id, ext: r.ext, size: r.size,
    durationSec: r.duration_sec, status: r.status, createdAt: r.created_at, endedAt: r.ended_at };
}

router.post('/', requireAuth, (req, res) => {
  if (!enabled()) return res.status(403).json({ error: 'disabled' });
  const m = one('SELECT * FROM meetings WHERE code=?', String(req.body.code || ''));
  if (!m) return res.status(404).json({ error: 'not_found' });
  if (!isMeetingHost(m, req.user)) return res.status(403).json({ error: 'forbidden' });
  const ext = req.body.ext === 'mp4' ? 'mp4' : 'webm';
  const id = crypto.randomUUID();
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(path.join(dir(), `${id}.${ext}`), Buffer.alloc(0));
  run('INSERT INTO recordings (id, meeting_id, meeting_code, title, owner_id, ext) VALUES (?,?,?,?,?,?)', id, m.id, m.code, m.title, req.user.id, ext);
  audit(req.user.id, 'recording_start', { code: m.code, id }, req.ip);
  res.status(201).json({ id });
});

router.post('/:id/chunk', requireAuth, express.raw({ type: () => true, limit: '64mb' }), (req, res) => {
  const r = one('SELECT * FROM recordings WHERE id=?', req.params.id);
  if (!r || r.owner_id !== req.user.id) return res.status(404).json({ error: 'not_found' });
  if (r.status !== 'recording') return res.status(409).json({ error: 'finished' });
  const seq = Number(req.query.seq);
  if (!Number.isInteger(seq)) return res.status(400).json({ error: 'validation' });
  if (seq < r.next_seq) return res.json({ ok: true, duplicate: true }); // retried chunk that already arrived
  if (seq > r.next_seq) return res.status(409).json({ error: 'gap', expected: r.next_seq });
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  fs.appendFileSync(fileOf(r), body);
  run('UPDATE recordings SET next_seq=?, size=size+?, updated_at=? WHERE id=?', seq + 1, body.length, now(), r.id);
  res.json({ ok: true });
});

router.post('/:id/finish', requireAuth, (req, res) => {
  const r = one('SELECT * FROM recordings WHERE id=?', req.params.id);
  if (!r || r.owner_id !== req.user.id) return res.status(404).json({ error: 'not_found' });
  const dur = Math.max(0, Math.min(86400, Math.round(Number(req.body.durationSec) || 0)));
  finalize(r, dur, now());
  audit(req.user.id, 'recording_stop', { id: r.id, durationSec: dur }, req.ip);
  res.json(serialize(one('SELECT * FROM recordings WHERE id=?', r.id)));
});

router.get('/', requireAuth, (req, res) => {
  const rows = req.query.all === '1' && req.user.role === 'admin'
    ? all('SELECT * FROM recordings ORDER BY created_at DESC LIMIT 2000')
    : all(`SELECT r.* FROM recordings r LEFT JOIN meetings m ON m.id=r.meeting_id
        WHERE r.owner_id=? OR m.organizer_id=? OR EXISTS (SELECT 1 FROM meeting_participants mp WHERE mp.meeting_id=m.id AND mp.user_id=? AND mp.cohost=1)
        ORDER BY r.created_at DESC LIMIT 1000`, req.user.id, req.user.id, req.user.id);
  res.json(rows.filter((r) => r.size > 0 || r.status === 'recording').map(serialize));
});

router.get('/:id/download', requireAuth, (req, res) => {
  const r = one('SELECT * FROM recordings WHERE id=?', req.params.id);
  if (!r || !canView(r, req.user) || !fs.existsSync(fileOf(r))) return res.status(404).json({ error: 'not_found' });
  const day = r.created_at.slice(0, 10);
  const safe = `${r.title}`.replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 80) || 'recording';
  res.setHeader('Content-Type', r.ext === 'mp4' ? 'video/mp4' : 'video/webm');
  if (req.query.inline !== '1') res.setHeader('Content-Disposition', `attachment; filename="recording-${day}.${r.ext}"; filename*=UTF-8''${encodeURIComponent(`${safe} ${day}.${r.ext}`)}`);
  res.sendFile(fileOf(r), { acceptRanges: true });
});

router.delete('/:id', requireAuth, (req, res) => {
  const r = one('SELECT * FROM recordings WHERE id=?', req.params.id);
  if (!r || !canManage(r, req.user)) return res.status(404).json({ error: 'not_found' });
  fs.rm(fileOf(r), { force: true }, () => {});
  run('DELETE FROM recordings WHERE id=?', r.id);
  audit(req.user.id, 'recording_delete', { id: r.id, title: r.title }, req.ip);
  res.json({ ok: true });
});

// housekeeping: close recordings whose browser vanished, and apply the retention period
function sweep() {
  // the recording browser sends a chunk every 4 s; 90 s of silence means it closed, crashed or lost the network.
  // Everything uploaded so far is kept (fragmented MP4/WebM stay playable) and offered for download.
  const stale = new Date(Date.now() - 90e3).toISOString();
  for (const r of all("SELECT * FROM recordings WHERE status='recording' AND updated_at < ?", stale)) {
    if (!r.size) { fs.rm(fileOf(r), { force: true }, () => {}); run('DELETE FROM recordings WHERE id=?', r.id); continue; }
    finalize(r, Math.round((new Date(r.updated_at) - new Date(r.created_at)) / 1000), r.updated_at);
  }
  const days = Number(config.meetings && config.meetings.recordingRetentionDays) || 0;
  if (days > 0) {
    const cut = new Date(Date.now() - days * 864e5).toISOString();
    for (const r of all("SELECT * FROM recordings WHERE status='ready' AND created_at < ?", cut)) {
      fs.rm(fileOf(r), { force: true }, () => {}); run('DELETE FROM recordings WHERE id=?', r.id);
    }
  }
}
setInterval(sweep, 30e3).unref();
setTimeout(sweep, 10e3).unref();

function usage() {
  const r = one("SELECT COUNT(*) n, COALESCE(SUM(size),0) bytes FROM recordings");
  return { count: r.n, bytes: r.bytes };
}

module.exports = { router, usage };
