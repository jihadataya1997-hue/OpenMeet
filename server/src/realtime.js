'use strict';
const crypto = require('crypto');
const { Server } = require('socket.io');
const { one, run } = require('./db');
const { userFromToken } = require('./auth');
const lk = require('./livekit');
const chat = require('./chat');

const RING_MS = 45000;
const presence = new Map(); // userId -> { sockets:Set, status }
const calls = new Map();    // callId -> { room, callerId, video, convId, invitees: Map<userId, logId>, timers: Map }
let io;

const statusOf = (userId) => { const p = presence.get(userId); return p && p.sockets.size ? p.status : 'offline'; };
function setStatus(userId, status) {
  const p = presence.get(userId); if (!p) return;
  p.status = status;
  io.emit('presence', { userId, status: statusOf(userId) });
}

function wsUrlFromSocket(s) {
  const h = s.handshake;
  const secure = h.secure || h.headers['x-forwarded-proto'] === 'https';
  return `${secure ? 'wss' : 'ws'}://${h.headers.host}`;
}

function userCard(u) { return { id: u.id, displayName: u.display_name, department: u.department, title: u.title }; }

function finishInvite(call, userId, status) {
  const logId = call.invitees.get(userId);
  if (!logId) return;
  const t = call.timers.get(userId); if (t) clearTimeout(t);
  call.timers.delete(userId);
  run(`UPDATE call_logs SET status=?, ${status === 'answered' ? 'answered_at' : 'ended_at'}=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='ringing'`, status, logId);
}

function callNote(call, text) {
  if (!call.convId) return;
  const msg = chat.postMessage(call.convId, call.callerId, { body: text, kind: 'call' });
  io.to(`conv:${call.convId}`).emit('chat:message', msg);
}

