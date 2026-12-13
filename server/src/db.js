'use strict';
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

const db = new DatabaseSync(config.paths.db);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  email TEXT,
  department TEXT,
  title TEXT,
  phone TEXT,
  password_hash TEXT,
  source TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local','ldap')),
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  language TEXT NOT NULL DEFAULT 'ar',
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login TEXT
);
CREATE INDEX IF NOT EXISTS users_email ON users(email COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS meetings (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  organizer_id INTEGER NOT NULL REFERENCES users(id),
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  is_instant INTEGER NOT NULL DEFAULT 0,
  allow_guests INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','cancelled')),
  sequence INTEGER NOT NULL DEFAULT 0,
  reminder_sent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (end_at > start_at)
);
CREATE INDEX IF NOT EXISTS meetings_start ON meetings(start_at);
CREATE INDEX IF NOT EXISTS meetings_organizer ON meetings(organizer_id);

CREATE TABLE IF NOT EXISTS meeting_participants (
  id INTEGER PRIMARY KEY,
  meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  email TEXT,
  name TEXT,
  UNIQUE (meeting_id, user_id),
  UNIQUE (meeting_id, email)
);
CREATE INDEX IF NOT EXISTS mp_user ON meeting_participants(user_id);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('direct','group')),
  title TEXT,
  direct_key TEXT UNIQUE,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_message_at TEXT
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  last_read_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX IF NOT EXISTS cm_user ON conversation_members(user_id);

CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  uploader_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL DEFAULT '',
  file_id INTEGER REFERENCES files(id),
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','file','call')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS messages_conv ON messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS call_logs (
  id INTEGER PRIMARY KEY,
  room TEXT NOT NULL,
  caller_id INTEGER NOT NULL REFERENCES users(id),
  callee_id INTEGER REFERENCES users(id),
  conversation_id INTEGER REFERENCES conversations(id),
  video INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing','answered','declined','missed','cancelled','ended')),
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  answered_at TEXT,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS calls_caller ON call_logs(caller_id);
CREATE INDEX IF NOT EXISTS calls_callee ON call_logs(callee_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
const one = (sql, ...p) => db.prepare(sql).get(...p);
const all = (sql, ...p) => db.prepare(sql).all(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

function audit(userId, action, detail, ip) {
  try { run('INSERT INTO audit_log (user_id, action, detail, ip) VALUES (?,?,?,?)', userId ?? null, action, detail ? JSON.stringify(detail) : null, ip ?? null); }
  catch (e) { console.error('[audit] failed', e.message); }
}

module.exports = { db, tx, one, all, run, audit };

// v1.3: co-organizers
if (!db.prepare('PRAGMA table_info(meeting_participants)').all().some((c) => c.name === 'cohost')) {
  db.exec('ALTER TABLE meeting_participants ADD COLUMN cohost INTEGER NOT NULL DEFAULT 0');
}
// Organizer, admin or co-organizer of a meeting row.
module.exports.isMeetingHost = (m, user) => !!m && !!user && (user.role === 'admin' || m.organizer_id === user.id
  || !!one('SELECT 1 FROM meeting_participants WHERE meeting_id=? AND user_id=? AND cohost=1', m.id, user.id));

db.exec(`CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by INTEGER
);`);

db.exec(`CREATE TABLE IF NOT EXISTS recordings (
  id TEXT PRIMARY KEY,
  meeting_id INTEGER REFERENCES meetings(id) ON DELETE SET NULL,
  meeting_code TEXT,
  title TEXT NOT NULL,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  ext TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  next_seq INTEGER NOT NULL DEFAULT 0,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'recording',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS recordings_owner ON recordings(owner_id);
CREATE INDEX IF NOT EXISTS recordings_meeting ON recordings(meeting_id);`);
