'use strict';
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Client } = require('ldapts');
const config = require('./config');
const { one, run, all, audit } = require('./db');

const COOKIE = 'om_token';

function publicUser(u) {
  if (!u) return null;
  return { id: u.id, username: u.username, displayName: u.display_name, email: u.email, department: u.department,
    title: u.title, phone: u.phone, role: u.role, source: u.source, language: u.language };
}

function issueToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, { expiresIn: `${config.sessionHours}h` });
}

function tokenFromReq(req) {
  const h = req.headers.authorization || '';
  if (h.startsWith('Bearer ')) return h.slice(7);
  const c = req.headers.cookie || '';
  const m = c.split(/;\s*/).find((p) => p.startsWith(COOKIE + '='));
  return m ? decodeURIComponent(m.slice(COOKIE.length + 1)) : null;
}

function userFromToken(token) {
  if (!token) return null;
  try {
    const p = jwt.verify(token, config.jwtSecret);
    const u = one('SELECT * FROM users WHERE id = ?', p.sub);
    return u && !u.disabled ? u : null;
  } catch { return null; }
}

function requireAuth(req, res, next) {
  const u = userFromToken(tokenFromReq(req));
  if (!u) return res.status(401).json({ error: 'unauthorized' });
  req.user = u;
  next();
}
function requireAdmin(req, res, next) {
  requireAuth(req, res, () => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'forbidden' })));
}

// ---------------- LDAP / Active Directory ----------------
const ldapCfg = () => config.auth.ldap;
const escapeFilter = (s) => String(s).replace(/[\\*()\0]/g, (c) => '\\' + c.charCodeAt(0).toString(16).padStart(2, '0'));
const LDAP_ATTRS = ['sAMAccountName', 'displayName', 'cn', 'mail', 'department', 'title', 'telephoneNumber', 'memberOf', 'userPrincipalName', 'distinguishedName'];

function ldapClient(c = ldapCfg()) {
  return new Client({ url: c.url, timeout: 10000, connectTimeout: 10000,
    tlsOptions: c.url.startsWith('ldaps') ? { rejectUnauthorized: !!c.tlsRejectUnauthorized } : undefined });
}
const first = (v) => (Array.isArray(v) ? v[0] : v) || null;
const groupsOf = (e) => [].concat(e.memberOf || []).map((g) => String(g).toLowerCase());

function upsertLdapUser(entry, role) {
  const username = String(first(entry.sAMAccountName)).toLowerCase();
  const fields = {
    display_name: first(entry.displayName) || first(entry.cn) || username,
    email: first(entry.mail), department: first(entry.department), title: first(entry.title), phone: first(entry.telephoneNumber),
  };
  const existing = one('SELECT * FROM users WHERE username = ?', username);
  if (existing) {
    if (existing.source !== 'ldap') return existing; // never overwrite a local account with the same name
    run(`UPDATE users SET display_name=?, email=?, department=?, title=?, phone=?${role ? ', role=?' : ''} WHERE id=?`,
      fields.display_name, fields.email, fields.department, fields.title, fields.phone, ...(role ? [role] : []), existing.id);
    return one('SELECT * FROM users WHERE id=?', existing.id);
  }
  const r = run(`INSERT INTO users (username, display_name, email, department, title, phone, source, role, language)
    VALUES (?,?,?,?,?,?,'ldap',?,?)`, username, fields.display_name, fields.email, fields.department, fields.title, fields.phone,
    role || 'user', config.defaultLanguage);
  return one('SELECT * FROM users WHERE id=?', r.lastInsertRowid);
}

