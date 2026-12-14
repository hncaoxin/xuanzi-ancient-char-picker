import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const BASE = process.env.BASE || 'https://127.0.0.1:3000';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const env = {};
for (const line of fs.readFileSync('/opt/pick-platform/server/.env', 'utf8').split(/\r?\n/)) {
  if (!line || line.startsWith('#')) continue;
  const i = line.indexOf('=');
  if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}
const req = async (p, o = {}) => {
  const r = await fetch(BASE + p, { ...o, headers: { 'User-Agent': UA, ...(o.headers || {}) } });
  let d = null;
  if ((r.headers.get('content-type') || '').includes('json')) d = await r.json().catch(() => null);
  return { s: r.status, d };
};
const login = await req('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: env.ADMIN_NICKNAME, password: env.ADMIN_PASSWORD }) });
const AH = { Authorization: `Bearer ${login.d.token}` };
const stats = await req('/api/admin/stats', { headers: AH });
const analytics = await req('/api/admin/analytics', { headers: AH });
const audits = await req('/api/admin/audits', { headers: AH });
const overview = await req('/api/admin/overview', { headers: AH });
console.log('stats', stats.s, 'analytics', analytics.s, 'audits', audits.s, 'overview', overview.s);
console.log('analytics.kpi', JSON.stringify(analytics.d && analytics.d.kpi));
console.log('analytics.profile', JSON.stringify(analytics.d && analytics.d.profile).slice(0, 300));
const db = new DatabaseSync('/opt/pick-platform/server/data/app.db', { readOnly: true });
const testRows = db.prepare(`SELECT COUNT(*) c FROM audit_logs
  WHERE actor_name LIKE 'deploy_smoke%' OR actor_name LIKE 'imgload%' OR actor_name LIKE 'status_repro%'
     OR target IN (SELECT 'user:'||id FROM users WHERE nickname LIKE 'deploy_smoke%')`).get().c;
const all = db.prepare('SELECT COUNT(*) c FROM audit_logs').get().c;
const byIp = db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE actor_ip='127.0.0.1'").get().c;
console.log(JSON.stringify({ auditTotal: all, loopbackRows: byIp, testAccountRelated: testRows }));
console.log('lastAudits', JSON.stringify(db.prepare('SELECT id,action,target,actor_name,created_at FROM audit_logs ORDER BY id DESC LIMIT 4').all()));
db.close();
