'use strict';
// Runtime settings editable from the admin console. Stored in the `settings` table and merged over config.json.
const config = require('./config');
const { all, run } = require('./db');

const MASK = '••••••••';
// section -> field -> type. Only these can be changed from the UI.
const SCHEMA = {
  general: { root: true, fields: { serverName: 'str', publicUrl: 'url', timezone: 'str', defaultLanguage: ['ar', 'en'], sessionHours: 'int:1:168' } },
  ldap: { path: ['auth', 'ldap'], fields: { enabled: 'bool', url: 'str', tlsRejectUnauthorized: 'bool', domain: 'str', upnSuffix: 'str', baseDN: 'str', bindDN: 'str', bindPassword: 'secret', userFilter: 'str', allowedGroupDN: 'str', adminGroupDN: 'str', syncIntervalHours: 'int:1:168' } },
  auth: { path: ['auth'], fields: { allowLocalAccounts: 'bool' } },
  smtp: { path: ['smtp'], fields: { enabled: 'bool', host: 'str', port: 'int:1:65535', secure: 'bool', requireTLS: 'bool', user: 'str', password: 'secret', from: 'str', tlsRejectUnauthorized: 'bool' } },
  meetings: { path: ['meetings'], fields: { reminderMinutes: 'int:0:1440', allowGuestsByDefault: 'bool', maxParticipantsPerRoom: 'int:2:1000', defaultDurationMinutes: 'int:5:1440', recordingRetentionDays: 'int:0:3650' } },
  uploads: { path: ['uploads'], fields: { maxFileMB: 'int:1:2048' } },
  security: { path: ['security'], fields: { minPasswordLength: 'int:6:64', lockoutAttempts: 'int:3:50', lockoutMinutes: 'int:1:1440', blockedExtensions: 'str' } },
  features: { path: ['features'], fields: { chat: 'bool', fileSharing: 'bool', guests: 'bool', screenShare: 'bool', directCalls: 'bool', recording: 'bool', noiseSuppression: 'bool' } },
  branding: { path: ['branding'], fields: { orgNameAr: 'str', orgNameEn: 'str', productName: 'str', primary: 'color', accent: 'color', loginHeadlineAr: 'str', loginHeadlineEn: 'str', footerNote: 'str' } },
};

function target(section) {
  const s = SCHEMA[section];
  if (s.root) return config;
  let o = config;
  for (const k of s.path) { o[k] = o[k] || {}; o = o[k]; }
  return o;
}

function coerce(type, v) {
  if (Array.isArray(type)) { if (!type.includes(v)) throw new Error('invalid'); return v; }
  if (type === 'bool') return v === true || v === 'true' || v === 1;
  if (type.startsWith('int')) {
    const [, min, max] = type.split(':').map(Number); const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error('invalid'); return n;
  }
  if (type === 'color') { if (!/^#[0-9a-fA-F]{6}$/.test(v)) throw new Error('invalid'); return v; }
  if (type === 'url') { const u = new URL(String(v)); if (!/^https?:$/.test(u.protocol)) throw new Error('invalid'); return u.origin; }
  return String(v ?? '').slice(0, 2000);
}

const listeners = [];
function onChange(fn) { listeners.push(fn); }

function load() {
  for (const r of all('SELECT key, value FROM settings')) {
    const [section, field] = r.key.split('.');
    if (!SCHEMA[section] || !SCHEMA[section].fields[field]) continue;
    try { target(section)[field] = JSON.parse(r.value); } catch { /* ignore broken row */ }
  }
}

function get(section) {
  const t = target(section); const out = {};
  for (const [f, type] of Object.entries(SCHEMA[section].fields)) out[f] = type === 'secret' ? (t[f] ? MASK : '') : t[f];
  return out;
}
function getAll() { const o = {}; for (const s of Object.keys(SCHEMA)) o[s] = get(s); return o; }

/** returns the effective (unmasked) values for a section with `values` applied, without saving */
function preview(section, values) {
  const t = { ...target(section) };
  for (const [f, type] of Object.entries(SCHEMA[section].fields)) {
    if (!(f in values)) continue;
    if (type === 'secret' && values[f] === MASK) continue;
    t[f] = type === 'secret' ? String(values[f] ?? '') : coerce(type, values[f]);
  }
  return t;
}

function save(section, values, userId) {
  if (!SCHEMA[section]) throw new Error('unknown_section');
  const next = preview(section, values);
  const t = target(section);
  const changed = [];
  for (const f of Object.keys(SCHEMA[section].fields)) {
    if (!(f in values) || JSON.stringify(t[f]) === JSON.stringify(next[f])) continue;
    t[f] = next[f];
    run(`INSERT INTO settings (key, value, updated_by) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,
      updated_by=excluded.updated_by, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`, `${section}.${f}`, JSON.stringify(next[f]), userId ?? null);
    changed.push(f);
  }
  if (changed.length) listeners.forEach((fn) => { try { fn(section, changed); } catch (e) { console.error('[settings]', e); } });
  return changed;
}

load();
module.exports = { SCHEMA, MASK, get, getAll, save, preview, onChange };
