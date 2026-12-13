'use strict';
// Usage: node src/cli.js create-admin <username> <password> [Display Name] [email]
const [cmd, username, password, displayName, email] = process.argv.slice(2);
const { one, run } = require('./db');
const auth = require('./auth');
if (cmd === 'create-admin') {
  if (!username || !password || password.length < 8) { console.error('usage: create-admin <username> <password(min 8)> [display name] [email]'); process.exit(1); }
  const ex = one('SELECT * FROM users WHERE username=?', username);
  if (ex) { auth.setPassword(ex.id, password); run("UPDATE users SET role='admin', disabled=0 WHERE id=?", ex.id); console.log('updated existing user as admin'); }
  else { auth.createLocalUser({ username, password, displayName: displayName || username, email, role: 'admin' }); console.log('admin created'); }
} else { console.error('unknown command'); process.exit(1); }