async function ldapLogin(username, password) {
  const c = ldapCfg();
  const plain = username.includes('\\') ? username.split('\\')[1] : username.split('@')[0];
  const client = ldapClient();
  try {
    // 1) service bind to locate user DN
    await client.bind(c.bindDN, c.bindPassword);
    const { searchEntries } = await client.search(c.baseDN, {
      scope: 'sub', filter: c.userFilter.replace('{{username}}', escapeFilter(plain)), attributes: LDAP_ATTRS, sizeLimit: 2,
    });
    if (searchEntries.length !== 1) return { ok: false, reason: 'not_found' };
    const entry = searchEntries[0];
    // 2) bind as the user to verify the password
    const userClient = ldapClient();
    try { await userClient.bind(entry.dn, password); }
    catch { return { ok: false, reason: 'bad_password' }; }
    finally { await userClient.unbind().catch(() => {}); }
    const groups = groupsOf(entry);
    if (c.allowedGroupDN && !groups.includes(c.allowedGroupDN.toLowerCase())) return { ok: false, reason: 'not_in_group' };
    const role = c.adminGroupDN && groups.includes(c.adminGroupDN.toLowerCase()) ? 'admin' : 'user';
    return { ok: true, user: upsertLdapUser(entry, role) };
  } finally { await client.unbind().catch(() => {}); }
}

async function syncDirectory() {
  const c = ldapCfg();
  if (!c.enabled) return { synced: 0, skipped: 'ldap disabled' };
  const client = ldapClient();
  let synced = 0;
  try {
    await client.bind(c.bindDN, c.bindPassword);
    let filter = '(&(objectCategory=person)(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))';
    if (c.allowedGroupDN) filter = `(&${filter}(memberOf=${escapeFilter(c.allowedGroupDN)}))`;
    const { searchEntries } = await client.search(c.baseDN, { scope: 'sub', filter, attributes: LDAP_ATTRS, paged: { pageSize: 500 } });
    const seen = new Set();
    for (const e of searchEntries) {
      if (!first(e.sAMAccountName)) continue;
      const role = c.adminGroupDN && groupsOf(e).includes(c.adminGroupDN.toLowerCase()) ? 'admin' : 'user';
      const u = upsertLdapUser(e, role);
      seen.add(u.id); synced++;
    }
    // disable AD users that disappeared / were disabled in AD
    for (const u of all("SELECT id FROM users WHERE source='ldap' AND disabled=0")) {
      if (!seen.has(u.id)) run('UPDATE users SET disabled=1 WHERE id=?', u.id);
    }
    for (const id of seen) run('UPDATE users SET disabled=0 WHERE id=?', id);
  } finally { await client.unbind().catch(() => {}); }
  console.log(`[ldap] directory sync: ${synced} users`);
  return { synced };
}

/** Admin console: verify LDAP settings without saving them. */
async function testLdap(c, testUser, testPassword) {
  const steps = [];
  const client = ldapClient(c);
  try {
    await client.bind(c.bindDN, c.bindPassword);
    steps.push({ ok: true, step: 'bind', detail: c.bindDN });
    const { searchEntries } = await client.search(c.baseDN, { scope: 'sub', filter: '(&(objectCategory=person)(objectClass=user))', attributes: ['sAMAccountName', 'displayName'], sizeLimit: 5 }).catch((e) => {
      if (/size limit/i.test(e.message)) return { searchEntries: [{}, {}, {}, {}, {}] }; throw e; });
    steps.push({ ok: true, step: 'search', detail: `${searchEntries.length >= 5 ? '5+' : searchEntries.length} users under ${c.baseDN}` });
    if (c.allowedGroupDN) {
      const g = await client.search(c.allowedGroupDN, { scope: 'base', attributes: ['cn'] }).catch(() => ({ searchEntries: [] }));
      steps.push({ ok: g.searchEntries.length === 1, step: 'allowedGroup', detail: c.allowedGroupDN });
    }
    if (c.adminGroupDN) {
      const g = await client.search(c.adminGroupDN, { scope: 'base', attributes: ['cn'] }).catch(() => ({ searchEntries: [] }));
      steps.push({ ok: g.searchEntries.length === 1, step: 'adminGroup', detail: c.adminGroupDN });
    }
    if (testUser) {
      const plain = testUser.includes('\\') ? testUser.split('\\')[1] : testUser.split('@')[0];
      const r = await client.search(c.baseDN, { scope: 'sub', filter: c.userFilter.replace('{{username}}', escapeFilter(plain)), attributes: LDAP_ATTRS, sizeLimit: 2 });
      const e = r.searchEntries[0];
      if (!e) steps.push({ ok: false, step: 'user', detail: `${plain} not found` });
      else {
        steps.push({ ok: true, step: 'user', detail: `${first(e.displayName) || plain} <${first(e.mail) || '-'}> ${first(e.department) || ''}` });
        if (testPassword) {
          const uc = ldapClient(c);
          try { await uc.bind(e.dn, testPassword); steps.push({ ok: true, step: 'password', detail: 'OK' }); }
          catch (err) { steps.push({ ok: false, step: 'password', detail: err.message }); }
          finally { await uc.unbind().catch(() => {}); }
        }
      }
    }
  } catch (e) {
    steps.push({ ok: false, step: steps.length ? 'search' : 'bind', detail: e.message });
  } finally { await client.unbind().catch(() => {}); }
  return { ok: steps.every((x) => x.ok), steps };
}

