'use strict';
// Usage: node src/backup.js <destination-folder>   (online, consistent copy of the SQLite database)
const path = require('path');
const fs = require('fs');
const { db } = require('./db');
const dest = process.argv[2];
if (!dest) { console.error('usage: backup.js <folder>'); process.exit(1); }
fs.mkdirSync(dest, { recursive: true });
const file = path.join(dest, 'openmeet.db').replace(/\\/g, '/').replace(/'/g, "''");
db.exec(`VACUUM INTO '${file}'`);
console.log('database copied to', file);
