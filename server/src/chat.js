'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const config = require('./config');
const { one, all, run, tx } = require('./db');
const { requireAuth } = require('./auth');

const router = express.Router();
const upload = multer({
  storage: multer.diskStorage({
    destination: config.paths.uploads,
    filename: (_req, _f, cb) => cb(null, crypto.randomUUID()),
  }),
  limits: { fileSize: 2048 * 1024 * 1024 },
});
const blocked = (name) => {
  const ext = (name.split('.').pop() || '').toLowerCase();
  return String(config.security.blockedExtensions || '').toLowerCase().split(/[\s,;.]+/).filter(Boolean).includes(ext);
};

const isMember = (convId, userId) => !!one('SELECT 1 FROM conversation_members WHERE conversation_id=? AND user_id=?', convId, userId);

function convSummary(c, userId) {
  const members = all(`SELECT u.id, u.display_name AS displayName, u.department FROM conversation_members cm JOIN users u ON u.id = cm.user_id
    WHERE cm.conversation_id=? ORDER BY u.display_name`, c.id);
  const last = one(`SELECT m.id, m.body, m.kind, m.created_at AS createdAt, m.sender_id AS senderId, f.original_name AS fileName
    FROM messages m LEFT JOIN files f ON f.id = m.file_id WHERE m.conversation_id=? ORDER BY m.id DESC LIMIT 1`, c.id);
  const me = one('SELECT last_read_id FROM conversation_members WHERE conversation_id=? AND user_id=?', c.id, userId);
  const unread = one('SELECT COUNT(*) AS n FROM messages WHERE conversation_id=? AND id > ? AND sender_id != ?', c.id, me ? me.last_read_id : 0, userId).n;
  const other = c.type === 'direct' ? members.find((m) => m.id !== userId) : null;
  return { id: c.id, type: c.type, title: c.type === 'direct' ? (other ? other.displayName : '') : c.title,
    peerId: other ? other.id : null, members, lastMessage: last, unread, lastMessageAt: c.last_message_at || c.created_at };
}

function messageOut(m) {
  const f = m.file_id ? one('SELECT id, original_name, mime, size FROM files WHERE id=?', m.file_id) : null;
  const s = one('SELECT display_name FROM users WHERE id=?', m.sender_id);
  return { id: m.id, conversationId: m.conversation_id, senderId: m.sender_id, senderName: s ? s.display_name : '', body: m.body, kind: m.kind,
    createdAt: m.created_at, file: f ? { id: f.id, name: f.original_name, mime: f.mime, size: f.size, url: `/api/files/${f.id}` } : null };
}

function getOrCreateDirect(a, b) {
  const key = [a, b].sort((x, y) => x - y).join(':');
  const existing = one('SELECT * FROM conversations WHERE direct_key=?', key);
  if (existing) return { conv: existing, created: false };
  return tx(() => {
    const r = run("INSERT INTO conversations (type, direct_key, created_by) VALUES ('direct', ?, ?)", key, a);
    run('INSERT INTO conversation_members (conversation_id, user_id) VALUES (?,?),(?,?)', r.lastInsertRowid, a, r.lastInsertRowid, b);
    return { conv: one('SELECT * FROM conversations WHERE id=?', r.lastInsertRowid), created: true };
  });
}

function postMessage(convId, senderId, { body = '', fileId = null, kind = 'text' }) {
  const r = run('INSERT INTO messages (conversation_id, sender_id, body, file_id, kind) VALUES (?,?,?,?,?)', convId, senderId, String(body).slice(0, 8000), fileId, kind);
  run('UPDATE conversations SET last_message_at=(SELECT created_at FROM messages WHERE id=?) WHERE id=?', r.lastInsertRowid, convId);
  run('UPDATE conversation_members SET last_read_id=? WHERE conversation_id=? AND user_id=?', r.lastInsertRowid, convId, senderId);
  return messageOut(one('SELECT * FROM messages WHERE id=?', r.lastInsertRowid));
}

let io = null;
router.attachIo = (server) => { io = server; };
const emitConv = (convId, ev, data) => io && io.to(`conv:${convId}`).emit(ev, data);
function joinMembersToRoom(convId) {
  if (!io) return;
  for (const m of all('SELECT user_id FROM conversation_members WHERE conversation_id=?', convId)) io.in(`user:${m.user_id}`).socketsJoin(`conv:${convId}`);
}

router.get('/conversations', requireAuth, (req, res) => {
  const rows = all(`SELECT c.* FROM conversations c JOIN conversation_members cm ON cm.conversation_id=c.id WHERE cm.user_id=?
    ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 300`, req.user.id);
  res.json(rows.map((c) => convSummary(c, req.user.id)));
});

