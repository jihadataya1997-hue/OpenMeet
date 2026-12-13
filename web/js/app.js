import { icon } from './icons.js';
import { t, setLang, getLang, applyDir, fmtTime, fmtDate, fmtDay, locale } from './i18n.js';
import { api, setToken, getToken, connectSocket, on, emit, send, disconnectSocket } from './api.js';
import { $, $$, esc, h, avatar, toast, modal, confirmBox, fmtSize, linkify, startRing, stopRing, blip, notify } from './ui.js';
import * as call from './call.js';
import { renderAdmin } from './admin.js';

const S = { me: null, cfg: {}, view: 'home', users: [], usersById: new Map(), convs: [], activeConv: null, messages: [], typing: null,
  meetingScope: 'upcoming', meetingMode: localStorage.getItem('om.meetingMode') || 'list', weekStart: null, calMonth: null, notes: [], myStatus: 'online', adminTab: 'dashboard' };
applyDir();
const brand = (k) => (S.cfg.branding || {})[k] || '';
const orgName = () => (getLang() === 'ar' ? brand('orgNameAr') : brand('orgNameEn')) || t('orgDefault');

// ================================================================= boot
async function boot() {
  S.cfg = await api('/config').catch(() => ({}));
  if (!localStorage.getItem('om.lang') && S.cfg.defaultLanguage) setLang(S.cfg.defaultLanguage);
  document.title = brand('productName') || 'OpenMeet';
  call.setFeatures(S.cfg.features);
  const joinMatch = location.pathname.match(/^\/join\/([\w-]+)/);
  try { const r = await api('/auth/me'); S.me = r.user; setToken(r.token); } catch { S.me = null; }
  if (joinMatch && !S.me) return guestJoin(joinMatch[1]);
  if (!S.me) return renderLogin();
  await startApp();
  if (joinMatch) { history.replaceState(null, '', '/'); joinMeeting(joinMatch[1]); }
}

// ================================================================= login
function renderLogin(afterLogin) {
  const domain = S.cfg.ldapDomain || 'DOMAIN';
  const headline = (getLang() === 'ar' ? brand('loginHeadlineAr') : brand('loginHeadlineEn')) || t('tagline');
  $('#app').innerHTML = `<div class="login">
    <section class="login-panel">
      <div class="login-top"><button class="btn btn-ghost btn-sm" id="lang">${icon('globe', 16)} ${getLang() === 'ar' ? 'English' : 'العربية'}</button></div>
      <form class="login-card" id="login-form" autocomplete="on">
        <img class="logo" src="/branding/logo" alt="${esc(orgName())}">
        <h2>${t('signIn')}</h2><p class="sub">${t('adHint')}</p>
        <div id="login-err"></div>
        <div class="field"><label for="u">${t('username')}</label><div class="input-icon">${icon('users-round', 18)}<input class="input ltr" id="u" name="username" autocomplete="username" required placeholder="${esc(t('domainHint', { domain }))}"></div></div>
        <div class="field"><label for="p">${t('password')}</label><div class="input-icon">${icon('lock', 18)}<input class="input ltr" id="p" type="password" name="password" autocomplete="current-password" required></div></div>
        <button class="btn btn-primary btn-lg" style="width:100%;margin-top:6px" id="login-btn">${icon('log-in', 18, 'flip-rtl')} ${t('signIn')}</button>
        ${S.cfg.ldapEnabled ? `<div class="alert alert-info" style="margin-top:18px">${icon('shield-check', 16)}<span>${t('activeDirectory')} · ${esc(domain)}</span></div>` : ''}
      </form>
      <div class="login-foot"><span>© ${new Date().getFullYear()} ${esc(orgName())}</span>${S.cfg.clientDownload ? `<a href="/downloads/OpenMeet-Setup.exe" download style="color:var(--brand);font-weight:600;text-decoration:none">${icon('download', 14)} ${t('downloadApp')}</a>` : ''}<span>${esc(brand('productName') || 'OpenMeet')} v${esc(S.cfg.version || '')}</span></div>
    </section>
    <section class="login-hero">
      <img class="wm" src="/branding/mark" alt="">
      <img class="brand-logo" src="/branding/logo-white" alt="">
      <div style="position:relative"><h1>${esc(headline)}</h1><p>${t('meetNowDesc')} · ${t('scheduleDesc')} · ${t('chats')}</p></div>
      <div class="hero-feats">
        <div class="hero-feat"><span class="dot">${icon('video', 18)}</span>${t('videoCall')} · ${t('audioCall')}</div>
        <div class="hero-feat"><span class="dot">${icon('calendar-days', 18)}</span>${t('schedule')}</div>
        <div class="hero-feat"><span class="dot">${icon('monitor-up', 18)}</span>${t('shareScreen')}</div>
        <div class="hero-feat"><span class="dot">${icon('lock-keyhole', 18)}</span>${t('onPrem')}</div>
      </div>
    </section></div>`;
  $('#lang').onclick = () => { setLang(getLang() === 'ar' ? 'en' : 'ar'); renderLogin(afterLogin); };
  $('#u').focus();
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#login-btn'); btn.disabled = true; btn.textContent = t('signingIn');
    try {
      const r = await api('/auth/login', { method: 'POST', body: { username: $('#u').value, password: $('#p').value } });
      setToken(r.token); S.me = r.user;
      if (afterLogin) return afterLogin();
      await startApp();
    } catch (err) {
      const k = 'err_' + err.message;
      $('#login-err').innerHTML = `<div class="alert alert-error">${icon('circle-alert', 16)}<span>${esc(t(k) !== k ? t(k) : t('err_generic'))}</span></div>`;
      btn.disabled = false; btn.innerHTML = `${icon('log-in', 18, 'flip-rtl')} ${t('signIn')}`;
    }
  };
}

// ================================================================= app shell
async function startApp() {
  if (S.me.language && !localStorage.getItem('om.lang')) setLang(S.me.language);
  connectSocket();
  wireRealtime();
  await Promise.all([loadUsers(), loadConvs()]);
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  const [v, sub] = (location.hash.slice(2) || 'home').split('/');
  S.view = v; if (v === 'admin' && sub) S.adminTab = sub;
  renderShell();
}

const NAV = [['home', 'house'], ['chats', 'message-square'], ['meetings', 'calendar-days'], ['contacts', 'users'], ['calls', 'history']];
const TITLES = { home: 'home', chats: 'chats', meetings: 'meetings', contacts: 'contacts', calls: 'calls', settings: 'settings', admin: 'admin' };
function renderShell() {
  const unread = S.convs.reduce((a, c) => a + (c.unread || 0), 0);
  const navBtn = (v, ic) => `<button class="nav-item ${S.view === v ? 'active' : ''}" data-view="${v}">${icon(ic, 20)}<span>${t(v === 'calls' ? 'calls' : v)}</span>${v === 'chats' && unread ? `<span class="badge">${unread > 99 ? '99+' : unread}</span>` : ''}</button>`;
  const hour = new Date().getHours();
  $('#app').innerHTML = `<div class="shell">
    <aside class="sidebar">
      <div class="brand"><img src="/branding/logo" alt="${esc(orgName())}"></div>
      <nav class="nav">
        ${NAV.filter(([v]) => v !== 'chats' || S.cfg.features?.chat !== false).map(([v, ic]) => navBtn(v, ic)).join('')}
        ${S.me.role === 'admin' ? `<div class="nav-title">${t('admin')}</div>${navBtn('admin', 'layout-dashboard')}` : ''}
        <div class="nav-title">${t('settings')}</div>${navBtn('settings', 'settings')}
      </nav>
      <div class="me-card" id="me-card">${avatar(S.me.displayName, { size: 38, status: S.myStatus, key: S.me.id })}
        <div class="grow"><div class="n ellipsis">${esc(S.me.displayName)}</div><div class="s ellipsis" id="me-status">${t(S.myStatus)}</div></div>${icon('chevron-down', 16)}</div>
    </aside>
    <div class="app-main">
      <header class="topbar">
        <div class="grow"><h1>${t(TITLES[S.view] || 'home')}</h1>${S.view === 'home' ? `<div class="crumb">${hour < 12 ? t('goodMorning') : t('goodEvening')}, ${esc(S.me.displayName.split(' ')[0])}</div>` : `<div class="crumb">${esc(orgName())}</div>`}</div>
        <div class="search picker"><div class="input-icon">${icon('search', 18)}<input class="input" id="g-search" placeholder="${t('searchAll')}"></div><div class="picker-results hidden" id="g-res"></div></div>
        <button class="btn btn-grad" id="tb-meet">${icon('video', 18)} ${t('meetNow')}</button>
        <button class="icon-btn" id="tb-bell" title="${t('notifications')}">${icon('bell')}${S.notes.some((n) => !n.read) ? '<i class="dot"></i>' : ''}</button>
        <button class="icon-btn" id="tb-lang" title="${t('language')}">${icon('globe')}</button>
      </header>
      <div class="content" id="view-root"></div>
    </div></div>`;
  $$('.nav-item[data-view]').forEach((b) => (b.onclick = () => go(b.dataset.view)));
  $('#me-card').onclick = (e) => statusMenu(e.currentTarget);
  $('#tb-meet').onclick = meetNow;
  $('#tb-lang').onclick = () => { setLang(getLang() === 'ar' ? 'en' : 'ar'); api('/me', { method: 'PATCH', body: { language: getLang() } }).catch(() => {}); renderShell(); };
  $('#tb-bell').onclick = (e) => notesMenu(e.currentTarget);
  wireGlobalSearch();
  renderView();
}
function go(view, sub) { S.view = view; if (sub) S.adminTab = sub; location.hash = `#/${view}${view === 'admin' ? '/' + S.adminTab : ''}`; renderShell(); }
window.addEventListener('hashchange', () => {
  const [v, sub] = location.hash.slice(2).split('/');
  if (S.me && v && (v !== S.view || (v === 'admin' && sub && sub !== S.adminTab))) { S.view = v; if (sub) S.adminTab = sub; renderShell(); }
});
function renderView() {
  const root = $('#view-root');
  const views = { home: viewHome, chats: viewChats, contacts: viewContacts, meetings: viewMeetings, calls: viewCalls, settings: viewSettings,
    admin: (r) => (S.me.role === 'admin' ? renderAdmin(r, adminCtx()) : viewHome(r)) };
  (views[S.view] || viewHome)(root);
}
function adminCtx() {
  return { me: S.me, cfg: S.cfg, tab: S.adminTab, setTab: (tab) => { S.adminTab = tab; history.replaceState(null, '', `#/admin/${tab}`); renderView(); },
    reloadUsers: loadUsers, reloadConfig: async () => { S.cfg = await api('/config'); call.setFeatures(S.cfg.features); refreshBrandCss(); }, joinMeeting };
}
function refreshBrandCss() { const l = $('link[href^="/branding.css"]'); if (l) l.href = `/branding.css?${Date.now()}`; $$('img[src^="/branding/"]').forEach((i) => (i.src = i.src.split('?')[0] + '?' + Date.now())); }

