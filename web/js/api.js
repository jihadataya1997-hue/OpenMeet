let token = localStorage.getItem('om.token') || null;
export function setToken(t) { token = t; if (t) localStorage.setItem('om.token', t); else localStorage.removeItem('om.token'); }
export function getToken() { return token; }

export async function api(path, { method = 'GET', body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(`/api${path}`, { method, headers, body: payload, credentials: 'same-origin' });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) { const e = new Error((data && data.error) || `http_${res.status}`); e.status = res.status; e.data = data; throw e; }
  return data;
}

let socket = null;
const handlers = new Map();
export function connectSocket() {
  if (socket) return socket;
  socket = window.io({ auth: { token }, transports: ['websocket', 'polling'] });
  socket.onAny((ev, data) => (handlers.get(ev) || []).forEach((h) => h(data)));
  socket.on('connect_error', (e) => console.warn('socket', e.message));
  return socket;
}
export function on(ev, fn) { if (!handlers.has(ev)) handlers.set(ev, []); handlers.get(ev).push(fn); }
export function emit(ev, data) { return new Promise((resolve) => socket.emit(ev, data, resolve)); }
export function send(ev, data) { socket && socket.emit(ev, data); }
export function disconnectSocket() { if (socket) socket.disconnect(); socket = null; }