router.post('/conversations', requireAuth, (req, res) => {
  const ids = [...new Set((req.body.userIds || []).map(Number).filter((id) => Number.isInteger(id) && id !== req.user.id))]
    .filter((id) => one('SELECT 1 FROM users WHERE id=? AND disabled=0', id));
  if (!ids.length) return res.status(400).json({ error: 'validation', fields: ['userIds'] });
  if (ids.length === 1 && !req.body.title) {
    const { conv, created } = getOrCreateDirect(req.user.id, ids[0]);
    if (created) joinMembersToRoom(conv.id);
    return res.json(convSummary(conv, req.user.id));
  }
  const title = String(req.body.title || '').trim().slice(0, 120) || 'Group';
  const conv = tx(() => {
    const r = run("INSERT INTO conversations (type, title, created_by) VALUES ('group', ?, ?)", title, req.user.id);
    for (const id of [req.user.id, ...ids]) run('INSERT INTO conversation_members (conversation_id, user_id) VALUES (?,?)', r.lastInsertRowid, id);
    return one('SELECT * FROM conversations WHERE id=?', r.lastInsertRowid);
  });
  joinMembersToRoom(conv.id);
  const msg = postMessage(conv.id, req.user.id, { body: `created the group “${title}”`, kind: 'call' });
  emitConv(conv.id, 'chat:conversation', { id: conv.id });
  emitConv(conv.id, 'chat:message', msg);
  res.status(201).json(convSummary(conv, req.user.id));
});

router.post('/conversations/:id/members', requireAuth, (req, res) => {
  const c = one("SELECT * FROM conversations WHERE id=? AND type='group'", Number(req.params.id));
  if (!c || !isMember(c.id, req.user.id)) return res.status(404).json({ error: 'not_found' });
  for (const id of (req.body.userIds || []).map(Number)) {
    if (one('SELECT 1 FROM users WHERE id=? AND disabled=0', id)) run('INSERT OR IGNORE INTO conversation_members (conversation_id, user_id) VALUES (?,?)', c.id, id);
  }
  joinMembersToRoom(c.id);
  emitConv(c.id, 'chat:conversation', { id: c.id });
  res.json(convSummary(c, req.user.id));
});

router.delete('/conversations/:id/members/me', requireAuth, (req, res) => {
  const c = one("SELECT * FROM conversations WHERE id=? AND type='group'", Number(req.params.id));
  if (!c || !isMember(c.id, req.user.id)) return res.status(404).json({ error: 'not_found' });
  run('DELETE FROM conversation_members WHERE conversation_id=? AND user_id=?', c.id, req.user.id);
  if (io) io.in(`user:${req.user.id}`).socketsLeave(`conv:${c.id}`);
  emitConv(c.id, 'chat:message', postMessage(c.id, req.user.id, { body: 'left the group', kind: 'call' }));
  res.json({ ok: true });
});

router.get('/conversations/:id/messages', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!isMember(id, req.user.id)) return res.status(404).json({ error: 'not_found' });
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const rows = all('SELECT * FROM messages WHERE conversation_id=? AND id < ? ORDER BY id DESC LIMIT 50', id, before);
  res.json(rows.reverse().map(messageOut));
});

router.post('/conversations/:id/read', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!isMember(id, req.user.id)) return res.status(404).json({ error: 'not_found' });
  const last = one('SELECT MAX(id) AS id FROM messages WHERE conversation_id=?', id);
  run('UPDATE conversation_members SET last_read_id=? WHERE conversation_id=? AND user_id=?', last.id || 0, id, req.user.id);
  res.json({ ok: true });
});

router.post('/conversations/:id/messages', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!isMember(id, req.user.id)) return res.status(404).json({ error: 'not_found' });
  const body = String(req.body.body || '').trim();
  const fileId = req.body.fileId ? Number(req.body.fileId) : null;
  if (fileId && !one('SELECT 1 FROM files WHERE id=? AND uploader_id=?', fileId, req.user.id)) return res.status(400).json({ error: 'bad_file' });
  if (!body && !fileId) return res.status(400).json({ error: 'empty' });
  const msg = postMessage(id, req.user.id, { body, fileId, kind: fileId ? 'file' : 'text' });
  emitConv(id, 'chat:message', msg);
  res.status(201).json(msg);
});

router.post('/files', requireAuth, (req, res, next) => (config.features.fileSharing ? next() : res.status(403).json({ error: 'disabled' })), upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no_file' });
  if (req.file.size > config.uploads.maxFileMB * 1024 * 1024) { fs.unlink(req.file.path, () => {}); return res.status(413).json({ error: 'file_too_large' }); }
  const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8').slice(0, 200);
  if (blocked(name)) { fs.unlink(req.file.path, () => {}); return res.status(400).json({ error: 'blocked_type' }); }
  const r = run('INSERT INTO files (original_name, stored_name, mime, size, uploader_id) VALUES (?,?,?,?,?)',
    name, req.file.filename, req.file.mimetype || 'application/octet-stream', req.file.size, req.user.id);
  res.status(201).json({ id: Number(r.lastInsertRowid), name, size: req.file.size });
});

router.get('/files/:id', requireAuth, (req, res) => {
  const f = one('SELECT * FROM files WHERE id=?', Number(req.params.id));
  if (!f) return res.status(404).end();
  const allowed = f.uploader_id === req.user.id || one(`SELECT 1 FROM messages m JOIN conversation_members cm ON cm.conversation_id=m.conversation_id
    WHERE m.file_id=? AND cm.user_id=?`, f.id, req.user.id);
  if (!allowed) return res.status(404).end();
  const inline = /^image\/(png|jpeg|gif|webp)$/.test(f.mime);
  res.setHeader('Content-Type', inline ? f.mime : 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.original_name)}`);
  fs.createReadStream(path.join(config.paths.uploads, f.stored_name)).on('error', () => res.status(404).end()).pipe(res);
});

module.exports = { router, getOrCreateDirect, postMessage, isMember, joinMembersToRoom };
