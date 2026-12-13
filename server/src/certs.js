'use strict';
// HTTPS certificate management from the admin console: show the active certificate, replace it with one issued by
// your organization's CA (PFX or PEM), apply it without a restart, and export the current one for distribution by GPO.
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const { X509Certificate, createPrivateKey } = require('crypto');
const config = require('./config');

let server = null; // the https.Server, set by index.js
let current = null; // { opts, ctx }

function setServer(s, opts) {
  server = s;
  try { current = { opts, ctx: tls.createSecureContext(opts) }; } catch { current = null; }
}

const certDir = () => path.dirname(config.paths.configFile);
const publicHost = () => { try { return new URL(config.publicUrl).hostname; } catch { return ''; } };

function describe(ctx) {
  const der = ctx && ctx.context && ctx.context.getCertificate && ctx.context.getCertificate();
  if (!der) return null;
  const x = new X509Certificate(der);
  const host = publicHost();
  const cn = (s) => ((s || '').match(/CN=([^\n,]+)/) || [])[1] || s;
  return {
    subject: cn(x.subject), issuer: cn(x.issuer), selfSigned: x.subject === x.issuer,
    names: (x.subjectAltName || '').split(',').map((s) => s.trim().replace(/^(DNS|IP Address):/, '')).filter(Boolean),
    validFrom: new Date(x.validFrom).toISOString(), validTo: new Date(x.validTo).toISOString(),
    expired: new Date(x.validTo) < new Date(), fingerprint: x.fingerprint256,
    host, hostMatches: host ? !!(require('net').isIP(host) ? x.checkIP(host) : x.checkHost(host)) : null,
  };
}

function info() {
  return { https: !!config.https.enabled, port: config.https.port, cert: current ? describe(current.ctx) : null };
}

// Build TLS options from an upload. Throws Error(code) with a code the UI can translate.
function buildOptions({ pfx, passphrase, cert, key, chain, keyPassphrase }) {
  let opts;
  if (pfx) opts = { pfx, passphrase: passphrase || undefined };
  else if (cert && key) {
    const pem = (b) => /-----BEGIN/.test(b.toString('latin1')) ? b.toString('latin1') : null;
    const c = pem(cert); const k = pem(key);
    if (!c) throw new Error('cert_not_pem');
    if (!k) throw new Error('key_not_pem');
    let plainKey = k;
    if (/ENCRYPTED/.test(k)) {
      try { plainKey = createPrivateKey({ key: k, passphrase: keyPassphrase || '' }).export({ type: 'pkcs8', format: 'pem' }); } catch { throw new Error('bad_password'); }
    }
    opts = { cert: chain && pem(chain) ? `${c.trim()}\n${pem(chain).trim()}\n` : c, key: plainKey };
  } else throw new Error('missing_files');
  let ctx;
  try { ctx = tls.createSecureContext(opts); } catch (e) {
    const m = String(e.message || e);
    if (/mac verify|bad decrypt|password|pkcs12/i.test(m)) throw new Error('bad_password');
    if (/key values mismatch|private key does not match/i.test(m)) throw new Error('key_mismatch');
    if (/no start line|bad base64|asn1|wrong tag|unsupported/i.test(m)) throw new Error('bad_format');
    throw new Error('invalid_cert');
  }
  const d = describe(ctx);
  if (!d) throw new Error('invalid_cert');
  if (d.expired) throw new Error('expired');
  return { opts, ctx, d };
}

// Validate, save next to config.json, update config.json and apply live.
function install(files, { force = false } = {}) {
  const { opts, ctx, d } = buildOptions(files);
  if (d.hostMatches === false && !force) { const e = new Error('host_mismatch'); e.detail = d; throw e; }
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const dir = certDir(); fs.mkdirSync(dir, { recursive: true });
  const https = {};
  if (opts.pfx) {
    const p = path.join(dir, `uploaded-${stamp}.pfx`);
    fs.writeFileSync(p, opts.pfx, { mode: 0o600 });
    Object.assign(https, { pfxPath: p.replace(/\\/g, '/'), pfxPassphrase: opts.passphrase || '', certPath: '', keyPath: '' });
  } else {
    const c = path.join(dir, `uploaded-${stamp}.crt`); const k = path.join(dir, `uploaded-${stamp}.key`);
    fs.writeFileSync(c, opts.cert); fs.writeFileSync(k, opts.key, { mode: 0o600 });
    Object.assign(https, { certPath: c.replace(/\\/g, '/'), keyPath: k.replace(/\\/g, '/'), pfxPath: '', pfxPassphrase: '' });
  }
  // persist into config.json (keeps every other setting)
  const file = config.paths.configFile;
  let cfg = {};
  if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  cfg.https = { ...(cfg.https || {}), ...https };
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2)); fs.renameSync(tmp, file);
  Object.assign(config.https, https);
  // apply without restart: new TLS handshakes use the new certificate
  let applied = false;
  if (server && config.https.enabled) { server.setSecureContext(opts); current = { opts, ctx }; applied = true; }
  return { applied, cert: d };
}

function exportPem() {
  const der = current && current.ctx.context.getCertificate();
  if (!der) return null;
  return new X509Certificate(der).toString();
}

module.exports = { setServer, info, install, exportPem };