function popMenu(anchor, html, onMount) {
  $$('.menu').forEach((m) => m.remove());
  const r = anchor.getBoundingClientRect();
  const m = h(`<div class="menu">${html}</div>`);
  document.body.append(m);
  const rtl = document.dir === 'rtl';
  const top = r.bottom + 6 + m.offsetHeight > innerHeight ? r.top - m.offsetHeight - 6 : r.bottom + 6;
  m.style.top = `${Math.max(8, top)}px`;
  m.style.left = `${Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, rtl ? r.right - m.offsetWidth : r.left))}px`;
  const close = () => { m.remove(); document.removeEventListener('mousedown', off); };
  const off = (e) => { if (!m.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener('mousedown', off));
  onMount && onMount(m, close);
}
function statusMenu(anchor) {
  popMenu(anchor, ['online', 'busy', 'away', 'dnd'].map((s) => `<button data-s="${s}"><i class="pres ${s}" style="position:static;width:10px;height:10px;border-radius:50%;display:inline-block"></i>${t(s)}${S.myStatus === s ? `<span style="margin-inline-start:auto">${icon('check', 16)}</span>` : ''}</button>`).join('') +
    `<hr><button data-a="settings">${icon('settings', 18)} ${t('settings')}</button><button data-a="logout">${icon('log-out', 18, 'flip-rtl')} ${t('signOut')}</button>`, (m, close) => {
    $$('[data-s]', m).forEach((b) => (b.onclick = () => { S.myStatus = b.dataset.s; send('presence:set', S.myStatus); close(); renderShell(); }));
    $('[data-a="settings"]', m).onclick = () => { close(); go('settings'); };
    $('[data-a="logout"]', m).onclick = logout;
  });
}
async function logout() { await api('/auth/logout', { method: 'POST' }).catch(() => {}); setToken(null); disconnectSocket(); location.href = '/'; }
function addNote(n) { S.notes.unshift({ ...n, at: Date.now(), read: false }); S.notes = S.notes.slice(0, 30); const b = $('#tb-bell'); if (b && !b.querySelector('.dot')) b.append(h('<i class="dot"></i>')); }
function notesMenu(anchor) {
  S.notes.forEach((n) => (n.read = true)); $('#tb-bell .dot')?.remove();
  popMenu(anchor, `<div style="padding:8px 10px;font-weight:700">${t('notifications')}</div>` + (S.notes.length ? S.notes.map((n, i) => `<button data-i="${i}" style="align-items:flex-start">${icon(n.icon || 'bell', 18)}<div class="grow"><div style="font-weight:600">${esc(n.title)}</div><div class="muted" style="font-size:12px">${esc(n.text || '')} · ${fmtTime(n.at)}</div></div></button>`).join('')
    : `<div class="muted" style="padding:14px 10px">${t('noNotifications')}</div>`), (m, close) => {
    m.style.width = '340px';
    $$('[data-i]', m).forEach((b) => (b.onclick = () => { close(); const n = S.notes[Number(b.dataset.i)]; if (n.code) joinMeeting(n.code); else if (n.view) go(n.view); }));
  });
}
async function wireGlobalSearch() {
  const q = $('#g-search'); const res = $('#g-res'); if (!q) return;
  let meetings = null;
  q.oninput = async () => {
    const s = q.value.trim().toLowerCase();
    if (!s) return res.classList.add('hidden');
    if (!meetings) meetings = await api('/meetings').catch(() => []);
    const ppl = S.users.filter((u) => u.id !== S.me.id && `${u.displayName} ${u.department || ''} ${u.email || ''}`.toLowerCase().includes(s)).slice(0, 6);
    const ms = meetings.filter((m) => `${m.title} ${m.code}`.toLowerCase().includes(s)).slice(0, 4);
    res.innerHTML = ppl.map((u) => personRow(u, `<div class="row" style="gap:0"><button class="icon-btn" data-a="chat" title="${t('message')}">${icon('message-square', 17)}</button><button class="icon-btn" data-a="video" title="${t('videoCall')}">${icon('video', 17)}</button></div>`)).join('') +
      ms.map((m) => `<div class="list-item" data-code="${esc(m.code)}"><div class="avatar" style="--s:40px;background:var(--brand-50);color:var(--brand)">${icon('calendar', 18)}</div><div class="meta"><div class="name ellipsis">${esc(m.title)}</div><div class="sub">${fmtDay(m.startAt)} ${fmtTime(m.startAt)}</div></div></div>`).join('');
    res.classList.toggle('hidden', !ppl.length && !ms.length);
    $$('[data-uid]', res).forEach((r) => (r.onclick = (e) => { const id = Number(r.dataset.uid); const a = e.target.closest('[data-a]')?.dataset.a; res.classList.add('hidden'); q.value = '';
      if (a === 'video') startCall([id], true); else if (a === 'chat') openDirect(id); else { S.contactSel = id; go('contacts'); } }));
    $$('[data-code]', res).forEach((r) => (r.onclick = () => { res.classList.add('hidden'); q.value = ''; joinMeeting(r.dataset.code); }));
  };
  q.onblur = () => setTimeout(() => res.classList.add('hidden'), 200);
}
async function meetNow() {
  try { const m = await api('/meetings', { method: 'POST', body: { instant: true, title: `${t('meetNow')} – ${S.me.displayName}` } }); joinMeeting(m.code); }
  catch { toast(t('err_generic'), 'err'); }
}

// ================================================================= data
async function loadUsers() {
  S.users = await api('/users').catch(() => []);
  S.usersById = new Map(S.users.map((u) => [u.id, u]));
}
async function loadConvs() { S.convs = await api('/conversations').catch(() => []); }
const userStatus = (id) => (S.usersById.get(id) || {}).status || 'offline';

// ================================================================= realtime
function wireRealtime() {
  on('presence', ({ userId, status }) => {
    const u = S.usersById.get(userId); if (u) u.status = status;
    $$(`[data-pres="${userId}"]`).forEach((el) => (el.className = `pres ${status}`));
    $$(`[data-pres-text="${userId}"]`).forEach((el) => (el.innerHTML = `<i class="pres ${status}" style="position:static;border:0"></i>${t(status)}`));
  });
  on('chat:message', async (m) => {
    let c = S.convs.find((x) => x.id === m.conversationId);
    if (!c) { await loadConvs(); c = S.convs.find((x) => x.id === m.conversationId); }
    if (c) { c.lastMessage = m; c.lastMessageAt = m.createdAt; }
    const viewing = S.view === 'chats' && S.activeConv === m.conversationId && document.hasFocus();
    if (S.activeConv === m.conversationId && S.view === 'chats') {
      if (!S.messages.some((x) => x.id === m.id)) { S.messages.push(m); appendMessage(m); }
      if (viewing) api(`/conversations/${m.conversationId}/read`, { method: 'POST' }).catch(() => {});
    }
    if (m.senderId !== S.me.id && !viewing && c) {
      c.unread = (c.unread || 0) + 1; blip(); notify(m.senderName, m.body || m.file?.name || '');
    }
    S.convs.sort((a, b) => String(b.lastMessageAt).localeCompare(String(a.lastMessageAt)));
    refreshConvList(); refreshBadge();
  });
  on('chat:conversation', () => loadConvs().then(refreshConvList));
  on('chat:typing', ({ conversationId, name }) => {
    if (S.activeConv !== conversationId) return;
    const el = $('#typing'); if (!el) return;
    el.textContent = t('typing', { name }); clearTimeout(S.typing); S.typing = setTimeout(() => (el.textContent = ''), 2500);
  });
  // calls
  on('call:incoming', incomingCall);
  on('call:cancelled', ({ callId }) => closeRing(callId, true));
  on('call:handled', ({ callId }) => closeRing(callId));
  on('call:declined', (d) => call.onCallEvent('declined', d));
  on('call:noanswer', (d) => call.onCallEvent('noanswer', { ...d, name: (S.usersById.get(d.userId) || {}).displayName }));
  on('call:unavailable', (d) => call.onCallEvent('unavailable', { ...d, name: (S.usersById.get(d.userId) || {}).displayName }));
  // meetings
  on('meeting:invited', (m) => { addNote({ icon: 'calendar-plus', title: m.title, text: t('invitedToMeeting'), code: m.code }); toast(`${t('schedule')}: ${m.title}`); notify(t('meetings'), m.title); if (S.view === 'meetings') renderView(); });
  on('meeting:updated', () => { if (S.view === 'meetings') renderView(); });
  on('recording:ready', (r) => {
    addNote({ icon: 'film', title: r.title, text: t('recordingReady') });
    if (r.ownerId !== S.me.id) toast(`${t('recordingReady')}: ${r.title}`, 'ok');
    if (S.view === 'meetings' && S.meetingMode === 'rec') renderView();
  });
  on('meeting:cancelled', (m) => { addNote({ icon: 'circle-x', title: m.title, text: t('cancelled') }); toast(`${t('cancelled')}: ${m.title}`); if (S.view === 'meetings') renderView(); });
  on('meeting:reminder', (m) => {
    notify(t('reminder'), m.title); blip(); addNote({ icon: 'bell', title: m.title, text: t('reminder'), code: m.code });
    const el = h(`<div class="toast" style="background:var(--brand)">${icon('bell', 18)}<span class="grow">${t('reminder')}: <b>${esc(m.title)}</b></span><button class="btn btn-white btn-sm">${t('join')}</button></div>`);
    $('button', el).onclick = () => { el.remove(); joinMeeting(m.code); };
    $('#toasts').append(el); setTimeout(() => el.remove(), 30000);
  });
}
function refreshBadge() {
  const unread = S.convs.reduce((a, c) => a + (c.unread || 0), 0);
  const b = $('.nav-item[data-view="chats"]'); if (!b) return;
  b.querySelector('.badge')?.remove();
  if (unread) b.append(h(`<span class="badge">${unread > 99 ? '99+' : unread}</span>`));
  document.title = (unread ? `(${unread}) ` : '') + (brand('productName') || 'OpenMeet');
}

// ================================================================= calls
let ringing = null;
function incomingCall(d) {
  if (call.inCall() || ringing) { send('call:decline', { callId: d.callId, reason: 'busy' }); return; }
  const el = h(`<div class="ring">${avatar(d.from.displayName, { size: 64, key: d.from.id })}<h4>${esc(d.from.displayName)}</h4>
    <p>${d.video ? t('incomingVideo') : t('incomingCall')}${d.groupSize > 2 ? ` · ${d.groupSize} ${t('participants')}` : ''}</p>
    <div class="acts"><button class="round no" id="r-no" title="${t('decline')}">${icon('phone-off', 24)}</button>
    <button class="round ok" id="r-ok" title="${t('accept')}">${icon(d.video ? 'video' : 'phone', 24)}</button></div></div>`);
  document.body.append(el);
  ringing = { callId: d.callId, el };
  startRing(false); notify(t('incomingCall'), d.from.displayName);
  $('#r-no', el).onclick = () => { send('call:decline', { callId: d.callId }); closeRing(d.callId); };
  $('#r-ok', el).onclick = async () => {
    closeRing(d.callId);
    const r = await emit('call:accept', { callId: d.callId });
    if (r.error) return toast(t('callEnded'));
    const prefs = JSON.parse(localStorage.getItem('om.devices') || '{}');
    call.startSession({ ...r, title: d.from.displayName, kind: 'call', callId: d.callId, outgoing: false, camOn: d.video && prefs.camOn !== false, micOn: true, onInvite: inviteToCall, onEnd: afterCall });
  };
}
function closeRing(callId, missed) {
  if (!ringing || ringing.callId !== callId) return;
  stopRing(); ringing.el.remove(); ringing = null;
  if (missed) toast(t('missedCall'));
}
async function startCall(userIds, video, conversationId) {
  if (call.inCall()) return toast('Already in a call');
  const r = await emit('call:start', { userIds, video, conversationId });
  if (r.error) return toast(t('err_generic'), 'err');
  const peers = userIds.length ? userIds : (S.convs.find((c) => c.id === conversationId)?.members || []).filter((m) => m.id !== S.me.id).map((m) => m.id);
  const peerName = peers.length === 1 ? (S.usersById.get(peers[0]) || {}).displayName : (S.convs.find((c) => c.id === conversationId) || {}).title;
  call.startSession({ ...r, title: peerName || t('videoCall'), peerName, kind: 'call', callId: r.callId, outgoing: true, inviteCount: peers.length, camOn: video, micOn: true, onInvite: inviteToCall, onEnd: afterCall });
}
function inviteToCall(s) {
  pickPeople(t('inviteToCall'), async (ids) => { await emit('call:invite', { callId: s.callId, userIds: ids }); toast(t('calling'), 'ok'); });
}
function afterCall() { if (S.view === 'calls' || S.view === 'chats') renderView(); }

async function joinMeeting(code) {
  let info;
  try { info = await api(`/meetings/${encodeURIComponent(code)}`); } catch { return toast(t('meetingNotFound'), 'err'); }
  if (info.status === 'cancelled') return toast(t('meetingNotFound'), 'err');
  call.prejoin({
    title: info.title, subtitle: `${t('meetingId')}: ${info.code}`, onCancel: () => {},
    onJoin: async (c) => {
      const r = await api(`/meetings/${encodeURIComponent(code)}/token`, { method: 'POST' });
      await call.startSession({ ...r, kind: 'meeting', code: info.code, micOn: c.micOn, camOn: c.camOn, devices: c, onEnd: () => { if (S.view === 'meetings') renderView(); } });
    },
  });
}

// ================================================================= guest join
async function guestJoin(code) {
  let info;
  $('#app').innerHTML = '';
  try { info = await api(`/meetings/${encodeURIComponent(code)}`); } catch { info = null; }
  const signIn = () => renderLogin(async () => { await startApp(); history.replaceState(null, '', '/'); joinMeeting(code); });
  if (!info || info.status === 'cancelled') { renderLogin(); return toast(t('meetingNotFound'), 'err'); }
  if (!info.allowGuests) { signIn(); return toast(t('guestsNotAllowed')); }
  call.prejoin({
    title: info.title, subtitle: `${fmtDate(info.startAt)} · ${fmtTime(info.startAt)}`, guest: true, onCancel: signIn,
    onJoin: async (c) => {
      try {
        const r = await api(`/meetings/${encodeURIComponent(code)}/guest-token`, { method: 'POST', body: { name: c.name } });
        await call.startSession({ ...r, kind: 'meeting', code: info.code, micOn: c.micOn, camOn: c.camOn, devices: c, onEnd: () => guestEnded(code) });
      } catch (e) { toast(e.message === 'outside_window' ? t('outsideWindow') : t('err_generic'), 'err'); guestJoin(code); }
    },
  });
}
function guestEnded(code) {
  $('#app').innerHTML = `<div class="empty" style="height:100vh"><div><div class="art">${icon('door-open', 40)}</div><h2>${t('youLeft')}</h2>
    <button class="btn btn-primary" id="rj">${t('rejoin')}</button></div></div>`;
  $('#rj').onclick = () => guestJoin(code);
}

// ================================================================= people picker
function personRow(u, actions = '') {
  return `<div class="list-item" data-uid="${u.id}">${avatar(u.displayName, { size: 40, status: u.status || userStatus(u.id), key: u.id }).replace('<i class="pres', `<i data-pres="${u.id}" class="pres`)}
    <div class="meta"><div class="name ellipsis">${esc(u.displayName)}</div><div class="sub ellipsis">${esc([u.title, u.department].filter(Boolean).join(' · ') || u.email || '')}</div></div>${actions}</div>`;
}
function pickPeople(title, onDone, { single = false, extraField = '' } = {}) {
  const chosen = new Map();
  const m = modal({ title, body: `${extraField}<div class="field picker"><div class="input-icon">${icon('search', 18)}<input class="input" id="pp-q" placeholder="${t('searchPeople')}"></div><div class="picker-results hidden" id="pp-res"></div><div class="tokens" id="pp-tok"></div></div>`,
    foot: `<button class="btn btn-ghost" data-close>${t('cancel')}</button><button class="btn btn-primary" id="pp-ok" disabled>${t('done')}</button>` });
  const q = $('#pp-q', m.el); const res = $('#pp-res', m.el);
  const paint = () => {
    $('#pp-tok', m.el).innerHTML = [...chosen.values()].map((u) => `<span class="token">${esc(u.displayName)}<button data-rm="${u.id}">${icon('x', 12)}</button></span>`).join('');
    $$('[data-rm]', m.el).forEach((b) => (b.onclick = () => { chosen.delete(Number(b.dataset.rm)); paint(); }));
    $('#pp-ok', m.el).disabled = !chosen.size;
  };
  q.oninput = () => {
    const s = q.value.trim().toLowerCase();
    const list = S.users.filter((u) => u.id !== S.me.id && !chosen.has(u.id) && (!s || `${u.displayName} ${u.department || ''} ${u.email || ''}`.toLowerCase().includes(s))).slice(0, 30);
    res.innerHTML = list.map((u) => personRow(u)).join(''); res.classList.toggle('hidden', !list.length || !s);
    $$('[data-uid]', res).forEach((r) => (r.onclick = () => { const u = S.usersById.get(Number(r.dataset.uid)); if (single) chosen.clear(); chosen.set(u.id, u); q.value = ''; res.classList.add('hidden'); paint(); q.focus(); }));
  };
  q.focus();
  $('#pp-ok', m.el).onclick = () => { m.close(); onDone([...chosen.keys()], m.el); };
  return m;
}

// ================================================================= CHATS
function viewChats(root) {
  root.innerHTML = `<aside class="list-pane"><div class="pane-head"><h2>${t('chats')}</h2><div class="row" style="gap:2px">
      <button class="icon-btn" id="new-chat" title="${t('newChat')}">${icon('plus')}</button><button class="icon-btn" id="new-group" title="${t('newGroup')}">${icon('users-round')}</button></div></div>
    <div class="pane-search"><div class="input-icon">${icon('search', 18)}<input class="input" id="conv-q" placeholder="${t('search')}"></div></div>
    <div class="list" id="conv-list"></div></aside><main class="main" id="chat-main"></main>`;
  $('#new-chat').onclick = () => pickPeople(t('newChat'), async ([id]) => openDirect(id), { single: true });
  $('#new-group').onclick = () => pickPeople(t('newGroup'), async (ids, el) => {
    const title = el.querySelector('#grp-name').value.trim();
    const c = await api('/conversations', { method: 'POST', body: { userIds: ids, title: title || t('newGroup') } });
    await loadConvs(); openConv(c.id);
  }, { extraField: `<div class="field"><label>${t('groupName')}</label><input class="input" id="grp-name" maxlength="120"></div>` });
  $('#conv-q').oninput = refreshConvList;
  refreshConvList();
  if (S.activeConv && S.convs.some((c) => c.id === S.activeConv)) openConv(S.activeConv); else renderChatEmpty();
}
function renderChatEmpty() {
  const main = $('#chat-main'); if (!main) return;
  main.innerHTML = `<div class="empty"><div><div class="art">${icon('message-square', 44)}</div><h3 style="margin:0 0 6px;color:var(--ink)">OpenMeet</h3><p>${t('noConversation')}</p></div></div>`;
}
function convLine(c) {
  const lm = c.lastMessage;
  if (!lm) return '';
  if (lm.kind === 'call') return sysText(lm);
  const who = lm.senderId === S.me.id ? `${t('you')}: ` : c.type === 'group' ? `${(S.usersById.get(lm.senderId) || {}).displayName || ''}: ` : '';
  return who + (lm.fileName ? `📎 ${lm.fileName}` : lm.body);
}
function refreshConvList() {
  const list = $('#conv-list'); if (!list) return;
  const q = ($('#conv-q')?.value || '').toLowerCase();
  const items = S.convs.filter((c) => !q || c.title.toLowerCase().includes(q));
  list.innerHTML = items.map((c) => `<div class="list-item ${c.id === S.activeConv ? 'active' : ''}" data-cid="${c.id}">
    ${c.type === 'direct' ? avatar(c.title, { size: 44, status: userStatus(c.peerId), key: c.peerId }).replace('<i class="pres', `<i data-pres="${c.peerId}" class="pres`) : `<div class="avatar" style="--s:44px;background:var(--grad);color:#fff">${icon('users', 20)}</div>`}
    <div class="meta"><div class="name"><span class="ellipsis">${esc(c.title)}</span><time>${c.lastMessage ? fmtDay(c.lastMessageAt) === t('today') ? fmtTime(c.lastMessageAt) : fmtDay(c.lastMessageAt) : ''}</time></div>
    <div class="sub"><span class="ellipsis" dir="auto">${esc(convLine(c))}</span>${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</div></div></div>`).join('')
    || `<p class="muted" style="text-align:center;padding:20px">${t('noConversation')}</p>`;
  $$('[data-cid]', list).forEach((el) => (el.onclick = () => openConv(Number(el.dataset.cid))));
}
async function openDirect(userId) {
  const c = await api('/conversations', { method: 'POST', body: { userIds: [userId] } });
  if (!S.convs.some((x) => x.id === c.id)) S.convs.unshift(c);
  S.activeConv = c.id;
  if (S.view !== 'chats') go('chats'); else { refreshConvList(); openConv(c.id); }
}
async function openConv(id) {
  S.activeConv = id;
  const c = S.convs.find((x) => x.id === id); if (!c) return;
  c.unread = 0; refreshConvList(); refreshBadge();
  const main = $('#chat-main');
  const sub = c.type === 'direct' ? `<span class="status-pill" data-pres-text="${c.peerId}"><i class="pres ${userStatus(c.peerId)}" style="position:static;border:0"></i>${t(userStatus(c.peerId))}</span>`
    : `<span class="muted" style="font-size:12px">${c.members.length} ${t('members')}</span>`;
  main.innerHTML = `<header class="chat-head">${c.type === 'direct' ? avatar(c.title, { size: 40, key: c.peerId }) : `<div class="avatar" style="--s:40px;background:var(--grad);color:#fff">${icon('users', 18)}</div>`}
    <div class="grow"><h3 class="ellipsis">${esc(c.title)}</h3>${sub}</div>
    <button class="icon-btn" id="ch-audio" title="${t('audioCall')}">${icon('phone')}</button>
    <button class="icon-btn" id="ch-video" title="${t('videoCall')}">${icon('video')}</button>
    ${c.type === 'group' ? `<button class="icon-btn" id="ch-more" title="${t('members')}">${icon('more-vertical')}</button>` : ''}</header>
    <div class="messages" id="msgs"></div><div class="typing" id="typing"></div>
    <div class="composer"><form class="composer-box" id="composer">
      <button type="button" class="icon-btn" id="attach" title="${t('attach')}">${icon('paperclip')}</button><input type="file" id="file" hidden>
      <textarea id="msg-input" rows="1" dir="auto" placeholder="${t('typeMessage')}"></textarea>
      <button class="btn btn-primary" style="height:36px;padding:0 12px" title="${t('send')}">${icon('send', 18, 'flip-rtl')}</button></form></div>`;
  const peers = c.type === 'direct' ? [c.peerId] : [];
  $('#ch-audio').onclick = () => startCall(peers, false, c.type === 'group' ? c.id : undefined);
  $('#ch-video').onclick = () => startCall(peers, true, c.type === 'group' ? c.id : undefined);
  if ($('#ch-more')) $('#ch-more').onclick = () => groupInfo(c);
  const input = $('#msg-input');
  let lastTyping = 0;
  input.oninput = () => { input.style.height = 'auto'; input.style.height = Math.min(160, input.scrollHeight) + 'px'; if (Date.now() - lastTyping > 2000) { lastTyping = Date.now(); send('chat:typing', { conversationId: id }); } };
  input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#composer').requestSubmit(); } };
  $('#composer').onsubmit = async (e) => {
    e.preventDefault(); const body = input.value.trim(); if (!body) return;
    input.value = ''; input.style.height = 'auto';
    try { await api(`/conversations/${id}/messages`, { method: 'POST', body: { body } }); } catch { toast(t('err_generic'), 'err'); input.value = body; }
  };
  $('#attach').onclick = () => $('#file').click();
  $('#file').onchange = async () => {
    const f = $('#file').files[0]; if (!f) return;
    const fd = new FormData(); fd.append('file', f);
    try { const up = await api('/files', { method: 'POST', form: fd }); await api(`/conversations/${id}/messages`, { method: 'POST', body: { fileId: up.id } }); }
    catch (err) { toast(err.message === 'file_too_large' ? t('fileTooLarge') : err.message === 'blocked_type' ? t('blockedType') : t('err_generic'), 'err'); }
    $('#file').value = '';
  };
  input.focus();
  S.messages = await api(`/conversations/${id}/messages`).catch(() => []);
  if (S.activeConv !== id) return;
  const box = $('#msgs'); box.innerHTML = '';
  S.lastDay = null;
  if (!S.messages.length) box.innerHTML = `<div class="empty"><p>${t('noMessages')}</p></div>`;
  S.messages.forEach(appendMessage);
  api(`/conversations/${id}/read`, { method: 'POST' }).catch(() => {});
}
function sysText(m) {
  if (m.body.startsWith('missed_call:')) return `${t('missedCall')}`;
  if (m.body.startsWith('created the group')) return `${(S.usersById.get(m.senderId) || {}).displayName || ''} ${t('createdGroup')}`;
  if (m.body === 'left the group') return `${(S.usersById.get(m.senderId) || {}).displayName || ''} ${t('leftGroup')}`;
  return m.body;
}
function appendMessage(m) {
  const box = $('#msgs'); if (!box) return;
  box.querySelector('.empty')?.remove();
  const day = new Date(m.createdAt).toDateString();
  if (S.lastDay !== day) { S.lastDay = day; box.append(h(`<div class="day-sep">${fmtDay(m.createdAt)}</div>`)); }
  if (m.kind === 'call') { box.append(h(`<div class="sys-msg">${icon(m.body.startsWith('missed') ? 'phone-missed' : 'info', 14)} ${esc(sysText(m))} · ${fmtTime(m.createdAt)}</div>`)); }
  else {
    const mine = m.senderId === S.me.id;
    const c = S.convs.find((x) => x.id === m.conversationId);
    let content = m.body ? `<div dir="auto">${linkify(m.body)}</div>` : '';
    if (m.file) {
      content += /^image\//.test(m.file.mime) ? `<img class="inline-img" data-src="${m.file.url}" alt="${esc(m.file.name)}">`
        : `<a class="file-card" data-dl="${m.file.url}" data-name="${esc(m.file.name)}" href="#">${icon('file', 28)}<div class="grow"><div class="ellipsis" style="font-weight:600">${esc(m.file.name)}</div><div style="font-size:11.5px;opacity:.7">${fmtSize(m.file.size)}</div></div>${icon('download', 18)}</a>`;
    }
    const el = h(`<div class="msg ${mine ? 'mine' : ''}">${!mine && c && c.type === 'group' ? avatar(m.senderName, { size: 30, key: m.senderId }) : ''}
      <div class="bubble">${!mine && c && c.type === 'group' ? `<div class="who">${esc(m.senderName)}</div>` : ''}${content}<time>${fmtTime(m.createdAt)}</time></div></div>`);
    box.append(el);
    el.querySelectorAll('img[data-src]').forEach(loadAuthImage);
    el.querySelectorAll('[data-dl]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); download(a.dataset.dl, a.dataset.name); }));
  }
  box.scrollTop = box.scrollHeight;
}
async function authBlob(url) { const r = await fetch(url, { headers: { Authorization: `Bearer ${getToken()}` } }); if (!r.ok) throw new Error(); return r.blob(); }
async function loadAuthImage(img) { try { const b = await authBlob(img.dataset.src); img.src = URL.createObjectURL(b); img.onclick = () => window.open(img.src); } catch { img.alt = '⚠'; } }
async function download(url, name) { try { const b = await authBlob(url); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); } catch { toast(t('err_generic'), 'err'); } }
function groupInfo(c) {
  const m = modal({ title: c.title, body: `<div class="list" style="padding:0">${c.members.map((u) => personRow({ ...u, status: userStatus(u.id) })).join('')}</div>`,
    foot: `<button class="btn btn-danger" id="gi-leave">${t('leaveGroup')}</button><button class="btn btn-primary" id="gi-add">${icon('user-plus', 16)} ${t('addMembers')}</button>` });
  $('#gi-add', m.el).onclick = () => { m.close(); pickPeople(t('addMembers'), async (ids) => { await api(`/conversations/${c.id}/members`, { method: 'POST', body: { userIds: ids } }); await loadConvs(); openConv(c.id); }); };
  $('#gi-leave', m.el).onclick = async () => { if (!(await confirmBox(t('leaveGroup') + '?', { danger: true }))) return; m.close(); await api(`/conversations/${c.id}/members/me`, { method: 'DELETE' }); S.activeConv = null; await loadConvs(); renderView(); };
}

// ================================================================= HOME
async function viewHome(root) {
  root.innerHTML = `<div class="page"><div class="page-inner">
    <div class="grid g-main" style="margin-bottom:18px">
      <div class="hero-card" id="next-card"><div class="muted" style="color:#fff;opacity:.8">${t('nextMeeting')}</div><h2>…</h2></div>
      <div class="grid g-2">
        <button class="action-tile" id="a-now"><div class="ti" style="background:var(--grad)">${icon('video', 22)}</div><div><h4>${t('meetNow')}</h4><p>${t('meetNowDesc')}</p></div></button>
        <button class="action-tile" id="a-sched"><div class="ti" style="background:linear-gradient(135deg,#3730A3,#6366F1)">${icon('calendar-plus', 22)}</div><div><h4>${t('schedule')}</h4><p>${t('scheduleDesc')}</p></div></button>
        <button class="action-tile" id="a-call"><div class="ti" style="background:linear-gradient(135deg,#0E9384,#12B76A)">${icon('phone', 22)}</div><div><h4>${t('audioCall')}</h4><p>${t('callDesc')}</p></div></button>
        <button class="action-tile" id="a-join"><div class="ti" style="background:linear-gradient(135deg,#475467,#667085)">${icon('log-in', 22, 'flip-rtl')}</div><div><h4>${t('joinById')}</h4><p>${t('joinDesc')}</p></div></button>
      </div>
    </div>
    <div class="grid g-3">
      <div class="card"><div class="card-head"><h3>${t('todayAgenda')}</h3><button class="btn btn-soft btn-sm" data-go="meetings">${t('viewAll')}</button></div><div class="card-body" id="h-agenda" style="padding-top:6px;padding-bottom:6px"></div></div>
      <div class="card"><div class="card-head"><h3>${t('recentChats')}</h3><button class="btn btn-soft btn-sm" data-go="chats">${t('viewAll')}</button></div><div class="list" id="h-chats" style="padding:6px"></div></div>
      <div class="card"><div class="card-head"><h3>${t('onlineColleagues')}</h3><span class="badge soft" id="h-oncount"></span></div><div class="list" id="h-online" style="padding:6px;max-height:340px"></div></div>
    </div></div></div>`;
  $('#a-now').onclick = meetNow; $('#a-sched').onclick = () => meetingForm(); $('#a-call').onclick = () => go('contacts'); $('#a-join').onclick = joinByIdDialog;
  $$('[data-go]').forEach((b) => (b.onclick = () => go(b.dataset.go)));
  // chats
  const chats = S.convs.slice(0, 5);
  $('#h-chats').innerHTML = chats.length ? chats.map((c) => `<div class="list-item" data-cid="${c.id}">${c.type === 'direct' ? avatar(c.title, { size: 38, status: userStatus(c.peerId), key: c.peerId }) : `<div class="avatar" style="--s:38px;background:var(--grad)">${icon('users', 17)}</div>`}
    <div class="meta"><div class="name"><span class="ellipsis">${esc(c.title)}</span><time>${c.lastMessage ? fmtTime(c.lastMessageAt) : ''}</time></div><div class="sub"><span class="ellipsis" dir="auto">${esc(convLine(c))}</span>${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</div></div></div>`).join('')
    : `<p class="muted" style="padding:16px;text-align:center">${t('noConversation')}</p>`;
  $$('#h-chats [data-cid]').forEach((el) => (el.onclick = () => { S.activeConv = Number(el.dataset.cid); go('chats'); }));
  // online
  const online = S.users.filter((u) => u.id !== S.me.id && userStatus(u.id) !== 'offline');
  $('#h-oncount').textContent = online.length;
  $('#h-online').innerHTML = online.slice(0, 30).map((u) => personRow(u, `<div class="actions"><button class="icon-btn" data-a="chat">${icon('message-square', 17)}</button><button class="icon-btn" data-a="video">${icon('video', 17)}</button></div>`)).join('') || `<p class="muted" style="padding:16px;text-align:center">—</p>`;
  $$('#h-online [data-uid]').forEach((r) => (r.onclick = (e) => { const id = Number(r.dataset.uid); const a = e.target.closest('[data-a]')?.dataset.a; if (a === 'video') startCall([id], true); else openDirect(id); }));
  // meetings
  const list = await api('/meetings?scope=upcoming').catch(() => []);
  if (!$('#h-agenda')) return;
  const today = list.filter((m) => new Date(m.startAt).toDateString() === new Date().toDateString());
  $('#h-agenda').innerHTML = today.length ? today.map((m) => `<div class="agenda-item"><div class="bar"></div><div class="tm ltr">${fmtTime(m.startAt)}</div><div class="grow"><div class="ellipsis" style="font-weight:600">${esc(m.title)}</div><div class="muted" style="font-size:12px">${esc(m.organizer.displayName)} · ${m.participants.length + 1} ${t('participants')}</div></div><button class="icon-btn" data-join="${esc(m.code)}">${icon('video', 18)}</button></div>`).join('')
    : `<div class="empty" style="padding:26px 0"><div><div class="art" style="width:64px;height:64px">${icon('calendar', 28)}</div><p style="margin:0">${t('noNextMeeting')}</p></div></div>`;
  $$('#h-agenda [data-join]').forEach((b) => (b.onclick = () => joinMeeting(b.dataset.join)));
  const next = list.find((m) => new Date(m.endAt) > new Date());
  const nc = $('#next-card');
  if (!next) { nc.innerHTML = `<div style="opacity:.8">${t('nextMeeting')}</div><h2>${t('noNextMeeting')}</h2><p>${t('meetNowDesc')}</p><div class="row" style="margin-top:22px"><button class="btn btn-white" id="nc-sched">${icon('calendar-plus', 18)} ${t('schedule')}</button></div>`; $('#nc-sched').onclick = () => meetingForm(); return; }
  const mins = Math.round((new Date(next.startAt) - Date.now()) / 60e3);
  const live = mins <= 5;
  nc.innerHTML = `<div class="row" style="position:relative;z-index:1"><span style="opacity:.85">${t('nextMeeting')}</span>${live ? `<span class="chip live" style="background:rgba(255,255,255,.18);color:#fff">${t('live')}</span>` : `<span class="chip" style="background:rgba(255,255,255,.18);color:#fff">${mins < 120 ? t('inMinutes', { n: mins }) : fmtDay(next.startAt)}</span>`}</div>
    <h2 style="margin-top:10px">${esc(next.title)}</h2><p>${fmtDate(next.startAt)} · <span class="ltr">${fmtTime(next.startAt)} – ${fmtTime(next.endAt)}</span> · ${esc(next.organizer.displayName)}</p>
    <div class="row" style="margin-top:22px"><button class="btn btn-white" id="nc-join">${icon('video', 18)} ${t('join')}</button><button class="btn btn-glass" id="nc-copy">${icon('copy', 18)} ${t('copyLink')}</button>
    <div class="faces" style="margin-inline-start:auto;position:relative;z-index:1">${[next.organizer.displayName, ...next.participants.map((p) => p.name)].slice(0, 5).map((n) => avatar(n, { size: 30 })).join('')}</div></div>`;
  $('#nc-join').onclick = () => joinMeeting(next.code);
  $('#nc-copy').onclick = () => navigator.clipboard.writeText(next.joinUrl).then(() => toast(t('copied'), 'ok'));
}
function joinByIdDialog() {
  const m = modal({ title: t('joinById'), body: `<div class="field"><label>${t('meetingId')}</label><input class="input ltr mono" id="jid" placeholder="000-000-000" style="font-size:18px;letter-spacing:2px;text-align:center"></div>`,
    foot: `<button class="btn btn-ghost" data-close>${t('cancel')}</button><button class="btn btn-primary" id="jgo">${t('join')}</button>` });
  const go_ = () => { const c = $('#jid', m.el).value.replace(/[^\d]/g, ''); if (c.length !== 9) return toast(t('meetingNotFound'), 'err'); m.close(); joinMeeting(`${c.slice(0, 3)}-${c.slice(3, 6)}-${c.slice(6)}`); };
  $('#jgo', m.el).onclick = go_; $('#jid', m.el).onkeydown = (e) => e.key === 'Enter' && go_(); $('#jid', m.el).focus();
}

// ================================================================= CONTACTS
function viewContacts(root) {
  let filter = 'all';
  root.innerHTML = `<aside class="list-pane"><div class="pane-head"><h2>${t('contacts')}</h2><span class="badge soft" id="ct-count"></span></div>
    <div class="pane-search"><div class="input-icon">${icon('search', 18)}<input class="input" id="ct-q" placeholder="${t('searchPeople')}"></div></div>
    <div class="chips"><button class="fchip active" data-f="all">${t('all')}</button><button class="fchip" data-f="online">${t('online')}</button></div>
    <div class="list" id="ct-list"></div></aside><main class="main" id="ct-main"><div class="empty"><div><div class="art">${icon('users', 40)}</div><h3>${t('contacts')}</h3><p>${t('searchPeople')}</p></div></div></main>`;
  const paint = () => {
    const q = $('#ct-q').value.trim().toLowerCase();
    const list = S.users.filter((u) => u.id !== S.me.id && (filter === 'all' || userStatus(u.id) !== 'offline') && (!q || `${u.displayName} ${u.department || ''} ${u.title || ''} ${u.email || ''}`.toLowerCase().includes(q)));
    const rank = { online: 0, 'in-call': 1, busy: 1, dnd: 1, away: 2, offline: 3 };
    list.sort((a, b) => (rank[userStatus(a.id)] - rank[userStatus(b.id)]) || a.displayName.localeCompare(b.displayName));
    $('#ct-count').textContent = list.length;
    $('#ct-list').innerHTML = list.slice(0, 500).map((u) => personRow(u, `<div class="actions"><button class="icon-btn" data-a="chat" title="${t('message')}">${icon('message-square', 17)}</button><button class="icon-btn" data-a="audio" title="${t('audioCall')}">${icon('phone', 17)}</button><button class="icon-btn" data-a="video" title="${t('videoCall')}">${icon('video', 17)}</button></div>`)).join('');
    $$('#ct-list [data-uid]').forEach((row) => {
      const id = Number(row.dataset.uid);
      row.onclick = (e) => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'chat') return openDirect(id);
        if (a === 'audio' || a === 'video') return startCall([id], a === 'video');
        $$('#ct-list .list-item').forEach((x) => x.classList.toggle('active', x === row)); contactCard(S.usersById.get(id));
      };
    });
  };
  $$('.fchip').forEach((b) => (b.onclick = () => { filter = b.dataset.f; $$('.fchip').forEach((x) => x.classList.toggle('active', x === b)); paint(); }));
  $('#ct-q').oninput = paint; paint();
  if (S.contactSel && S.usersById.get(S.contactSel)) { contactCard(S.usersById.get(S.contactSel)); S.contactSel = null; }
}
function contactCard(u) {
  $('#ct-main').innerHTML = `<div class="page"><div style="max-width:620px;margin:20px auto">
    <div class="card" style="overflow:hidden"><div style="height:110px;background:var(--grad)"></div>
      <div style="padding:0 28px 26px;margin-top:-52px;text-align:center">
        <div style="display:flex;justify-content:center">${avatar(u.displayName, { size: 104, key: u.id }).replace('class="avatar"', 'class="avatar" style="box-shadow:0 0 0 5px #fff"')}</div>
        <h2 style="margin:14px 0 2px">${esc(u.displayName)}</h2><div class="muted">${esc([u.title, u.department].filter(Boolean).join(' · '))}</div>
        <div style="margin-top:8px"><span class="status-pill" data-pres-text="${u.id}"><i class="pres ${userStatus(u.id)}" style="position:static;border:0"></i>${t(userStatus(u.id))}</span></div>
        <div class="row" style="justify-content:center;margin:22px 0 4px">
          <button class="btn btn-primary" id="cc-chat">${icon('message-square', 18)} ${t('message')}</button>
          <button class="btn btn-ghost" id="cc-audio">${icon('phone', 18)} ${t('audioCall')}</button>
          <button class="btn btn-ghost" id="cc-video">${icon('video', 18)} ${t('videoCall')}</button>
          <button class="btn btn-ghost" id="cc-meet">${icon('calendar-plus', 18)}</button></div></div>
      <table class="tbl"><tr><td class="muted" style="width:160px">${icon('mail', 16)}</td><td class="ltr" style="text-align:start">${esc(u.email || '—')}</td></tr>
        <tr><td class="muted">${t('department')}</td><td>${esc(u.department || '—')}</td></tr><tr><td class="muted">${t('jobTitle')}</td><td>${esc(u.title || '—')}</td></tr>
        <tr><td class="muted">${icon('phone', 16)}</td><td class="ltr" style="text-align:start">${esc(u.phone || '—')}</td></tr></table></div></div></div>`;
  $('#cc-chat').onclick = () => openDirect(u.id);
  $('#cc-audio').onclick = () => startCall([u.id], false);
  $('#cc-video').onclick = () => startCall([u.id], true);
  $('#cc-meet').onclick = () => meetingForm(null, [u.id]);
}

// ================================================================= MEETINGS
async function viewMeetings(root) {
  if (!S.weekStart) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 1) % 7)); S.weekStart = d; } // week starts Saturday
  if (!S.calMonth) { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); S.calMonth = d; }
  root.innerHTML = `<div class="page"><div class="page-inner">
    <div class="page-head"><div><h2>${t('meetings')}</h2><div class="muted">${fmtDate(new Date(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div></div>
      <div class="row wrap"><div class="tabs"><button class="tab ${S.meetingMode === 'list' ? 'active' : ''}" data-mode="list">${icon('list', 16)} ${t('list')}</button><button class="tab ${S.meetingMode === 'week' ? 'active' : ''}" data-mode="week">${icon('calendar-days', 16)} ${t('week')}</button>${S.cfg.features?.recording !== false ? `<button class="tab ${S.meetingMode === 'rec' ? 'active' : ''}" data-mode="rec">${icon('film', 16)} ${t('recordings')}</button>` : ''}</div>
      <button class="btn btn-ghost" id="m-join">${icon('log-in', 18, 'flip-rtl')} ${t('joinById')}</button><button class="btn btn-primary" id="m-new">${icon('calendar-plus', 18)} ${t('schedule')}</button></div></div>
    <div class="grid" style="grid-template-columns:minmax(0,1fr) 300px;align-items:start">
      <div id="m-main"><p class="muted">…</p></div>
      <div class="col" style="gap:18px"><div class="card card-body cal" id="m-cal"></div>
        <div class="card"><div class="card-body"><div class="row"><div class="kpi-ic" style="width:40px;height:40px;border-radius:11px;display:grid;place-items:center;background:var(--accent-50);color:var(--accent)">${icon('mail', 20)}</div><div class="grow" style="font-size:12.5px;color:var(--muted)">${t('sendInvites')}</div></div></div></div></div>
    </div></div></div>`;
  $$('[data-mode]').forEach((b) => (b.onclick = () => { S.meetingMode = b.dataset.mode; localStorage.setItem('om.meetingMode', S.meetingMode); renderView(); }));
  $('#m-new').onclick = () => meetingForm(); $('#m-join').onclick = joinByIdDialog;
  const [upcoming, past] = await Promise.all([api('/meetings?scope=upcoming').catch(() => []), api('/meetings?scope=past').catch(() => [])]);
  S.meetCache = [...upcoming, ...past];
  if (!$('#m-main')) return;
  renderCal();
  if (S.meetingMode === 'rec') renderRecordings(); else if (S.meetingMode === 'week') renderWeek(); else renderMeetingList(S.meetingScope === 'past' ? past : upcoming);
}
const fmtDur = (sec) => { sec = Math.round(sec || 0); const hh = Math.floor(sec / 3600); return `${hh ? hh + ':' : ''}${String(Math.floor(sec / 60) % 60).padStart(hh ? 2 : 1, '0')}:${String(sec % 60).padStart(2, '0')}`; };
async function renderRecordings() {
  const box = $('#m-main'); if (!box) return;
  const list = await api('/recordings').catch(() => []);
  if (!$('#m-main')) return;
  if (!list.length) { box.innerHTML = `<div class="card"><div class="empty" style="padding:56px"><div><div class="art">${icon('film', 40)}</div><h3>${t('noRecordings')}</h3><p>${t('recordingsHint')}</p></div></div></div>`; return; }
  box.innerHTML = `<div class="card">${list.map((r) => `<div class="rec-card">
    <div class="rec-thumb">${icon(r.status === 'recording' ? 'record' : 'play', 22)}<b>${fmtDur(r.durationSec)}</b></div>
    <div class="grow" style="min-width:0"><div class="ellipsis" style="font-weight:700" dir="auto">${esc(r.title)}</div>
      <div class="muted" style="font-size:12.5px">${fmtDay(r.createdAt)} · <span class="ltr">${fmtTime(r.createdAt)}</span> · ${esc(r.owner)} · ${fmtSize(r.size || 1)}</div></div>
    ${r.status === 'recording' ? `<span class="chip danger">${t('recordingInProgress')}</span>` : `<button class="icon-btn" data-play="${r.id}" title="${t('play')}">${icon('play', 18)}</button>
      <a class="icon-btn" href="/api/recordings/${r.id}/download" download title="${t('download')}">${icon('download', 18)}</a>`}
    ${r.ownerId === S.me.id || S.me.role === 'admin' ? `<button class="icon-btn" data-del="${r.id}" title="${t('delete')}" style="color:var(--danger)">${icon('trash-2', 18)}</button>` : ''}</div>`).join('')}</div>`;
  $$('[data-play]', box).forEach((b) => (b.onclick = () => { const r = list.find((x) => x.id === b.dataset.play);
    modal({ title: r.title, wide: true, body: `<video src="/api/recordings/${r.id}/download?inline=1" controls autoplay style="width:100%;border-radius:12px;background:#000;max-height:70vh"></video>`,
      foot: `<a class="btn btn-primary" href="/api/recordings/${r.id}/download" download>${icon('download', 16)} ${t('download')}</a>` }); }));
  $$('[data-del]', box).forEach((b) => (b.onclick = async () => { if (!(await confirmBox(t('deleteRecordingConfirm'), { danger: true }))) return; await api(`/recordings/${b.dataset.del}`, { method: 'DELETE' }).catch(() => toast(t('err_generic'), 'err')); renderRecordings(); }));
}
function renderCal() {
  const box = $('#m-cal'); if (!box) return;
  const m = S.calMonth; const start = new Date(m); start.setDate(1 - ((m.getDay() + 1) % 7));
  const days = new Set(S.meetCache.filter((x) => x.status === 'scheduled').map((x) => new Date(x.startAt).toDateString()));
  const sel = S.selDay ? S.selDay.toDateString() : null;
  const dow = []; for (let i = 0; i < 7; i++) { const d = new Date(start); d.setDate(start.getDate() + i); dow.push(new Intl.DateTimeFormat(locale(), { weekday: 'narrow' }).format(d)); }
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    cells += `<button class="d ${d.getMonth() !== m.getMonth() ? 'out' : ''} ${d.toDateString() === new Date().toDateString() ? 'today' : ''} ${d.toDateString() === sel ? 'sel' : ''} ${days.has(d.toDateString()) ? 'has' : ''}" data-d="${d.toISOString()}">${d.getDate()}</button>`;
  }
  box.innerHTML = `<div class="cal-head"><button class="icon-btn" id="cal-p">${icon('chevron-right', 18, 'flip-rtl')}</button><span>${new Intl.DateTimeFormat(locale(), { month: 'long', year: 'numeric' }).format(m)}</span><button class="icon-btn" id="cal-n">${icon('chevron-left', 18, 'flip-rtl')}</button></div>
    <div class="cal-grid">${dow.map((x) => `<div class="dow">${x}</div>`).join('')}${cells}</div>`;
  // in LTR the "previous" arrow should point left
  if (document.dir !== 'rtl') { $('#cal-p').innerHTML = icon('chevron-left', 18); $('#cal-n').innerHTML = icon('chevron-right', 18); }
  $('#cal-p').onclick = () => { S.calMonth = new Date(m.getFullYear(), m.getMonth() - 1, 1); renderCal(); };
  $('#cal-n').onclick = () => { S.calMonth = new Date(m.getFullYear(), m.getMonth() + 1, 1); renderCal(); };
  $$('.cal-grid .d').forEach((b) => (b.onclick = () => {
    const d = new Date(b.dataset.d); S.selDay = d;
    const ws = new Date(d); ws.setDate(d.getDate() - ((d.getDay() + 1) % 7)); ws.setHours(0, 0, 0, 0); S.weekStart = ws;
    renderCal();
    if (S.meetingMode === 'rec') { S.meetingMode = 'list'; renderView(); return; } if (S.meetingMode === 'week') renderWeek(); else renderMeetingList(S.meetCache.filter((x) => new Date(x.startAt).toDateString() === d.toDateString()), true);
  }));
}
function renderMeetingList(list, dayFilter) {
  const box = $('#m-main'); if (!box) return;
  box.innerHTML = `<div class="row between" style="margin-bottom:14px">${dayFilter ? `<div class="row"><b>${fmtDate(S.selDay)}</b><button class="btn btn-ghost btn-sm" id="clr">${icon('x', 14)}</button></div>` : `<div class="tabs"><button class="tab ${S.meetingScope === 'upcoming' ? 'active' : ''}" data-scope="upcoming">${t('upcoming')}</button><button class="tab ${S.meetingScope === 'past' ? 'active' : ''}" data-scope="past">${t('past')}</button></div>`}
    <button class="icon-btn" id="m-refresh">${icon('refresh-cw', 18)}</button></div><div id="m-list"></div>`;
  $$('[data-scope]', box).forEach((b) => (b.onclick = () => { S.meetingScope = b.dataset.scope; renderView(); }));
  if ($('#clr')) $('#clr').onclick = () => { S.selDay = null; renderView(); };
  $('#m-refresh').onclick = () => renderView();
  const lb = $('#m-list');
  if (!list.length) { lb.innerHTML = `<div class="card"><div class="empty" style="padding:56px"><div><div class="art">${icon('calendar', 40)}</div><h3>${t('noMeetings')}</h3><p>${t('scheduleDesc')}</p><button class="btn btn-primary" id="e-new">${icon('calendar-plus', 18)} ${t('schedule')}</button></div></div></div>`; $('#e-new').onclick = () => meetingForm(); return; }
  const groups = new Map();
  for (const m of list) { const k = new Date(m.startAt).toDateString(); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  lb.innerHTML = [...groups.values()].map((ms) => `<div class="day-group"><h5>${fmtDay(ms[0].startAt)} · ${fmtDate(ms[0].startAt)}</h5>${ms.map(meetingCard).join('')}</div>`).join('');
  wireMeetingActions(lb, list);
}
function wireMeetingActions(box, list) {
  $$('[data-join]', box).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); joinMeeting(b.dataset.join); }));
  $$('[data-copy]', box).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); navigator.clipboard.writeText(b.dataset.copy).then(() => toast(t('copied'), 'ok')); }));
  $$('[data-edit]', box).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); meetingForm(list.find((m) => m.code === b.dataset.edit)); }));
  $$('[data-cancel]', box).forEach((b) => (b.onclick = async (e) => { e.stopPropagation(); if (!(await confirmBox(t('confirmCancel'), { danger: true, okText: t('cancelMeeting') }))) return; await api(`/meetings/${b.dataset.cancel}`, { method: 'DELETE' }); toast(t('cancelled'), 'ok'); renderView(); }));
}
function renderWeek() {
  const box = $('#m-main'); if (!box) return;
  const ws = S.weekStart; const H0 = 7; const H1 = 20; const HH = 52;
  const days = []; for (let i = 0; i < 7; i++) { const d = new Date(ws); d.setDate(ws.getDate() + i); days.push(d); }
  const we = new Date(ws); we.setDate(ws.getDate() + 7);
  const evs = S.meetCache.filter((m) => m.status === 'scheduled' && new Date(m.startAt) >= ws && new Date(m.startAt) < we);
  const hours = []; for (let hr = H0; hr < H1; hr++) hours.push(hr);
  box.innerHTML = `<div class="row between" style="margin-bottom:14px"><div class="row"><button class="btn btn-ghost btn-sm" id="w-prev">${icon(document.dir === 'rtl' ? 'chevron-right' : 'chevron-left', 16)}</button><button class="btn btn-ghost btn-sm" id="w-today">${t('today')}</button><button class="btn btn-ghost btn-sm" id="w-next">${icon(document.dir === 'rtl' ? 'chevron-left' : 'chevron-right', 16)}</button>
    <b style="margin-inline-start:6px">${fmtDate(days[0], { day: 'numeric', month: 'short' })} – ${fmtDate(days[6], { day: 'numeric', month: 'short', year: 'numeric' })}</b></div></div>
    <div class="week"><div class="wh"></div>${days.map((d) => `<div class="wh ${d.toDateString() === new Date().toDateString() ? 'today' : ''}">${new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(d)}<b>${d.getDate()}</b></div>`).join('')}
      <div class="hours">${hours.map((hr) => `<div class="hr ltr">${String(hr).padStart(2, '0')}:00</div>`).join('')}</div>
      ${days.map((d, i) => `<div class="dcol" data-col="${i}">${hours.map((hr) => `<div class="slot" data-h="${hr}"></div>`).join('')}</div>`).join('')}</div>`;
  days.forEach((d, i) => {
    const col = $(`[data-col="${i}"]`, box);
    for (const m of evs.filter((x) => new Date(x.startAt).toDateString() === d.toDateString())) {
      const s = new Date(m.startAt); const e = new Date(m.endAt);
      const top = Math.max(0, (s.getHours() + s.getMinutes() / 60 - H0) * HH); const ht = Math.max(22, ((e - s) / 3600e3) * HH - 3);
      const ev = h(`<div class="ev" style="top:${top}px;height:${ht}px"><b class="ellipsis">${esc(m.title)}</b><span class="ltr">${fmtTime(m.startAt)}</span></div>`);
      ev.onclick = () => meetingDetails(m); col.append(ev);
    }
    if (d.toDateString() === new Date().toDateString()) { const n = new Date(); const y = (n.getHours() + n.getMinutes() / 60 - H0) * HH; if (y > 0 && y < (H1 - H0) * HH) col.append(h(`<div class="now-line" style="top:${y}px"></div>`)); }
    $$('.slot', col).forEach((sl) => (sl.ondblclick = () => { const st = new Date(d); st.setHours(Number(sl.dataset.h), 0, 0, 0); meetingForm(null, [], st); }));
  });
  $('#w-prev').onclick = () => { S.weekStart = new Date(ws.getTime() - 7 * 864e5); renderWeek(); };
  $('#w-next').onclick = () => { S.weekStart = new Date(ws.getTime() + 7 * 864e5); renderWeek(); };
  $('#w-today').onclick = () => { S.weekStart = null; S.selDay = null; renderView(); };
}
function meetingDetails(m) {
  const md = modal({ title: m.title, body: `<div class="col" style="gap:12px">
      <div class="row">${icon('calendar', 18)}<span>${fmtDate(m.startAt)} · <span class="ltr">${fmtTime(m.startAt)} – ${fmtTime(m.endAt)}</span></span></div>
      <div class="row">${icon('lock', 18)}<span class="mono ltr">${esc(m.code)}</span></div>
      <div class="row">${icon('link', 18)}<a class="ltr ellipsis" href="${esc(m.joinUrl)}" target="_blank">${esc(m.joinUrl)}</a></div>
      <div class="row">${icon('users-round', 18)}<span>${t('organizer')}: ${esc(m.organizer.displayName)}</span></div>
      ${m.description ? `<div class="card card-body" style="white-space:pre-line" dir="auto">${esc(m.description)}</div>` : ''}
      <div class="tokens">${m.participants.map((p) => `<span class="token${p.cohost ? ' cohost' : ''}">${avatar(p.name, { size: 22 })}${esc(p.name)}${p.cohost ? ` <small>· ${t('cohost')}</small>` : ''}</span>`).join('')}</div></div>`,
    foot: `${m.canEdit ? `<button class="btn btn-danger-soft" data-cancel="${esc(m.code)}">${icon('trash-2', 16)} ${t('cancelMeeting')}</button><button class="btn btn-ghost" data-edit="${esc(m.code)}">${icon('pencil', 16)} ${t('edit')}</button>` : ''}<button class="btn btn-ghost" data-copy="${esc(m.joinUrl)}">${icon('copy', 16)} ${t('copyLink')}</button><button class="btn btn-primary" data-join="${esc(m.code)}">${icon('video', 16)} ${t('join')}</button>` });
  wireMeetingActions(md.el, [m]);
  $$('button[data-join],button[data-edit],button[data-cancel]', md.el).forEach((b) => b.addEventListener('click', md.close));
}
function meetingCard(m) {
  const now = Date.now(); const st = new Date(m.startAt).getTime(); const en = new Date(m.endAt).getTime();
  const live = now >= st - 5 * 60e3 && now <= en && m.status === 'scheduled';
  const soon = !live && st - now > 0 && st - now < 60 * 60e3;
  const faces = [{ displayName: m.organizer.displayName, id: m.organizer.id }, ...m.participants.map((p) => ({ displayName: p.name, id: p.userId || p.email }))];
  return `<div class="meeting-card ${live ? 'live' : ''}">
    <div class="when"><b class="ltr">${fmtTime(m.startAt)}</b><span class="ltr">${fmtTime(m.endAt)}</span></div>
    <div class="grow" style="min-width:0"><h4><span class="ellipsis">${esc(m.title)}</span>${live ? `<span class="chip live">${t('live')}</span>` : soon ? `<span class="chip warn">${t('startsIn', { n: Math.round((st - now) / 60e3) })}</span>` : ''}${m.status === 'cancelled' ? `<span class="chip danger">${t('cancelled')}</span>` : ''}</h4>
      <div class="info"><span>${icon('users-round', 14)} ${esc(m.organizer.id === S.me.id ? t('you') : m.organizer.displayName)}</span><span class="ltr mono">${icon('lock', 14)} ${esc(m.code)}</span>${m.allowGuests ? `<span>${icon('globe', 14)} ${t('guest')}</span>` : ''}</div></div>
    <div class="faces">${faces.slice(0, 4).map((f) => avatar(f.displayName, { size: 30, key: f.id })).join('')}${faces.length > 4 ? `<div class="avatar" style="--s:30px;background:#98A2B3">+${faces.length - 4}</div>` : ''}</div>
    <div class="row" style="gap:2px">
      ${m.status === 'scheduled' && en > now ? `<button class="btn ${live ? 'btn-primary' : 'btn-soft'} btn-sm" data-join="${esc(m.code)}">${icon('video', 16)} ${t('join')}</button>` : ''}
      <button class="icon-btn" data-copy="${esc(m.joinUrl)}" title="${t('copyLink')}">${icon('copy', 18)}</button>
      ${m.canEdit && m.status === 'scheduled' && en > now ? `<button class="icon-btn" data-edit="${esc(m.code)}" title="${t('edit')}">${icon('pencil', 18)}</button><button class="icon-btn" data-cancel="${esc(m.code)}" title="${t('cancelMeeting')}">${icon('trash-2', 18)}</button>` : ''}
    </div></div>`;
}
function meetingForm(existing, presetIds = [], presetStart) {
  const start = existing ? new Date(existing.startAt) : presetStart ? new Date(presetStart) : (() => { const d = new Date(Date.now() + 60 * 60e3); d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0); return d; })();
  const dur = existing ? Math.round((new Date(existing.endAt) - start) / 60e3) : (S.cfg.meetings?.defaultDurationMinutes || 60);
  const pad = (n) => String(n).padStart(2, '0');
  const dateVal = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  const timeVal = `${pad(start.getHours())}:${pad(start.getMinutes())}`;
  const chosen = new Map((existing?.participants || []).filter((p) => p.userId).map((p) => [p.userId, S.usersById.get(p.userId) || { id: p.userId, displayName: p.name }]));
  presetIds.forEach((id) => { const u = S.usersById.get(id); if (u) chosen.set(id, u); });
  const cohosts = new Set((existing?.participants || []).filter((p) => p.userId && p.cohost).map((p) => p.userId));
  const ext = (existing?.participants || []).filter((p) => !p.userId).map((p) => p.email).join(', ');
  const durs = [[15, 'min15'], [30, 'min30'], [45, 'min45'], [60, 'h1'], [90, 'h15'], [120, 'h2'], [180, 'h3']];
  const m = modal({ title: existing ? t('edit') : t('schedule'), wide: true,
    body: `<div class="field"><label>${t('title')} *</label><input class="input" id="mf-title" maxlength="200" value="${esc(existing?.title || '')}"></div>
      <div class="grid-3"><div class="field"><label>${t('date')}</label><input class="input" type="date" id="mf-date" value="${dateVal}"></div>
        <div class="field"><label>${t('startTime')}</label><input class="input" type="time" id="mf-time" value="${timeVal}" step="300"></div>
        <div class="field"><label>${t('duration')}</label><select class="input" id="mf-dur">${durs.map(([v, k]) => `<option value="${v}" ${v === dur ? 'selected' : ''}>${t(k)}</option>`).join('')}${durs.some(([v]) => v === dur) ? '' : `<option value="${dur}" selected>${dur} ${t('minutes')}</option>`}</select></div></div>
      <div class="field picker"><label>${t('participants')}</label><div class="input-icon">${icon('user-plus', 18)}<input class="input" id="mf-q" placeholder="${t('addParticipants')}"></div><div class="picker-results hidden" id="mf-res"></div><div class="tokens" id="mf-tok"></div><span class="muted" style="font-size:12px;display:flex;gap:6px;align-items:center;margin-top:8px">${icon('shield-check', 14)} ${t('cohostHint')}</span></div>
      <div class="field"><label>${t('externalEmails')}</label><input class="input ltr" id="mf-ext" placeholder="name@example.com, …" value="${esc(ext)}"><span class="muted" style="font-size:12px">${t('externalHint')}</span></div>
      <div class="field"><label>${t('description')}</label><textarea class="input" id="mf-desc" maxlength="5000">${esc(existing?.description || '')}</textarea></div>
      <label class="check"><input type="checkbox" id="mf-guests" ${(existing ? existing.allowGuests : S.cfg.meetings?.allowGuestsByDefault) ? 'checked' : ''}> ${t('allowGuests')}</label>
      <div class="alert" style="background:var(--brand-50);color:var(--brand);margin:14px 0 0">${icon('mail', 16)} ${t('sendInvites')}</div>`,
    foot: `<button class="btn btn-ghost" data-close>${t('cancel')}</button><button class="btn btn-primary" id="mf-save">${icon('send', 16)} ${existing ? t('save') : t('schedule')}</button>` });
  const q = $('#mf-q', m.el); const res = $('#mf-res', m.el);
  const paint = () => {
    $('#mf-tok', m.el).innerHTML = [...chosen.values()].map((u) => `<span class="token${cohosts.has(u.id) ? ' cohost' : ''}"><button type="button" class="co-btn" data-co="${u.id}" title="${t('cohost')}" aria-pressed="${cohosts.has(u.id)}">${icon('shield-check', 13)}</button>${esc(u.displayName)}${cohosts.has(u.id) ? ` <small>· ${t('cohost')}</small>` : ''}<button type="button" data-rm="${u.id}">${icon('x', 12)}</button></span>`).join('');
    $$('[data-rm]', m.el).forEach((b) => (b.onclick = () => { chosen.delete(Number(b.dataset.rm)); cohosts.delete(Number(b.dataset.rm)); paint(); }));
    $$('[data-co]', m.el).forEach((b) => (b.onclick = () => { const id = Number(b.dataset.co); cohosts.has(id) ? cohosts.delete(id) : cohosts.add(id); paint(); }));
  };
  paint();
  q.oninput = () => {
    const s = q.value.trim().toLowerCase();
    const list = S.users.filter((u) => u.id !== S.me.id && !chosen.has(u.id) && `${u.displayName} ${u.department || ''} ${u.email || ''}`.toLowerCase().includes(s)).slice(0, 30);
    res.innerHTML = list.map((u) => personRow(u)).join(''); res.classList.toggle('hidden', !s || !list.length);
    $$('[data-uid]', res).forEach((r) => (r.onclick = () => { const u = S.usersById.get(Number(r.dataset.uid)); chosen.set(u.id, u); q.value = ''; res.classList.add('hidden'); paint(); q.focus(); }));
  };
  $('#mf-title', m.el).focus();
  $('#mf-save', m.el).onclick = async () => {
    const title = $('#mf-title', m.el).value.trim();
    const st = new Date(`${$('#mf-date', m.el).value}T${$('#mf-time', m.el).value}`);
    if (!title || isNaN(st)) return toast(t('invalid'), 'err');
    const body = { title, description: $('#mf-desc', m.el).value, startAt: st.toISOString(), endAt: new Date(st.getTime() + Number($('#mf-dur', m.el).value) * 60e3).toISOString(),
      participantIds: [...chosen.keys()], cohostIds: [...cohosts].filter((id) => chosen.has(id)), externalEmails: $('#mf-ext', m.el).value.split(/[,;\s]+/).filter(Boolean), allowGuests: $('#mf-guests', m.el).checked };
    const btn = $('#mf-save', m.el); btn.disabled = true;
    try {
      if (existing) await api(`/meetings/${existing.code}`, { method: 'PATCH', body }); else await api('/meetings', { method: 'POST', body });
      m.close(); toast(existing ? t('updated') : t('scheduled'), 'ok'); S.meetingScope = 'upcoming'; renderView();
    } catch (e) { btn.disabled = false; toast(e.message === 'validation' ? t('invalid') : t('err_generic'), 'err'); }
  };
}

// ================================================================= CALL HISTORY
async function viewCalls(root) {
  root.innerHTML = `<div class="page"><div class="page-inner" style="max-width:1000px">
    <div class="page-head"><div><h2>${t('calls')}</h2><div class="muted">${t('callDesc')}</div></div>
      <div class="tabs" id="cl-tabs"><button class="tab active" data-f="all">${t('all')}</button><button class="tab" data-f="missed">${icon('phone-missed', 15)} ${t('missed')}</button></div></div>
    <div class="card" id="cl"><p class="muted" style="padding:18px">…</p></div></div></div>`;
  const list = await api('/calls').catch(() => []);
  const box = $('#cl'); if (!box) return;
  const isMissed = (c) => !c.outgoing && (c.status === 'missed' || c.status === 'cancelled');
  const paint = (f) => {
    const rows = f === 'missed' ? list.filter(isMissed) : list;
    if (!rows.length) { box.innerHTML = `<div class="empty" style="padding:56px"><div><div class="art">${icon('phone', 40)}</div><h3>${t('noCalls')}</h3></div></div>`; return; }
    box.innerHTML = `<div class="table-wrap"><table class="tbl"><thead><tr><th style="width:44px"></th><th>${t('name')}</th><th>${t('status')}</th><th>${t('date')}</th><th></th></tr></thead><tbody>${rows.map((c) => {
      const missed = isMissed(c);
      const dur = c.answeredAt && c.endedAt ? Math.max(1, Math.round((new Date(c.endedAt) - new Date(c.answeredAt)) / 60e3)) + ' ' + t('minutes') : '—';
      return `<tr><td style="color:${missed ? 'var(--danger)' : c.outgoing ? 'var(--brand)' : 'var(--ok)'}">${icon(missed ? 'phone-missed' : c.outgoing ? 'phone-outgoing' : 'phone-incoming', 18)}</td>
        <td><div class="row">${avatar(c.peerName || '?', { size: 34, status: userStatus(c.peerId), key: c.peerId })}<div><b style="${missed ? 'color:var(--danger)' : ''}">${esc(c.peerName || '')}</b><div class="muted" style="font-size:12px">${c.outgoing ? t('outgoing') : t('incoming')} · ${c.video ? t('videoCall') : t('audioCall')}</div></div></div></td>
        <td><span class="chip ${missed ? 'danger' : c.status === 'answered' || c.status === 'ended' ? 'ok' : ''}">${t(c.status)}</span> <span class="muted" style="font-size:12px">${dur}</span></td>
        <td class="muted">${fmtDay(c.startedAt)} · <span class="ltr">${fmtTime(c.startedAt)}</span></td>
        <td style="text-align:end;white-space:nowrap"><button class="icon-btn" data-call="${c.peerId}" data-v="0" title="${t('audioCall')}">${icon('phone', 18)}</button><button class="icon-btn" data-call="${c.peerId}" data-v="1" title="${t('videoCall')}">${icon('video', 18)}</button><button class="icon-btn" data-msg="${c.peerId}" title="${t('message')}">${icon('message-square', 18)}</button></td></tr>`;
    }).join('')}</tbody></table></div>`;
    $$('[data-call]', box).forEach((b) => (b.onclick = () => startCall([Number(b.dataset.call)], b.dataset.v === '1')));
    $$('[data-msg]', box).forEach((b) => (b.onclick = () => openDirect(Number(b.dataset.msg))));
  };
  $$('#cl-tabs .tab').forEach((b) => (b.onclick = () => { $$('#cl-tabs .tab').forEach((x) => x.classList.toggle('active', x === b)); paint(b.dataset.f); }));
  paint('all');
}

// ================================================================= SETTINGS
function viewSettings(root) {
  const local = S.me.source === 'local';
  const minPw = S.cfg.minPasswordLength || 8;
  root.innerHTML = `<div class="page"><div class="page-inner" style="max-width:900px">
    <div class="card" style="overflow:hidden;margin-bottom:18px"><div style="height:96px;background:var(--grad)"></div>
      <div class="card-body row" style="margin-top:-44px;align-items:flex-end;gap:18px">
        <div style="border:4px solid #fff;border-radius:50%">${avatar(S.me.displayName, { size: 84, key: S.me.id })}</div>
        <div class="grow"><h2 style="margin:0">${esc(S.me.displayName)}</h2><div class="muted">${esc([S.me.title, S.me.department].filter(Boolean).join(' · ') || S.me.username)}</div></div>
        <span class="chip">${icon(S.me.source === 'ldap' ? 'building-2' : 'user-check', 14)} ${S.me.source === 'ldap' ? t('ldap') : t('local')}</span>
        ${S.me.role === 'admin' ? `<span class="chip ok">${icon('shield-check', 14)} ${t('admin')}</span>` : ''}</div>
      <div class="card-body" style="border-top:1px solid var(--line-2)"><div class="grid g-3">
        <div><div class="muted" style="font-size:12px">${t('username')}</div><div class="ltr" style="text-align:start;font-weight:600">${esc(S.me.username)}</div></div>
        <div><div class="muted" style="font-size:12px">${t('email')}</div><div class="ltr ellipsis" style="text-align:start;font-weight:600">${esc(S.me.email || '—')}</div></div>
        <div><div class="muted" style="font-size:12px">${t('department')}</div><div style="font-weight:600">${esc(S.me.department || '—')}</div></div></div></div></div>
    <div class="card" style="margin-bottom:18px"><div class="card-head"><h3>${t('preferences')}</h3></div><div class="card-body" style="padding-top:0;padding-bottom:0">
      <div class="setting-row"><div><div class="t">${t('language')}</div><div class="d">العربية / English</div></div><div class="tabs" id="st-lang"><button class="tab ${getLang() === 'ar' ? 'active' : ''}" data-l="ar">العربية</button><button class="tab ${getLang() === 'en' ? 'active' : ''}" data-l="en">English</button></div></div>
      <div class="setting-row"><div><div class="t">${t('status')}</div><div class="d">${t('statusHint')}</div></div><select class="input" id="st-status" style="width:200px">${['online', 'busy', 'away', 'dnd'].map((s) => `<option value="${s}" ${S.myStatus === s ? 'selected' : ''}>${t(s)}</option>`).join('')}</select></div>
      <div class="setting-row"><div><div class="t">${t('desktopNotifications')}</div><div class="d">${t('desktopNotificationsHint')}</div></div><button class="btn btn-soft btn-sm" id="st-notif">${'Notification' in window && Notification.permission === 'granted' ? icon('check', 16) + ' ' + t('enabled') : t('enable')}</button></div>
      ${S.cfg.clientDownload ? `<div class="setting-row"><div><div class="t">${t('downloadApp')}</div><div class="d">Windows 10 / 11</div></div><a class="btn btn-soft btn-sm" href="/downloads/OpenMeet-Setup.exe" download>${icon('download', 16)} ${t('download')}</a></div>` : ''}
      <div class="setting-row"><div><div class="t">${t('testDevices')}</div><div class="d">${t('testDevicesHint')}</div></div><button class="btn btn-soft btn-sm" id="st-dev">${icon('video', 16)} ${t('test')}</button></div>
    </div></div>
    ${local ? `<div class="card" style="margin-bottom:18px"><div class="card-head"><h3>${t('changePassword')}</h3></div><form class="card-body" id="pw-form"><div class="grid g-3">
      <div class="field"><label>${t('currentPassword')}</label><input class="input" type="password" id="pw-cur" autocomplete="current-password" required></div>
      <div class="field"><label>${t('newPassword')}</label><input class="input" type="password" id="pw-new" minlength="${minPw}" autocomplete="new-password" required></div>
      <div class="field"><label>${t('confirmPassword')}</label><input class="input" type="password" id="pw-new2" minlength="${minPw}" autocomplete="new-password" required></div></div>
      <div class="row between"><span class="muted" style="font-size:12.5px">${t('minChars', { n: minPw })}</span><button class="btn btn-primary">${icon('lock-keyhole', 16)} ${t('save')}</button></div></form></div>`
    : `<div class="alert alert-info" style="margin-bottom:18px">${icon('building-2', 16)}<span>${t('adPasswordHint')}</span></div>`}
    <button class="btn btn-danger-soft" id="logout">${icon('log-out', 18, 'flip-rtl')} ${t('signOut')}</button></div></div>`;
  $$('#st-lang .tab').forEach((b) => (b.onclick = () => { setLang(b.dataset.l); api('/me', { method: 'PATCH', body: { language: b.dataset.l } }).catch(() => {}); renderShell(); }));
  $('#st-status').onchange = (e) => { S.myStatus = e.target.value; send('presence:set', S.myStatus); renderShell(); };
  $('#st-notif').onclick = () => 'Notification' in window && Notification.requestPermission().then(() => renderView());
  $('#st-dev').onclick = () => call.deviceTest ? call.deviceTest() : joinByIdDialog();
  if (local) $('#pw-form').onsubmit = async (e) => {
    e.preventDefault();
    if ($('#pw-new').value !== $('#pw-new2').value) return toast(t('passwordMismatch'), 'err');
    try { await api('/me/password', { method: 'POST', body: { current: $('#pw-cur').value, next: $('#pw-new').value } }); toast(t('passwordChanged'), 'ok'); e.target.reset(); }
    catch (err) { toast(err.message === 'bad_password' ? t('err_bad_password') : t('invalid'), 'err'); }
  };
  $('#logout').onclick = logout;
}

boot();
