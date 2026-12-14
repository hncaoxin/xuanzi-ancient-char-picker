import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/opt/pick-platform/server/data/app.db', { readOnly: true });
const rows = db.prepare('SELECT id, actor_role, actor_id, actor_name, action, target, meta, created_at, actor_ip FROM audit_logs ORDER BY id').all();
const auto = (r) =>
  /^(deploy_smoke|imgload|status_repro)/.test(r.actor_name || '') ||
  /^user:(1[3-9]|2[0-9])$/.test(r.target || '') ||
  r.actor_ip === '127.0.0.1';
for (const r of rows) {
  console.log([String(r.id).padStart(3), r.actor_role, r.actor_name, r.action, r.target, r.actor_ip || '-', r.created_at, auto(r) ? 'AUTO' : 'KEEP'].join(' | '));
}
console.log('TOTAL', rows.length, 'AUTO', rows.filter(auto).length, 'KEEP', rows.filter(r => !auto(r)).length);
db.close();