// ---------------- login ----------------
const attempts = new Map(); // simple brute-force throttle per username+ip
function throttled(key) {
  const a = attempts.get(key);
  const sec = config.security || {};
  return a && a.count >= (sec.lockoutAttempts || 5) && Date.now() - a.last < (sec.lockoutMinutes || 5) * 60 * 1000;
}
function noteFail(key) {
  const a = attempts.get(key) || { count: 0, last: 0 };
  attempts.set(key, { count: a.count + 1, last: Date.now() });
}

async function login(username, password, ip) {
  username = String(username || '').trim();
  if (!username || !password) return { ok: false, reason: 'missing' };
  const key = username.toLowerCase() + '|' + ip;
  if (throttled(key)) return { ok: false, reason: 'locked' };

  const plain = (username.includes('\\') ? username.split('\\')[1] : username).toLowerCase();
  const local = one("SELECT * FROM users WHERE username = ? AND source='local'", plain);
  let result;
  if (local && config.auth.allowLocalAccounts) {
    result = local.password_hash && bcrypt.compareSync(password, local.password_hash) ? { ok: true, user: local } : { ok: false, reason: 'bad_password' };
  } else if (ldapCfg().enabled) {
    try { result = await ldapLogin(username, password); }
    catch (e) { console.error('[ldap] login error:', e.message); result = { ok: false, reason: 'directory_unavailable' }; }
  } else {
    result = { ok: false, reason: 'not_found' };
  }
  if (result.ok && result.user.disabled) result = { ok: false, reason: 'disabled' };
  if (!result.ok) { noteFail(key); audit(null, 'login_failed', { username, reason: result.reason }, ip); return result; }
  attempts.delete(key);
  run("UPDATE users SET last_login = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?", result.user.id);
  audit(result.user.id, 'login', { source: result.user.source }, ip);
  return { ok: true, user: result.user, token: issueToken(result.user) };
}

function createLocalUser({ username, displayName, email, password, role = 'user', department, title }) {
  const hash = bcrypt.hashSync(password, 11);
  const r = run(`INSERT INTO users (username, display_name, email, password_hash, source, role, department, title, language)
    VALUES (?,?,?,?, 'local', ?, ?, ?, ?)`, String(username).toLowerCase(), displayName, email || null, hash, role, department || null, title || null, config.defaultLanguage);
  return one('SELECT * FROM users WHERE id=?', r.lastInsertRowid);
}
function setPassword(userId, password) {
  run('UPDATE users SET password_hash=? WHERE id=?', bcrypt.hashSync(password, 11), userId);
}

module.exports = { COOKIE, login, requireAuth, requireAdmin, userFromToken, tokenFromReq, publicUser, issueToken,
  createLocalUser, setPassword, syncDirectory, testLdap };
