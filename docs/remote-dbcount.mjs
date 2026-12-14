import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/opt/pick-platform/server/data/app.db');
const tables = ['users', 'admins', 'characters', 'images', 'selections', 'progress', 'audit_logs'];
const out = {};
for (const t of tables) {
  try { out[t] = db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c; }
  catch (e) { out[t] = 'ERR:' + e.message; }
}
console.log(JSON.stringify(out));
