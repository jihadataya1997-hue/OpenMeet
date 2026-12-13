// Admin console: dashboard, users, live rooms, meetings, directory, mail, configuration, logs, maintenance, audit.
import { icon } from './icons.js';
import { t, getLang, fmtTime, fmtDay, locale } from './i18n.js';
import { api, getToken } from './api.js';
import { $, $$, esc, avatar, toast, modal, confirmBox, fmtSize } from './ui.js';

const GROUPS = [
  ['overview', [['dashboard', 'layout-dashboard', 'dashboard'], ['rooms', 'radio', 'liveRooms'], ['meetings', 'calendar-days', 'allMeetings'], ['recordings', 'film', 'recordingsL']]],
  ['people', [['users', 'users', 'users']]],
  ['directory', [['ldap', 'network', 'activeDirectory'], ['smtp', 'mail', 'emailServer']]],
  ['configuration', [['general', 'sliders-horizontal', 'general'], ['security', 'shield-check', 'securityS'], ['cert', 'lock', 'certL'], ['features', 'toggle-right', 'features'], ['branding', 'palette', 'branding']]],
  ['system', [['logs', 'file-text', 'logs'], ['maintenance', 'hard-drive', 'maintenance'], ['audit', 'clipboard-list', 'audit']]],
];
let ctx; let timer = null; let settingsCache = null;
const alive = (el) => el && document.body.contains(el);
function every(ms, el, fn) { clearInterval(timer); timer = setInterval(() => (alive(el) ? fn() : clearInterval(timer)), ms); }

export function renderAdmin(root, c) {
  ctx = c; clearInterval(timer);
  const tab = GROUPS.some(([, items]) => items.some(([k]) => k === ctx.tab)) ? ctx.tab : 'dashboard';
  root.innerHTML = `<div class="admin"><nav class="admin-nav">${GROUPS.map(([g, items]) => `<div class="nav-title">${t(g)}</div>${items.map(([k, ic, label]) =>
    `<button class="nav-item ${k === tab ? 'active' : ''}" data-tab="${k}">${icon(ic, 18)}<span>${t(label)}</span></button>`).join('')}`).join('')}</nav>
    <div class="admin-body"><div class="inner" id="ad-body"></div></div></div>`;
  $$('.admin-nav [data-tab]', root).forEach((b) => (b.onclick = () => ctx.setTab(b.dataset.tab)));
  const body = $('#ad-body', root);
  TABS[tab](body);
}

const head = (title, sub, actions = '') => `<div class="page-head"><div><h2>${title}</h2>${sub ? `<div class="muted" style="margin-top:4px">${sub}</div>` : ''}</div><div class="row wrap">${actions}</div></div>`;
const fmtNum = (n) => new Intl.NumberFormat(locale()).format(n || 0);
const fmtDur = (sec) => { const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60); return getLang() === 'ar' ? `${d ? d + ' ي ' : ''}${h} س ${m} د` : `${d ? d + 'd ' : ''}${h}h ${m}m`; };
const errText = (e) => (e?.data?.message ? `${t('err_generic')} – ${e.data.message}` : t('err_generic'));
async function getSettings(force) { if (!settingsCache || force) settingsCache = await api('/admin/settings'); return settingsCache; }