function attach(httpServer) {
  io = new Server(httpServer, { path: '/socket.io', destroyUpgrade: false, maxHttpBufferSize: 1e6, pingInterval: 20000 });
  chat.router.attachIo(io);

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || (socket.handshake.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith('om_token='))?.slice(10);
    const user = userFromToken(token && decodeURIComponent(token));
    if (!user) return next(new Error('unauthorized'));
    socket.data.user = user;
    next();
  });

  io.on('connection', (socket) => {
    const me = socket.data.user;
    socket.join(`user:${me.id}`);
    for (const r of require('./db').all('SELECT conversation_id FROM conversation_members WHERE user_id=?', me.id)) socket.join(`conv:${r.conversation_id}`);
    const p = presence.get(me.id) || { sockets: new Set(), status: 'online' };
    const wasOffline = p.sockets.size === 0;
    p.sockets.add(socket.id); presence.set(me.id, p);
    if (wasOffline) { p.status = 'online'; io.emit('presence', { userId: me.id, status: 'online' }); }

    socket.on('disconnect', () => {
      p.sockets.delete(socket.id);
      if (!p.sockets.size) io.emit('presence', { userId: me.id, status: 'offline' });
    });

    socket.on('presence:set', (status) => {
      if (['online', 'busy', 'away', 'in-call', 'dnd'].includes(status)) setStatus(me.id, status);
    });

    socket.on('chat:typing', ({ conversationId }) => {
      if (chat.isMember(Number(conversationId), me.id)) socket.to(`conv:${conversationId}`).emit('chat:typing', { conversationId, userId: me.id, name: me.display_name });
    });

    // ---------- calls ----------
    socket.on('call:start', async ({ userIds, video = true, conversationId } = {}, ack = () => {}) => {
      try {
        let targets = [...new Set((userIds || []).map(Number))].filter((id) => id !== me.id && one('SELECT 1 FROM users WHERE id=? AND disabled=0', id));
        let convId = conversationId ? Number(conversationId) : null;
        if (convId && !chat.isMember(convId, me.id)) return ack({ error: 'not_member' });
        if (convId && !targets.length) targets = require('./db').all('SELECT user_id FROM conversation_members WHERE conversation_id=? AND user_id!=?', convId, me.id).map((r) => r.user_id);
        if (!targets.length) return ack({ error: 'no_targets' });
        if (!convId && targets.length === 1) convId = chat.getOrCreateDirect(me.id, targets[0]).conv.id;
        const callId = crypto.randomUUID();
        const room = `call-${callId}`;
        const call = { room, callerId: me.id, video: !!video, convId, invitees: new Map(), timers: new Map() };
        calls.set(callId, call);
        for (const uid of targets) {
          const r = run('INSERT INTO call_logs (room, caller_id, callee_id, conversation_id, video) VALUES (?,?,?,?,?)', room, me.id, uid, convId, video ? 1 : 0);
          call.invitees.set(uid, r.lastInsertRowid);
          const busy = statusOf(uid) === 'dnd';
          if (statusOf(uid) === 'offline' || busy) { finishInvite(call, uid, 'missed'); io.to(`user:${me.id}`).emit('call:unavailable', { callId, userId: uid, reason: busy ? 'dnd' : 'offline' }); continue; }
          io.to(`user:${uid}`).emit('call:incoming', { callId, video: !!video, from: userCard(me), groupSize: targets.length + 1 });
          call.timers.set(uid, setTimeout(() => {
            finishInvite(call, uid, 'missed');
            io.to(`user:${uid}`).emit('call:cancelled', { callId, reason: 'timeout' });
            io.to(`user:${me.id}`).emit('call:noanswer', { callId, userId: uid });
            const u = one('SELECT display_name FROM users WHERE id=?', uid);
            callNote(call, `missed_call:${u ? u.display_name : ''}`);
          }, RING_MS));
        }
        const token = await lk.joinToken({ room, identity: `u${me.id}`, name: me.display_name, admin: true, metadata: { userId: me.id } });
        setStatus(me.id, 'in-call');
        ack({ callId, room, token, url: wsUrlFromSocket(socket), video: !!video });
      } catch (e) { console.error('[call:start]', e); ack({ error: 'server' }); }
    });

    socket.on('call:accept', async ({ callId } = {}, ack = () => {}) => {
      const call = calls.get(callId);
      if (!call || !call.invitees.has(me.id)) return ack({ error: 'gone' });
      finishInvite(call, me.id, 'answered');
      socket.to(`user:${me.id}`).emit('call:handled', { callId }); // stop ringing on my other devices
      io.to(`user:${call.callerId}`).emit('call:accepted', { callId, userId: me.id, name: me.display_name });
      const token = await lk.joinToken({ room: call.room, identity: `u${me.id}`, name: me.display_name, metadata: { userId: me.id } });
      setStatus(me.id, 'in-call');
      ack({ callId, room: call.room, token, url: wsUrlFromSocket(socket), video: call.video });
    });

    socket.on('call:decline', ({ callId, reason } = {}) => {
      const call = calls.get(callId);
      if (!call || !call.invitees.has(me.id)) return;
      finishInvite(call, me.id, 'declined');
      socket.to(`user:${me.id}`).emit('call:handled', { callId });
      io.to(`user:${call.callerId}`).emit('call:declined', { callId, userId: me.id, name: me.display_name, reason: reason || 'declined' });
    });

    socket.on('call:cancel', ({ callId } = {}) => {
      const call = calls.get(callId);
      if (!call || call.callerId !== me.id) return;
      for (const uid of call.invitees.keys()) {
        if (call.timers.has(uid)) { finishInvite(call, uid, 'cancelled'); io.to(`user:${uid}`).emit('call:cancelled', { callId, reason: 'cancelled' }); }
      }
    });

    socket.on('call:invite', ({ callId, userIds } = {}, ack = () => {}) => {
      const call = calls.get(callId);
      if (!call) return ack({ error: 'gone' });
      for (const uid of (userIds || []).map(Number)) {
        if (uid === me.id || call.invitees.has(uid) || !one('SELECT 1 FROM users WHERE id=? AND disabled=0', uid)) continue;
        const r = run('INSERT INTO call_logs (room, caller_id, callee_id, video) VALUES (?,?,?,?)', call.room, me.id, uid, call.video ? 1 : 0);
        call.invitees.set(uid, r.lastInsertRowid);
        io.to(`user:${uid}`).emit('call:incoming', { callId, video: call.video, from: userCard(me), groupSize: call.invitees.size + 1 });
        call.timers.set(uid, setTimeout(() => { finishInvite(call, uid, 'missed'); io.to(`user:${uid}`).emit('call:cancelled', { callId, reason: 'timeout' }); }, RING_MS));
      }
      ack({ ok: true });
    });

    socket.on('call:left', ({ callId } = {}) => {
      setStatus(me.id, 'online');
      const call = calls.get(callId);
      if (call) {
        const logId = call.invitees.get(me.id);
        if (logId) run("UPDATE call_logs SET status='ended', ended_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='answered'", logId);
        if (call.callerId === me.id) run("UPDATE call_logs SET ended_at=COALESCE(ended_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE room=?", call.room);
      }
    });
    socket.on('meeting:left', () => setStatus(me.id, 'online'));
    socket.on('meeting:joined', () => setStatus(me.id, 'in-call'));
  });

  // forget calls after 6 hours
  setInterval(() => {
    for (const [id, c] of calls) if (!c.created) c.created = Date.now(); else if (Date.now() - c.created > 6 * 3600e3) calls.delete(id);
  }, 600e3).unref();

  return io;
}

function notifyUser(userId, event, data) { if (io) io.to(`user:${userId}`).emit(event, data); }
function onlineCount() { let n = 0; for (const p of presence.values()) if (p.sockets.size) n++; return n; }

function disconnectUser(userId) { if (io) io.in(`user:${userId}`).disconnectSockets(true); }

module.exports = { disconnectUser, attach, notifyUser, statusOf, onlineCount };
