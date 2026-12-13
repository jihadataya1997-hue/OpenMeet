'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = process.env.OM_CONFIG || path.join(ROOT, 'config.json');
const DATA_DIR = process.env.OM_DATA || path.join(ROOT, 'data');

function deepMerge(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object'
      ? deepMerge(base[k], v) : v;
  }
  return out;
}

const defaults = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.example.json'), 'utf8'));
let user = {};
if (fs.existsSync(CONFIG_PATH)) {
  user = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, ''));
} else {
  console.warn(`[config] ${CONFIG_PATH} not found, using defaults (development mode)`);
  user = { https: { enabled: false }, http: { port: 8080, redirectToHttps: false }, publicUrl: 'http://localhost:8080',
    jwtSecret: 'dev-secret', livekit: { apiKey: 'devkey', apiSecret: 'devsecret-devsecret-devsecret-0123' } };
}
const config = deepMerge(defaults, user);
config.publicUrl = String(config.publicUrl).replace(/\/+$/, '');
config.paths = {
  root: ROOT,
  data: DATA_DIR,
  uploads: path.join(DATA_DIR, 'uploads'),
  db: path.join(DATA_DIR, 'openmeet.db'),
  web: process.env.OM_WEB || path.resolve(ROOT, '..', 'web'),
  configFile: CONFIG_PATH,
};
fs.mkdirSync(config.paths.uploads, { recursive: true });

if (/GENERATED_AT_INSTALL|^dev-secret$/.test(config.jwtSecret)) {
  console.warn('[config] WARNING: jwtSecret is not set to a strong random value');
}
module.exports = config;