// ================================================================= DASHBOARD
const SERIES = [['meetings', 'meetingsL', 'var(--brand)'], ['calls', 'callsL', 'var(--accent)'], ['messages', 'messagesL', '#12B76A'], ['logins', 'loginsL', '#F79009']];
async function tabDashboard(el) {
  el.innerHTML = head(t('dashboard'), esc(t('allMeetingsHint')), `<span class="status-pill" id="db-upd"></span><button class="btn btn-soft btn-sm" id="db-ref">${icon('refresh-cw', 16)} ${t('refresh')}</button>`) + '<div id="db"><p class="muted">…</p></div>';
  const paint = async () => {
    let d; try { d = await api('/admin/dashboard'); } catch (e) { $('#db', el).innerHTML = `<div class="alert alert-error">${icon('circle-alert', 16)}<span>${esc(errText(e))}</span></div>`; return; }
    if (!alive(el)) return;
    const k = d.kpi;
    const kpi = (ic, val, label, sub, tone = 'brand') => `<div class="card kpi"><div class="k-top"><div class="k-ic" style="${tone === 'brand' ? '' : `background:color-mix(in srgb, ${tone} 12%, #fff);color:${tone}`}">${icon(ic, 20)}</div>${sub ? `<span class="trend" style="${tone === 'var(--danger)' ? 'background:var(--danger-50);color:var(--danger)' : ''}">${sub}</span>` : ''}</div><b>${fmtNum(val)}</b><span>${label}</span></div>`;
    $('#db', el).innerHTML = `
      <div class="grid g-4" style="margin-bottom:18px">
        ${kpi('users', k.users, t('users'), `${fmtNum(k.adUsers)} AD`)}
        ${kpi('wifi', k.online, t('online_'), k.users ? Math.round((k.online / k.users) * 100) + '%' : '', '#12B76A')}
        ${kpi('radio', k.inMeetings, t('inMeetingsNow'), `${fmtNum(k.activeRooms)} ${t('liveRooms')}`, 'var(--accent)')}
        ${kpi('calendar-days', k.meetingsToday, t('meetingsToday'), `${fmtNum(k.upcoming)} ${t('upcomingMeetings')}`, '#7A5AF8')}
      </div>
      <div class="grid g-4" style="margin-bottom:18px">
        ${kpi('phone', k.callsToday, t('callsToday'), '', '#0E9384')}
        ${kpi('message-square', k.messagesToday, t('messagesToday'), '', '#2E90FA')}
        ${kpi('calendar-clock', k.upcoming, t('upcomingMeetings'), '', '#F79009')}
        ${kpi('lock-keyhole', k.failedLogins24h, t('failedLogins'), k.failedLogins24h ? '!' : '', k.failedLogins24h ? 'var(--danger)' : '#667085')}
      </div>
      <div class="grid g-main" style="margin-bottom:18px">
        <div class="card"><div class="card-head"><h3>${t('activity14')}</h3><div class="legend">${SERIES.map(([, l, c]) => `<span><i style="background:${c}"></i>${t(l)}</span>`).join('')}</div></div><div class="card-body">${lineChart(d.series)}</div></div>
        <div class="card"><div class="card-head"><h3>${t('systemHealth')}</h3></div><div class="card-body" style="padding-top:4px;padding-bottom:4px">${healthRows(d.health)}</div></div>
      </div>
      <div class="grid g-2">
        <div class="card"><div class="card-head"><h3>${t('topDepts')}</h3></div><div class="card-body bars">${barList(d.topDepartments)}</div></div>
        <div class="card"><div class="card-head"><h3>${t('systemInfo')}</h3></div><div class="card-body">${sysInfo(d.system)}</div></div>
      </div>`;
    $('#db-upd', el).innerHTML = `<i style="background:var(--ok)"></i>${fmtTime(Date.now())}`;
  };
  $('#db-ref', el).onclick = paint;
  await paint();
  every(30000, el, paint);
}
function lineChart(series) {
  const W = 720; const H = 230; const L = 36; const R = 10; const T = 12; const B = 26;
  const days = series.meetings.map((p) => p.d);
  const max = Math.max(4, ...SERIES.flatMap(([k]) => series[k].map((p) => p.n)));
  const unit = Math.pow(10, Math.floor(Math.log10(Math.max(1, max / 4)))); const top = Math.ceil(max / (4 * unit)) * 4 * unit;
  const x = (i) => L + (i * (W - L - R)) / (days.length - 1); const y = (v) => T + (H - T - B) * (1 - v / top);
  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => `<line class="gl" x1="${L}" x2="${W - R}" y1="${y(top * f)}" y2="${y(top * f)}"/><text x="${L - 8}" y="${y(top * f) + 4}" text-anchor="end">${Math.round(top * f)}</text>`).join('');
  const xl = days.map((d, i) => (i % 2 === (days.length - 1) % 2 ? `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${`${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}`}</text>` : '')).join('');
  const lines = SERIES.map(([k, , c], si) => {
    const pts = series[k].map((p, i) => `${x(i).toFixed(1)},${y(p.n).toFixed(1)}`);
    const area = si === 0 ? `<path d="M${pts[0]} L${pts.join(' L')} L${x(days.length - 1)},${y(0)} L${x(0)},${y(0)} Z" fill="url(#ga)" />` : '';
    return `${area}<polyline points="${pts.join(' ')}" fill="none" stroke="${c}" stroke-width="${si === 0 ? 2.5 : 2}" stroke-linejoin="round" stroke-linecap="round"/>` +
      series[k].map((p, i) => `<circle cx="${x(i)}" cy="${y(p.n)}" r="${i === days.length - 1 ? 3.5 : 0}" fill="${c}"><title>${t(SERIES[si][1])}: ${p.n} · ${p.d}</title></circle>`).join('');
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" style="direction:ltr;height:auto"><defs><linearGradient id="ga" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--brand)" stop-opacity=".18"/><stop offset="1" stop-color="var(--brand)" stop-opacity="0"/></linearGradient></defs>${grid}${xl}${lines}</svg>`;
}
function healthRows(hh) {
  const rows = [['webServer', 'server', hh.web], ['mediaServer', 'radio', hh.media], ['ldapServer', 'network', hh.ldap], ['mailServer', 'mail', hh.smtp], ['HTTPS', 'lock-keyhole', hh.https]];
  return rows.map(([label, ic, v]) => {
    const cls = v === 'ok' || v === 'enabled' ? '' : v === 'disabled' ? 'off' : 'err';
    const txt = v === 'ok' ? t('ok_') : v === 'enabled' ? t('enabled') : v === 'disabled' ? t('notConfigured') : t('down_');
    return `<div class="health"><span class="hd ${cls}"></span><span class="muted">${icon(ic, 16)}</span><span class="grow" style="font-weight:600">${label === 'HTTPS' ? label : t(label)}</span><span class="muted" style="font-size:12.5px" title="${esc(v)}">${txt}</span></div>`;
  }).join('');
}
function barList(rows) {
  if (!rows.length) return `<p class="muted" style="text-align:center;padding:20px 0">—</p>`;
  const max = Math.max(...rows.map((r) => r.n));
  return rows.map((r) => `<div class="b"><span class="ellipsis" style="width:38%">${esc(r.dept)}</span><div class="grow"><div class="t" style="width:${Math.max(4, (r.n / max) * 100)}%"></div></div><b style="width:36px;text-align:end">${r.n}</b></div>`).join('');
}
function sysInfo(s) {
  const used = s.memTotal - s.memFree;
  const items = [['version', 'sparkles', `v${s.version}`], ['host_', 'server', s.host], ['uptime', 'timer', fmtDur(s.uptimeSec)], ['cpu', 'cpu', `${s.cpus} × · ${s.load ? s.load.toFixed(2) : '—'}`],
    ['memory', 'memory-stick', `${fmtSize(used)} / ${fmtSize(s.memTotal)} (${Math.round((used / s.memTotal) * 100)}%)`], ['database', 'database', fmtSize(s.dbSize || 1)], ['recordingsL', 'film', `${s.recordingsCount || 0} · ${fmtSize(s.recordingsSize || 1)}`], ['uploadsL', 'paperclip', fmtSize(s.uploadsSize || 1)], ['publicUrlL', 'globe', s.publicUrl]];
  return `<div class="grid g-2" style="gap:14px">${items.map(([k, ic, v]) => `<div class="row" style="align-items:flex-start"><span class="muted" style="margin-top:2px">${icon(ic, 16)}</span><div style="min-width:0"><div class="muted" style="font-size:12px">${t(k)}</div><div class="ltr ellipsis" style="font-weight:600;text-align:start" title="${esc(v)}">${esc(v)}</div></div></div>`).join('')}</div>
    <div class="muted ltr" style="font-size:11.5px;margin-top:14px;text-align:start">${esc(s.platform)} · Node ${esc(s.node)}</div>`;
}

// ================================================================= LIVE ROOMS
async function tabRooms(el) {
  el.innerHTML = head(t('liveRooms'), '', `<span class="status-pill"><i style="background:var(--ok)"></i>${t('autoRefresh')}</span><button class="btn btn-soft btn-sm" id="r-ref">${icon('refresh-cw', 16)} ${t('refresh')}</button>`) + '<div id="rooms"><p class="muted">…</p></div>';
  const paint = async () => {
    const box = $('#rooms', el); if (!box) return;
    let rooms; try { rooms = await api('/admin/rooms'); } catch (e) { box.innerHTML = `<div class="alert alert-error">${icon('circle-alert', 16)}<span>${t('mediaServer')}: ${esc(e.data?.message || e.message)}</span></div>`; return; }
    if (!rooms.length) { box.innerHTML = `<div class="card"><div class="empty" style="padding:60px"><div><div class="art">${icon('radio', 40)}</div><h3>${t('noRooms')}</h3></div></div></div>`; return; }
    box.innerHTML = rooms.map((r) => `<div class="card" style="margin-bottom:16px"><div class="card-head"><div class="row"><span class="chip live">${t('live')}</span><div><h3>${esc(r.title)}</h3><div class="sub ltr" style="text-align:start">${esc(r.code || r.name)} · ${t('since')} ${fmtTime(r.createdAt)}</div></div></div>
      <div class="row"><span class="badge soft">${r.participants.length}</span>${r.code ? `<button class="btn btn-soft btn-sm" data-join="${esc(r.code)}">${icon('log-in', 16, 'flip-rtl')} ${t('join')}</button>` : ''}<button class="btn btn-danger-soft btn-sm" data-end="${esc(r.name)}">${icon('phone-off', 16)} ${t('endRoom')}</button></div></div>
      <div class="table-wrap"><table class="tbl"><tbody>${r.participants.map((p) => `<tr><td><div class="row">${avatar(p.name || p.identity, { size: 32 })}<b>${esc(p.name || p.identity)}</b></div></td>
        <td class="muted">${t('since')} ${fmtTime(p.joinedAt)}</td>
        <td><span style="color:${p.audio ? 'var(--ok)' : 'var(--faint)'}">${icon(p.audio ? 'mic' : 'mic-off', 17)}</span> <span style="color:${p.video ? 'var(--ok)' : 'var(--faint)'}">${icon(p.video ? 'video' : 'video-off', 17)}</span> ${p.screen ? `<span class="chip">${icon('monitor-up', 14)} ${t('presentingL')}</span>` : ''}</td>
        <td style="text-align:end;white-space:nowrap"><button class="icon-btn" title="${t('mute')}" data-mute="${esc(r.name)}|${esc(p.identity)}">${icon('mic-off', 17)}</button><button class="icon-btn" title="${t('remove')}" data-kick="${esc(r.name)}|${esc(p.identity)}" style="color:var(--danger)">${icon('user-x', 17)}</button></td></tr>`).join('')}</tbody></table></div></div>`).join('');
    $$('[data-join]', box).forEach((b) => (b.onclick = () => ctx.joinMeeting(b.dataset.join)));
    $$('[data-end]', box).forEach((b) => (b.onclick = async () => { if (!(await confirmBox(t('endRoom') + '?', { danger: true, okText: t('endRoom') }))) return; await api(`/admin/rooms/${encodeURIComponent(b.dataset.end)}/end`, { method: 'POST' }).catch(() => toast(t('err_generic'), 'err')); paint(); }));
    const act = (attr, path) => $$(`[data-${attr}]`, box).forEach((b) => (b.onclick = async () => { const [room, identity] = b.dataset[attr].split('|'); await api(`/admin/rooms/${encodeURIComponent(room)}/${path}`, { method: 'POST', body: { identity } }).then(() => toast(t('done'), 'ok')).catch(() => toast(t('err_generic'), 'err')); paint(); }));
    act('mute', 'mute'); act('kick', 'kick');
  };
  $('#r-ref', el).onclick = paint;
  await paint();
  every(10000, el, paint);
}

// ================================================================= ALL MEETINGS
async function tabMeetings(el) {
  let scope = 'upcoming';
  el.innerHTML = head(t('allMeetings'), t('allMeetingsHint'), `<div class="input-icon" style="width:260px">${icon('search', 18)}<input class="input" id="am-q" placeholder="${t('search_')}"></div>
    <div class="tabs" id="am-tabs"><button class="tab active" data-s="upcoming">${t('upcoming')}</button><button class="tab" data-s="past">${t('past')}</button><button class="tab" data-s="cancelled">${t('cancelled_')}</button></div>`) + '<div class="card" id="am"></div>';
  const paint = async () => {
    const list = await api(`/admin/meetings?scope=${scope}&q=${encodeURIComponent($('#am-q', el).value)}`).catch(() => []);
    const box = $('#am', el); if (!box) return;
    if (!list.length) { box.innerHTML = `<div class="empty" style="padding:56px"><div><div class="art">${icon('calendar', 40)}</div><h3>${t('noMeetings')}</h3></div></div>`; return; }
    box.innerHTML = `<div class="table-wrap"><table class="tbl"><thead><tr><th>${t('title')}</th><th>${t('organizerL')}</th><th>${t('when')}</th><th>${t('participants')}</th><th>${t('status')}</th><th></th></tr></thead><tbody>${list.map((m) => `<tr>
      <td><b dir="auto">${esc(m.title)}</b><div class="muted ltr" style="font-size:12px;text-align:start">${esc(m.code)}${m.allowGuests ? ' · ' + t('guest') : ''}</div></td><td>${esc(m.organizer)}</td>
      <td>${fmtDay(m.startAt)} · <span class="ltr">${fmtTime(m.startAt)}–${fmtTime(m.endAt)}</span></td><td><span class="badge soft">${m.participants}</span></td>
      <td><span class="chip ${m.status === 'cancelled' ? 'danger' : 'ok'}">${t(m.status === 'cancelled' ? 'cancelled' : m.isInstant ? 'meetNow' : 'scheduled')}</span></td>
      <td style="text-align:end;white-space:nowrap">${m.status !== 'cancelled' ? `<button class="icon-btn" data-join="${esc(m.code)}" title="${t('join')}">${icon('video', 17)}</button>` : ''}
        ${scope === 'upcoming' ? `<button class="icon-btn" data-cancel="${esc(m.code)}" title="${t('cancelMeeting')}" style="color:var(--danger)">${icon('trash-2', 17)}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    $$('[data-join]', box).forEach((b) => (b.onclick = () => ctx.joinMeeting(b.dataset.join)));
    $$('[data-cancel]', box).forEach((b) => (b.onclick = async () => { if (!(await confirmBox(t('confirmCancel'), { danger: true }))) return; await api(`/meetings/${b.dataset.cancel}`, { method: 'DELETE' }).catch(() => toast(t('err_generic'), 'err')); paint(); }));
  };
  $$('#am-tabs .tab', el).forEach((b) => (b.onclick = () => { scope = b.dataset.s; $$('#am-tabs .tab', el).forEach((x) => x.classList.toggle('active', x === b)); paint(); }));
  let deb; $('#am-q', el).oninput = () => { clearTimeout(deb); deb = setTimeout(paint, 250); };
  paint();
}

// ================================================================= USERS
async function tabUsers(el) {
  let filter = 'all'; let users = [];
  el.innerHTML = head(t('users'), '', `<button class="btn btn-soft" id="u-sync">${icon('refresh-cw', 16)} ${t('syncAD')}</button><button class="btn btn-soft" id="u-imp">${icon('upload', 16)} ${t('importCsv')}</button><button class="btn btn-grad" id="u-add">${icon('user-plus', 16)} ${t('addUser')}</button>`) +
    `<div class="card"><div class="card-head"><div class="tabs" id="u-tabs">${[['all', 'all'], ['admin', 'admins'], ['ldap', 'ldap'], ['local', 'local'], ['disabled', 'disabledUsers']].map(([k, l]) => `<button class="tab ${k === 'all' ? 'active' : ''}" data-f="${k}">${t(l)} <span class="muted" data-n="${k}"></span></button>`).join('')}</div>
      <div class="input-icon" style="width:280px">${icon('search', 18)}<input class="input" id="u-q" placeholder="${t('search_')}"></div></div><div id="u-list"></div></div>`;
  const load = async () => { users = await api('/admin/users').catch(() => []); paint(); };
  const match = (u) => filter === 'all' ? !u.disabled : filter === 'admin' ? u.role === 'admin' : filter === 'disabled' ? u.disabled : u.source === filter;
  const paint = () => {
    const q = $('#u-q', el).value.trim().toLowerCase();
    for (const k of ['all', 'admin', 'ldap', 'local', 'disabled']) { const f0 = filter; filter = k; $(`[data-n="${k}"]`, el).textContent = users.filter(match).length; filter = f0; }
    const rows = users.filter(match).filter((u) => !q || `${u.displayName} ${u.username} ${u.email || ''} ${u.department || ''}`.toLowerCase().includes(q));
    $('#u-list', el).innerHTML = rows.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>${t('name')}</th><th>${t('department')}</th><th>${t('source')}</th><th>${t('role')}</th><th>${t('lastLogin')}</th><th></th></tr></thead><tbody>${rows.slice(0, 500).map((u) => `<tr style="${u.disabled ? 'opacity:.55' : ''}">
      <td><div class="row">${avatar(u.displayName, { size: 36, status: u.status, key: u.id })}<div style="min-width:0"><b>${esc(u.displayName)}</b><div class="muted ltr ellipsis" style="font-size:12px;text-align:start">${esc(u.username)}${u.email ? ' · ' + esc(u.email) : ''}</div></div></div></td>
      <td>${esc(u.department || '—')}${u.title ? `<div class="muted" style="font-size:12px">${esc(u.title)}</div>` : ''}</td>
      <td><span class="chip">${icon(u.source === 'ldap' ? 'building-2' : 'user-check', 14)} ${t(u.source === 'ldap' ? 'ldap' : 'local')}</span></td>
      <td>${u.role === 'admin' ? `<span class="chip ok">${icon('shield-check', 14)} ${t('adminRole')}</span>` : `<span class="muted">${t('userRole')}</span>`}${u.disabled ? ` <span class="chip danger">${t('disabledL')}</span>` : ''}</td>
      <td class="muted">${u.lastLogin ? `${fmtDay(u.lastLogin)} · <span class="ltr">${fmtTime(u.lastLogin)}</span>` : '—'}</td>
      <td style="text-align:end;white-space:nowrap"><button class="icon-btn" data-edit="${u.id}" title="${t('edit')}">${icon('pencil', 17)}</button>
        <button class="icon-btn" data-out="${u.id}" title="${t('forceLogout')}">${icon('log-out', 17, 'flip-rtl')}</button>
        <button class="icon-btn" data-dis="${u.id}" title="${u.disabled ? t('enableU') : t('disable')}" style="color:${u.disabled ? 'var(--ok)' : 'var(--danger)'}">${icon(u.disabled ? 'user-check' : 'user-x', 17)}</button></td></tr>`).join('')}</tbody></table></div>
      ${rows.length > 500 ? `<p class="muted" style="padding:12px 20px">${t('usersCount', { n: rows.length })} – ${t('search_')}</p>` : ''}`
      : `<div class="empty" style="padding:50px"><div><div class="art">${icon('users', 40)}</div><p>—</p></div></div>`;
    $$('[data-edit]', el).forEach((b) => (b.onclick = () => userForm(users.find((u) => u.id === Number(b.dataset.edit)), load)));
    $$('[data-out]', el).forEach((b) => (b.onclick = async () => { await api(`/admin/users/${b.dataset.out}/logout`, { method: 'POST' }).catch(() => {}); toast(t('done'), 'ok'); }));
    $$('[data-dis]', el).forEach((b) => (b.onclick = async () => {
      const u = users.find((x) => x.id === Number(b.dataset.dis));
      try { await api(`/admin/users/${u.id}`, { method: 'PATCH', body: { disabled: !u.disabled } }); if (!u.disabled) api(`/admin/users/${u.id}/logout`, { method: 'POST' }).catch(() => {}); load(); ctx.reloadUsers(); }
      catch (e) { toast(e.message === 'self' ? t('invalid') : t('err_generic'), 'err'); }
    }));
  };
  $$('#u-tabs .tab', el).forEach((b) => (b.onclick = () => { filter = b.dataset.f; $$('#u-tabs .tab', el).forEach((x) => x.classList.toggle('active', x === b)); paint(); }));
  $('#u-q', el).oninput = paint;
  $('#u-add', el).onclick = () => userForm(null, load);
  $('#u-imp', el).onclick = () => importDialog(load);
  $('#u-sync', el).onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { const r = await api('/admin/ldap-sync', { method: 'POST' }); toast(r.skipped ? `${t('activeDirectory')}: ${t('notConfigured')}` : `${t('syncAD')}: ${r.synced}`, r.skipped ? '' : 'ok'); load(); ctx.reloadUsers(); }
    catch (err) { toast(errText(err), 'err'); }
    b.disabled = false;
  };
  load();
}
function userForm(u, done) {
  const isNew = !u; const local = isNew || u.source === 'local';
  const minPw = ctx.cfg.minPasswordLength || 8;
  const f = (id, label, val = '', extra = '') => `<div class="field"><label>${label}</label><input class="input" id="${id}" value="${esc(val)}" ${local ? '' : 'disabled'} ${extra}></div>`;
  const m = modal({ title: isNew ? t('addUser') : u.displayName, wide: true,
    body: `${!local ? `<div class="alert alert-info">${icon('building-2', 16)}<span>${t('adPasswordHint')}</span></div>` : ''}
      <div class="grid g-2" style="gap:0 16px">${isNew ? f('uf-user', t('username') + ' *', '', 'class="input ltr" autocomplete="off"') : f('uf-user', t('username'), u.username, 'disabled')}
      ${f('uf-name', t('displayName') + ' *', u?.displayName)}${f('uf-mail', t('email'), u?.email, 'type="email"')}${f('uf-dept', t('department'), u?.department)}${f('uf-title', t('jobTitle'), u?.title)}
      <div class="field"><label>${t('role')}</label><select class="input" id="uf-role"><option value="user">${t('userRole')}</option><option value="admin" ${u?.role === 'admin' ? 'selected' : ''}>${t('adminRole')}</option></select></div>
      ${local ? `<div class="field"><label>${isNew ? t('password') + ' *' : t('resetPassword')}</label><input class="input" type="password" id="uf-pw" autocomplete="new-password" placeholder="${t('minChars', { n: minPw })}"></div>` : ''}</div>`,
    foot: `<button class="btn btn-ghost" data-close>${t('cancel')}</button><button class="btn btn-primary" id="uf-save">${icon('check', 16)} ${t('save')}</button>` });
  $('#uf-save', m.el).onclick = async () => {
    const v = (id) => $(id, m.el)?.value.trim();
    const body = { role: v('#uf-role') };
    if (local) Object.assign(body, { displayName: v('#uf-name'), email: v('#uf-mail'), department: v('#uf-dept'), title: v('#uf-title') });
    const pw = $('#uf-pw', m.el)?.value; if (pw) body.password = pw;
    if (pw && pw.length < minPw) return toast(t('minChars', { n: minPw }), 'err');
    try {
      if (isNew) await api('/admin/users', { method: 'POST', body: { ...body, username: v('#uf-user') } });
      else await api(`/admin/users/${u.id}`, { method: 'PATCH', body });
      m.close(); toast(t('saved'), 'ok'); done(); ctx.reloadUsers();
    } catch (e) { toast(e.message === 'exists' ? t('err_exists') : e.message === 'self' ? t('invalid') : t('invalid'), 'err'); }
  };
}
function importDialog(done) {
  const m = modal({ title: t('importCsv'), wide: true,
    body: `<p class="muted">${t('csvHint')}</p><textarea class="input mono ltr" id="csv" style="min-height:220px" placeholder="username,displayName,email,department,title,password"></textarea>
      <div class="row" style="margin-top:10px"><label class="btn btn-soft btn-sm">${icon('file', 16)} CSV<input type="file" accept=".csv,text/csv" id="csv-f" hidden></label><span class="muted" id="csv-res"></span></div>`,
    foot: `<button class="btn btn-ghost" data-close>${t('cancel')}</button><button class="btn btn-primary" id="csv-go">${icon('upload', 16)} ${t('importCsv')}</button>` });
  $('#csv-f', m.el).onchange = async (e) => { const f = e.target.files[0]; if (f) $('#csv', m.el).value = await f.text(); };
  $('#csv-go', m.el).onclick = async () => {
    try { const r = await api('/admin/users/import', { method: 'POST', body: { csv: $('#csv', m.el).value } });
      $('#csv-res', m.el).textContent = `${t('imported', { n: r.created })}${r.errors.length ? ` · ${r.errors.join(', ')}` : ''}`; toast(t('imported', { n: r.created }), 'ok'); done(); ctx.reloadUsers(); }
    catch { toast(t('err_generic'), 'err'); }
  };
}

// ================================================================= SETTINGS FORMS
// [field, type, labelKey, hint?]
const FORMS = {
  ldap: [['enabled', 'bool', 'enabledL'], ['url', 'str', 'ldapUrl', 'ldapUrlHint', 'ltr'], ['domain', 'str', 'domainNetbios', 'CORP', 'ltr'], ['upnSuffix', 'str', 'upnSuffix', 'corp.local', 'ltr'],
    ['baseDN', 'str', 'baseDN', 'DC=corp,DC=local', 'ltr'], ['bindDN', 'str', 'bindDN', 'CN=svc-openmeet,OU=Service,DC=corp,DC=local', 'ltr'], ['bindPassword', 'secret', 'bindPassword'],
    ['userFilter', 'str', 'userFilter', '(&(objectCategory=person)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))', 'ltr'],
    ['allowedGroupDN', 'str', 'allowedGroup', 'CN=OpenMeet-Users,OU=Groups,DC=corp,DC=local', 'ltr'], ['adminGroupDN', 'str', 'adminGroup', 'CN=OpenMeet-Admins,OU=Groups,DC=corp,DC=local', 'ltr'],
    ['syncIntervalHours', 'int', 'syncHours'], ['tlsRejectUnauthorized', 'bool', 'verifyTls']],
  auth: [['allowLocalAccounts', 'bool', 'allowLocal']],
  smtp: [['enabled', 'bool', 'enabledL'], ['host', 'str', 'smtpHost', 'mail.corp.local', 'ltr'], ['port', 'int', 'port'], ['secure', 'bool', 'sslTls'], ['requireTLS', 'bool', 'startTls'],
    ['user', 'str', 'smtpUser', '', 'ltr'], ['password', 'secret', 'smtpPass'], ['from', 'str', 'fromAddr', '"OpenMeet" <meet@corp.local>', 'ltr'], ['tlsRejectUnauthorized', 'bool', 'verifyTls']],
  general: [['serverName', 'str', 'serverNameL'], ['publicUrl', 'str', 'publicUrlL', 'https://meet.corp.local', 'ltr'], ['timezone', 'str', 'timezoneL', 'Europe/London', 'ltr'],
    ['defaultLanguage', 'enum:ar,en', 'defaultLang'], ['sessionHours', 'int', 'sessionHoursL']],
  meetings: [['defaultDurationMinutes', 'int', 'defaultDuration'], ['reminderMinutes', 'int', 'reminderL'], ['maxParticipantsPerRoom', 'int', 'maxPerRoom'], ['recordingRetentionDays', 'int', 'retentionDays'], ['allowGuestsByDefault', 'bool', 'guestsDefault']],
  uploads: [['maxFileMB', 'int', 'maxFile']],
  security: [['minPasswordLength', 'int', 'minPw'], ['lockoutAttempts', 'int', 'lockAttempts'], ['lockoutMinutes', 'int', 'lockMinutes'], ['blockedExtensions', 'str', 'blockedExt', 'exe,bat,cmd', 'ltr']],
  features: [['chat', 'bool', 'fChat'], ['fileSharing', 'bool', 'fFiles'], ['screenShare', 'bool', 'fScreen'], ['directCalls', 'bool', 'fCalls'], ['guests', 'bool', 'fGuests'], ['recording', 'bool', 'fRecording'], ['noiseSuppression', 'bool', 'fNoise']],
  branding: [['orgNameAr', 'str', 'orgNameAr'], ['orgNameEn', 'str', 'orgNameEn'], ['productName', 'str', 'productNameL'], ['primary', 'color', 'primaryColor'], ['accent', 'color', 'accentColor'],
    ['loginHeadlineAr', 'str', 'headlineAr'], ['loginHeadlineEn', 'str', 'headlineEn'], ['footerNote', 'str', 'footerNoteL']],
};
function fieldHtml(section, [k, type, label, hint, cls], v) {
  const id = `s-${section}-${k}`;
  if (type === 'bool') return `<div class="setting-row" style="grid-column:1/-1"><div><div class="t">${t(label)}</div></div><label class="switch"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}><i></i></label></div>`;
  if (type.startsWith('enum')) return `<div class="field"><label>${t(label)}</label><select class="input" id="${id}">${type.slice(5).split(',').map((o) => `<option value="${o}" ${o === v ? 'selected' : ''}>${o === 'ar' ? 'العربية' : o === 'en' ? 'English' : o}</option>`).join('')}</select></div>`;
  if (type === 'color') return `<div class="field"><label>${t(label)}</label><div class="color-in"><input type="color" id="${id}" value="${esc(v || '#4F46E5')}"><input class="input ltr mono" data-mirror="${id}" value="${esc(v || '')}" style="width:130px"></div></div>`;
  const ph = hint && t(hint) !== hint ? '' : hint || '';
  return `<div class="field" ${k === 'userFilter' || k === 'bindDN' || k === 'allowedGroupDN' || k === 'adminGroupDN' || k === 'footerNote' || k === 'blockedExtensions' ? 'style="grid-column:1/-1"' : ''}><label>${t(label)}</label>
    <input class="input ${cls || ''}" id="${id}" type="${type === 'secret' ? 'password' : type === 'int' ? 'number' : 'text'}" value="${esc(v ?? '')}" placeholder="${esc(ph)}" autocomplete="off">${hint && t(hint) !== hint ? `<span class="muted" style="font-size:12px">${t(hint)}</span>` : ''}</div>`;
}
function formHtml(section, values) { return `<div class="grid g-2" style="gap:0 18px">${FORMS[section].map((f) => fieldHtml(section, f, values[f[0]])).join('')}</div>`; }
function readForm(root, section) {
  const out = {};
  for (const [k, type] of FORMS[section]) { const inp = $(`#s-${section}-${k}`, root); if (!inp) continue; out[k] = type === 'bool' ? inp.checked : type === 'int' ? Number(inp.value) : inp.value.trim(); }
  return out;
}
function wireColors(root) {
  $$('[data-mirror]', root).forEach((txt) => { const c = $(`#${txt.dataset.mirror}`, root);
    c.oninput = () => { txt.value = c.value; document.documentElement.style.setProperty(c.id.endsWith('primary') ? '--brand' : '--accent', c.value); };
    txt.oninput = () => { if (/^#[0-9a-fA-F]{6}$/.test(txt.value)) { c.value = txt.value; c.oninput(); } }; });
}
async function saveSections(root, sections, btn) {
  if (btn) btn.disabled = true;
  try {
    for (const s of sections) { const r = await api(`/admin/settings/${s}`, { method: 'PUT', body: readForm(root, s) }); settingsCache[s] = r.values; }
    toast(t('saved'), 'ok'); await ctx.reloadConfig();
  } catch (e) { toast(e.message === 'validation' ? `${t('invalid')}${e.data?.message ? ' – ' + e.data.message : ''}` : t('err_generic'), 'err'); }
  if (btn) btn.disabled = false;
}
const saveBtn = (id) => `<button class="btn btn-primary" id="${id}">${icon('check', 16)} ${t('saveSettings')}</button>`;
const card = (title, body, foot = '', sub = '') => `<div class="card" style="margin-bottom:18px"><div class="card-head"><div><h3>${title}</h3>${sub ? `<div class="sub">${sub}</div>` : ''}</div></div><div class="card-body">${body}</div>${foot ? `<div class="card-body row between" style="border-top:1px solid var(--line-2)">${foot}</div>` : ''}</div>`;

async function tabLdap(el) {
  const s = await getSettings(true);
  el.innerHTML = head(t('activeDirectory'), t('ldapIntro')) + `<div class="grid" style="grid-template-columns:minmax(0,1fr) 340px;align-items:start">
    <div>${card(t('activeDirectory'), formHtml('ldap', s.ldap), `<span class="muted" style="font-size:12.5px">${icon('lock-keyhole', 14)} LDAPS 636 / LDAP 389</span>${saveBtn('ld-save')}`)}
      ${card(t('allowLocal'), formHtml('auth', s.auth), saveBtn('au-save'))}</div>
    <div><div class="card" style="margin-bottom:18px"><div class="card-head"><h3>${t('testConnection')}</h3></div><div class="card-body">
      <div class="field"><label>${t('testUser')}</label><input class="input ltr" id="lt-u" autocomplete="off" placeholder="j.doe"></div>
      <div class="field"><label>${t('testPassword')}</label><input class="input" type="password" id="lt-p" autocomplete="new-password"></div>
      <button class="btn btn-grad" style="width:100%" id="lt-go">${icon('activity', 16)} ${t('testConnection')}</button><div class="steps" id="lt-res" style="margin-top:12px"></div></div></div>
      <div class="card"><div class="card-head"><h3>${t('syncAD')}</h3></div><div class="card-body"><p class="muted" style="margin-top:0;font-size:13px">${t('syncHours')}: <b>${s.ldap.syncIntervalHours || '—'}</b></p>
        <button class="btn btn-soft" style="width:100%" id="ls-go">${icon('refresh-cw', 16)} ${t('syncNow')}</button><div id="ls-res" class="muted" style="margin-top:10px;font-size:13px"></div></div></div></div></div>`;
  $('#ld-save', el).onclick = (e) => saveSections(el, ['ldap'], e.currentTarget);
  $('#au-save', el).onclick = (e) => saveSections(el, ['auth'], e.currentTarget);
  $('#lt-go', el).onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true; $('#lt-res', el).innerHTML = `<p class="muted">…</p>`;
    try {
      const r = await api('/admin/ldap/test', { method: 'POST', body: { values: readForm(el, 'ldap'), testUser: $('#lt-u', el).value.trim(), testPassword: $('#lt-p', el).value } });
      $('#lt-res', el).innerHTML = r.steps.map((st) => `<div class="st"><span class="ic" style="color:${st.ok ? 'var(--ok)' : 'var(--danger)'}">${icon(st.ok ? 'circle-check' : 'circle-x', 18)}</span><div><b>${t('step' + st.step) !== 'step' + st.step ? t('step' + st.step) : esc(st.step)}</b><div class="muted ltr" style="font-size:12px;text-align:start;word-break:break-word">${esc(st.detail || '')}</div></div></div>`).join('') +
        `<div class="alert ${r.ok ? 'alert-ok' : 'alert-error'}" style="margin-top:8px">${icon(r.ok ? 'circle-check' : 'circle-alert', 16)}<span>${r.ok ? t('allOk') : t('err_directory_unavailable')}</span></div>`;
    } catch (err) { $('#lt-res', el).innerHTML = `<div class="alert alert-error">${icon('circle-alert', 16)}<span>${err.message === 'validation' ? `${t('ldapUrl')} · ${t('baseDN')} · ${t('bindDN')}` : esc(errText(err))}</span></div>`; }
    b.disabled = false;
  };
  $('#ls-go', el).onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { const r = await api('/admin/ldap-sync', { method: 'POST' }); $('#ls-res', el).textContent = r.skipped ? t('notConfigured') : `${t('done')}: ${r.synced} ${t('users')}`; ctx.reloadUsers(); }
    catch (err) { $('#ls-res', el).textContent = errText(err); }
    b.disabled = false;
  };
}

async function tabSmtp(el) {
  const s = await getSettings(true);
  el.innerHTML = head(t('emailServer'), t('smtpIntro')) + `<div class="grid" style="grid-template-columns:minmax(0,1fr) 340px;align-items:start">
    <div>${card(t('emailServer'), formHtml('smtp', s.smtp), `<span class="muted" style="font-size:12.5px">25 · 465 (SSL) · 587 (STARTTLS)</span>${saveBtn('sm-save')}`)}</div>
    <div class="card"><div class="card-head"><h3>${t('testEmail')}</h3></div><div class="card-body">
      <div class="field"><label>${t('sendTo')}</label><input class="input ltr" id="st-to" type="email" value="${esc(ctx.me.email || '')}"></div>
      <button class="btn btn-grad" style="width:100%" id="st-go">${icon('send', 16)} ${t('testEmail')}</button><div id="st-res" style="margin-top:12px"></div></div></div></div>`;
  $('#sm-save', el).onclick = (e) => saveSections(el, ['smtp'], e.currentTarget);
  $('#st-go', el).onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { await api('/admin/smtp/test', { method: 'POST', body: { values: readForm(el, 'smtp'), to: $('#st-to', el).value.trim() } });
      $('#st-res', el).innerHTML = `<div class="alert alert-ok">${icon('circle-check', 16)}<span>${t('testSent')}</span></div>`; }
    catch (err) { $('#st-res', el).innerHTML = `<div class="alert alert-error">${icon('circle-alert', 16)}<span class="ltr" style="text-align:start;word-break:break-word">${esc(err.data?.message || err.message)}</span></div>`; }
    b.disabled = false;
  };
}

async function tabGeneral(el) {
  const s = await getSettings(true);
  el.innerHTML = head(t('general')) + card(t('general'), formHtml('general', s.general), `<span class="muted" style="font-size:12.5px">${icon('info', 14)} ${t('needsRestart')}: ${t('sessionHoursL')}</span>${saveBtn('g-save')}`) +
    card(t('meetings'), formHtml('meetings', s.meetings), `<span></span>${saveBtn('m-save')}`) + card(t('file'), formHtml('uploads', s.uploads), `<span></span>${saveBtn('up-save')}`);
  $('#g-save', el).onclick = (e) => saveSections(el, ['general'], e.currentTarget);
  $('#m-save', el).onclick = (e) => saveSections(el, ['meetings'], e.currentTarget);
  $('#up-save', el).onclick = (e) => saveSections(el, ['uploads'], e.currentTarget);
}
async function tabSecurity(el) {
  const s = await getSettings(true);
  el.innerHTML = head(t('securityS')) + card(t('securityS'), formHtml('security', s.security), `<span></span>${saveBtn('sec-save')}`) + card(t('allowLocal'), formHtml('auth', s.auth), `<span></span>${saveBtn('au-save')}`);
  $('#sec-save', el).onclick = (e) => saveSections(el, ['security'], e.currentTarget);
  $('#au-save', el).onclick = (e) => saveSections(el, ['auth'], e.currentTarget);
}
async function tabFeatures(el) {
  const s = await getSettings(true);
  el.innerHTML = head(t('features')) + card(t('features'), formHtml('features', s.features), `<span></span>${saveBtn('f-save')}`);
  $('#f-save', el).onclick = (e) => saveSections(el, ['features'], e.currentTarget);
}
async function tabBranding(el) {
  const s = await getSettings(true);
  const kinds = [['logo', 'logoLight', ''], ['logo-white', 'logoDark', 'dark'], ['mark', 'logoMark', ''], ['email', 'logoEmail', '']];
  el.innerHTML = head(t('branding')) + card(t('branding'), formHtml('branding', s.branding), `<span></span>${saveBtn('b-save')}`) +
    card(t('logoLight'), `<div class="grid g-4">${kinds.map(([k, label, dark]) => `<div><div class="brand-prev ${dark}"><img src="/branding/${k}?${Date.now()}" alt=""></div>
      <div style="font-weight:600;margin:10px 0 8px;font-size:13px">${t(label)}</div><div class="row"><label class="btn btn-soft btn-sm">${icon('upload', 15)} ${t('upload')}<input type="file" accept="image/png,image/svg+xml,image/jpeg" data-up="${k}" hidden></label>
      <button class="btn btn-ghost btn-sm" data-reset="${k}" title="${t('reset')}">${icon('history', 15)}</button></div></div>`).join('')}</div>`, '', 'PNG / SVG · ≤ 2 MB');
  wireColors(el);
  $('#b-save', el).onclick = (e) => saveSections(el, ['branding'], e.currentTarget);
  const after = () => { ctx.reloadConfig(); $$('.brand-prev img', el).forEach((i) => (i.src = i.src.split('?')[0] + '?' + Date.now())); };
  $$('[data-up]', el).forEach((inp) => (inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return; const fd = new FormData(); fd.append('file', f);
    try { await api(`/admin/branding/logo/${inp.dataset.up}`, { method: 'POST', form: fd }); toast(t('saved'), 'ok'); after(); } catch { toast(t('blockedType'), 'err'); }
  }));
  $$('[data-reset]', el).forEach((b) => (b.onclick = async () => { await api(`/admin/branding/logo/${b.dataset.reset}`, { method: 'DELETE' }).catch(() => {}); after(); }));
}

// ================================================================= LOGS
async function tabLogs(el) {
  let file = 'web'; let auto = true;
  el.innerHTML = head(t('logs'), '', `<label class="row" style="gap:8px;font-size:13px">${t('autoRefresh')}<span class="switch"><input type="checkbox" id="lg-auto" checked><i></i></span></label>
    <div class="tabs" id="lg-tabs">${[['web', 'webLog'], ['media', 'mediaLog'], ['setup', 'setupLog']].map(([k, l]) => `<button class="tab ${k === file ? 'active' : ''}" data-f="${k}">${t(l)}</button>`).join('')}</div>
    <button class="btn btn-soft btn-sm" id="lg-ref">${icon('refresh-cw', 16)}</button>`) + `<div class="card"><div class="card-body"><div class="muted ltr mono" id="lg-path" style="font-size:12px;margin-bottom:10px;text-align:start"></div><div class="logbox" id="lg"></div></div></div>`;
  const paint = async () => {
    const r = await api(`/admin/logs/${file}`).catch(() => ({ lines: [], path: '' }));
    const box = $('#lg', el); if (!box) return;
    const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 20;
    $('#lg-path', el).textContent = r.path;
    box.innerHTML = r.lines.length ? r.lines.map((l) => `<div class="${/error|fail|fatal|exception/i.test(l) ? 'e' : /warn/i.test(l) ? 'w' : ''}">${esc(l)}</div>`).join('') : '—';
    if (stick) box.scrollTop = box.scrollHeight;
  };
  $$('#lg-tabs .tab', el).forEach((b) => (b.onclick = () => { file = b.dataset.f; $$('#lg-tabs .tab', el).forEach((x) => x.classList.toggle('active', x === b)); $('#lg', el).scrollTop = 1e9; paint(); }));
  $('#lg-ref', el).onclick = paint;
  $('#lg-auto', el).onchange = (e) => (auto = e.target.checked);
  await paint(); $('#lg', el).scrollTop = 1e9;
  every(5000, el, () => auto && paint());
}

// ================================================================= MAINTENANCE
async function tabMaintenance(el) {
  const s = await api('/admin/system').catch(() => null);
  el.innerHTML = head(t('maintenance')) + `<div class="grid g-2">
    ${card(t('downloadBackup'), `<p class="muted" style="margin-top:0">${t('backupHint')}</p><button class="btn btn-grad" id="mt-bk">${icon('download', 16)} ${t('downloadBackup')}</button>`)}
    ${card(t('restartService'), `<p class="muted" style="margin-top:0">${t('restartHint')}</p><button class="btn btn-danger-soft" id="mt-rs">${icon('power', 16)} ${t('restartService')}</button><div id="mt-st" class="muted" style="margin-top:10px"></div>`)}</div>
    ${s ? card(t('systemInfo'), sysInfo(s)) : ''}`;
  $('#mt-bk', el).onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { const r = await fetch('/api/admin/backup', { headers: { Authorization: `Bearer ${getToken()}` } }); if (!r.ok) throw new Error();
      const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = `openmeet-${new Date().toISOString().slice(0, 10)}.db`; a.click(); }
    catch { toast(t('err_generic'), 'err'); }
    b.disabled = false;
  };
  $('#mt-rs', el).onclick = async () => {
    if (!(await confirmBox(t('restartConfirm'), { danger: true, okText: t('restartService') }))) return;
    await api('/admin/restart', { method: 'POST' }).catch(() => {});
    $('#mt-st', el).textContent = t('restarting');
    const t0 = Date.now();
    const poll = async () => { await new Promise((r) => setTimeout(r, 2000)); try { const r = await fetch('/api/health'); if (r.ok) return location.reload(); } catch { /* still down */ } if (Date.now() - t0 < 90000) poll(); else $('#mt-st', el).textContent = t('err_generic'); };
    poll();
  };
}

// ================================================================= AUDIT
async function tabAudit(el) {
  el.innerHTML = head(t('auditLog'), '', `<div class="input-icon" style="width:300px">${icon('search', 18)}<input class="input" id="au-q" placeholder="${t('search_')}"></div>`) + '<div class="card" id="au"></div>';
  const paint = async () => {
    const rows = await api(`/admin/audit?q=${encodeURIComponent($('#au-q', el).value)}`).catch(() => []);
    const box = $('#au', el); if (!box) return;
    box.innerHTML = `<div class="table-wrap"><table class="tbl"><thead><tr><th>${t('date')}</th><th>${t('who')}</th><th>${t('what')}</th><th>${t('details')}</th><th>${t('ip')}</th></tr></thead><tbody>${rows.map((a) => {
      const bad = /fail|denied|locked/.test(a.action);
      return `<tr><td class="muted" style="white-space:nowrap">${fmtDay(a.created_at)} · <span class="ltr">${fmtTime(a.created_at)}</span></td><td>${esc(a.display_name || '—')}</td>
        <td><span class="chip ${bad ? 'danger' : ''} mono">${esc(a.action)}</span></td><td class="muted ltr mono" style="font-size:12px;max-width:380px;word-break:break-all;text-align:start">${esc(a.detail || '')}</td><td class="muted ltr mono" style="font-size:12px">${esc(a.ip || '')}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  };
  let deb; $('#au-q', el).oninput = () => { clearTimeout(deb); deb = setTimeout(paint, 250); };
  paint();
}

async function tabRecordings(el) {
  el.innerHTML = head(t('recordingsL'), t('recordingsHint')) + '<div class="card" id="rc"><p class="muted" style="padding:18px">…</p></div>';
  const paint = async () => {
    const list = await api('/recordings?all=1').catch(() => []);
    const box = $('#rc', el); if (!box) return;
    if (!list.length) { box.innerHTML = `<div class="empty" style="padding:56px"><div><div class="art">${icon('film', 40)}</div><h3>${t('noRecordings')}</h3></div></div>`; return; }
    const total = list.reduce((a, r) => a + (r.size || 0), 0);
    const dur = (x) => { x = Math.round(x || 0); return `${Math.floor(x / 3600) ? Math.floor(x / 3600) + ':' : ''}${String(Math.floor(x / 60) % 60).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
    box.innerHTML = `<div class="card-head"><h3>${list.length} · ${fmtSize(total)}</h3></div><div class="table-wrap"><table class="tbl"><thead><tr><th>${t('title')}</th><th>${t('owner')}</th><th>${t('date')}</th><th>${t('durationL')}</th><th>${t('size')}</th><th></th></tr></thead><tbody>${list.map((r) => `<tr>
      <td><b dir="auto">${esc(r.title)}</b><div class="muted ltr" style="font-size:12px;text-align:start">${esc(r.code || '')}</div></td><td>${esc(r.owner)}</td>
      <td class="muted">${fmtDay(r.createdAt)} · <span class="ltr">${fmtTime(r.createdAt)}</span></td><td class="ltr">${r.status === 'recording' ? `<span class="chip danger">${t('recordingInProgress')}</span>` : dur(r.durationSec)}</td><td>${fmtSize(r.size || 1)}</td>
      <td style="text-align:end;white-space:nowrap">${r.status === 'recording' ? '' : `<a class="icon-btn" href="/api/recordings/${r.id}/download" download title="${t('download')}">${icon('download', 17)}</a>`}<button class="icon-btn" data-del="${r.id}" title="${t('delete')}" style="color:var(--danger)">${icon('trash-2', 17)}</button></td></tr>`).join('')}</tbody></table></div>`;
    $$('[data-del]', box).forEach((b) => (b.onclick = async () => { if (!(await confirmBox(t('deleteRecordingConfirm'), { danger: true }))) return; await api(`/recordings/${b.dataset.del}`, { method: 'DELETE' }).catch(() => toast(t('err_generic'), 'err')); paint(); }));
  };
  paint();
}

// ---- HTTPS certificate
async function tabCert(el) {
  const info = await api('/admin/cert').catch(() => null);
  const c = info && info.cert;
  const status = !info?.https ? ['danger', 'circle-alert', t('certNoHttps')]
    : !c ? ['danger', 'circle-alert', t('certUnknown')]
      : c.expired ? ['danger', 'circle-alert', t('certExpired')]
        : c.selfSigned ? ['warn', 'circle-alert', t('certSelfSigned')]
          : c.hostMatches === false ? ['warn', 'circle-alert', t('certHostMismatch', { host: c.host })]
            : ['ok', 'circle-check', t('certOk')];
  const days = c ? Math.floor((new Date(c.validTo) - Date.now()) / 864e5) : 0;
  const row = (k, v) => `<div class="kv"><span class="muted">${k}</span><span>${v}</span></div>`;
  const current = c ? `<div class="alert alert-${status[0] === 'ok' ? 'ok' : status[0] === 'warn' ? 'warn' : 'error'}" style="margin-bottom:14px">${icon(status[1], 16)}<span>${status[2]}</span></div>
      <div class="kv-list">${row(t('certSubject'), `<b class="ltr">${esc(c.subject)}</b>`)}${row(t('certIssuer'), `<span class="ltr">${esc(c.issuer)}</span>`)}
      ${row(t('certNames'), `<span class="ltr">${c.names.map(esc).join(' · ') || '—'}</span>`)}
      ${row(t('certValidTo'), `${fmtDay(c.validTo)} <span class="muted">(${t('certDaysLeft', { n: days })})</span>`)}
      ${row('SHA-256', `<span class="mono ltr" style="font-size:11px;word-break:break-all">${esc(c.fingerprint)}</span>`)}</div>`
    : `<div class="alert alert-error">${icon(status[1], 16)}<span>${status[2]}</span></div>`;
  el.innerHTML = head(t('certL'), t('certIntro')) + `<div class="grid" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start">
    <div>${card(t('certCurrent'), current, c ? `<span class="muted" style="font-size:12.5px">${t('certExportHint')}</span><a class="btn btn-ghost" href="/api/admin/cert/download" download>${icon('download', 16)} ${t('certExport')}</a>` : '')}
      ${card(t('certHowTitle'), `<ol class="cert-steps">${t('certHowSteps').split('|').map((x) => `<li>${x}</li>`).join('')}</ol>`)}</div>
    <div>${card(t('certUpload'), `<div class="tabs" style="margin-bottom:14px"><button class="tab active" data-ct="pfx">PFX / P12</button><button class="tab" data-ct="pem">PEM (CRT + KEY)</button></div>
      <div data-cp="pfx"><div class="field"><label>${t('certPfxFile')}</label><input class="input" type="file" id="ct-pfx" accept=".pfx,.p12"></div>
        <div class="field"><label>${t('certPfxPass')}</label><input class="input ltr" type="password" id="ct-pass" autocomplete="new-password"></div></div>
      <div data-cp="pem" class="hidden"><div class="field"><label>${t('certCrtFile')}</label><input class="input" type="file" id="ct-crt" accept=".crt,.cer,.pem"></div>
        <div class="field"><label>${t('certKeyFile')}</label><input class="input" type="file" id="ct-key" accept=".key,.pem"></div>
        <div class="field"><label>${t('certChainFile')}</label><input class="input" type="file" id="ct-chain" accept=".crt,.cer,.pem"></div>
        <div class="field"><label>${t('certKeyPass')}</label><input class="input ltr" type="password" id="ct-kpass" autocomplete="new-password"></div></div>
      <div id="ct-res"></div>`, `<span class="muted" style="font-size:12.5px">${icon('info', 14)} ${t('certNoRestart')}</span><button class="btn btn-primary" id="ct-go">${icon('upload', 16)} ${t('certInstall')}</button>`)}</div></div>`;
  let mode = 'pfx';
  $$('[data-ct]', el).forEach((b) => (b.onclick = () => {
    mode = b.dataset.ct; $$('[data-ct]', el).forEach((x) => x.classList.toggle('active', x === b));
    $$('[data-cp]', el).forEach((p) => p.classList.toggle('hidden', p.dataset.cp !== mode));
  }));
  const send = async (force) => {
    const fd = new FormData(); const file = (id) => $(id, el).files[0];
    if (mode === 'pfx') { if (!file('#ct-pfx')) return toast(t('certPickFile'), 'err'); fd.append('pfx', file('#ct-pfx')); fd.append('passphrase', $('#ct-pass', el).value); }
    else {
      if (!file('#ct-crt') || !file('#ct-key')) return toast(t('certPickFile'), 'err');
      fd.append('cert', file('#ct-crt')); fd.append('key', file('#ct-key')); if (file('#ct-chain')) fd.append('chain', file('#ct-chain'));
      fd.append('keyPassphrase', $('#ct-kpass', el).value);
    }
    if (force) fd.append('force', '1');
    const b = $('#ct-go', el); b.disabled = true;
    try {
      const r = await api('/admin/cert', { method: 'POST', form: fd });
      toast(r.applied ? t('certApplied') : t('certSavedRestart'), 'ok');
      return tabCert(el);
    } catch (e) {
      b.disabled = false;
      if (e.message === 'host_mismatch' && !force) {
        const d = e.data?.cert || {};
        if (await confirmBox(t('certHostConfirm', { host: d.host || '', names: (d.names || []).join(', ') }))) return send(true);
        return;
      }
      $('#ct-res', el).innerHTML = `<div class="alert alert-error" style="margin-top:6px">${icon('circle-alert', 16)}<span>${t('certErr_' + e.message) !== 'certErr_' + e.message ? t('certErr_' + e.message) : t('err_generic')}</span></div>`;
    }
  };
  $('#ct-go', el).onclick = () => send(false);
}

const TABS = { cert: tabCert, recordings: tabRecordings, dashboard: tabDashboard, rooms: tabRooms, meetings: tabMeetings, users: tabUsers, ldap: tabLdap, smtp: tabSmtp, general: tabGeneral, security: tabSecurity,
  features: tabFeatures, branding: tabBranding, logs: tabLogs, maintenance: tabMaintenance, audit: tabAudit };
