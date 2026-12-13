import { icon } from './icons.js';
import { t } from './i18n.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function h(html) { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild; }

const PALETTE = ['#0B3A6E', '#1E6091', '#2A7F62', '#7A4E9E', '#B5651D', '#9C2F4B', '#3D5A80', '#5B6C2E', '#A0782A', '#2F6F8F'];
export function initials(name) {
  const parts = String(name || '?').replace(/\(.*?\)/g, '').trim().split(/\s+/).filter(Boolean);
  return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
export function colorFor(key) { let n = 0; for (const c of String(key)) n = (n * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[n % PALETTE.length]; }
export function avatar(name, { size = 40, status, key } = {}) {
  return `<div class="avatar" style="--s:${size}px;background:${colorFor(key ?? name)}">${esc(initials(name))}${status !== undefined ? `<i class="pres ${esc(status)}"></i>` : ''}</div>`;
}

export function toast(msg, kind = '') {
  const el = h(`<div class="toast ${kind}">${kind === 'err' ? icon('circle-alert', 18) : kind === 'ok' ? icon('check', 18) : icon('info', 18)}<span>${esc(msg)}</span></div>`);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), 4200);
}

export function modal({ title, body, foot, wide = false, onMount }) {
  const back = h(`<div class="modal-back"><div class="modal" style="${wide ? 'width:min(820px,calc(100vw - 32px))' : ''}">
    <div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn" data-close>${icon('x')}</button></div>
    <div class="modal-body">${body}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div></div>`);
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  back.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  document.body.append(back);
  onMount && onMount(back, close);
  return { el: back, close };
}

export function confirmBox(text, { okText = t('done'), danger = false } = {}) {
  return new Promise((resolve) => {
    const m = modal({ title: t('appName'), body: `<p style="margin:0 0 8px">${esc(text)}</p>`,
      foot: `<button class="btn btn-ghost" data-close>${t('cancel')}</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="cb-ok">${esc(okText)}</button>` });
    m.el.querySelector('#cb-ok').onclick = () => { m.close(); resolve(true); };
    m.el.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => resolve(false)));
  });
}

export function fmtSize(n) { return n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`; }
export function linkify(text) {
  return esc(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}

// ---- sounds (generated, no files needed)
let ac;
function tone(freqs, dur, gain = 0.06) {
  ac = ac || new (window.AudioContext || window.webkitAudioContext)();
  const g = ac.createGain(); g.gain.value = gain; g.connect(ac.destination);
  freqs.forEach((f) => { const o = ac.createOscillator(); o.frequency.value = f; o.type = 'sine'; o.connect(g); o.start(); o.stop(ac.currentTime + dur); });
}
let ringTimer = null;
export function startRing(outgoing = false) {
  stopRing();
  const play = () => (outgoing ? tone([440, 480], 1.2, 0.04) : (tone([660, 880], 0.35), setTimeout(() => tone([660, 880], 0.35), 450)));
  play(); ringTimer = setInterval(play, outgoing ? 3500 : 2200);
}
export function stopRing() { clearInterval(ringTimer); ringTimer = null; }
export function blip() { try { tone([880], 0.12, 0.04); } catch { /* ignore */ } }

export function notify(title, body) {
  if (document.hasFocus() || !('Notification' in window)) return;
  if (Notification.permission === 'granted') new Notification(title, { body, icon: '/assets/favicon.png' });
}
