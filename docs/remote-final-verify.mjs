// 最终只读核查（不登录、不写库）：审计表干净度、.env 权限、公开接口
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const BASE = process.env.BASE || 'https://127.0.0.1:3000';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const DB_FILE = '/opt/pick-platform/server/data/app.db';
const ENV_FILE = '/opt/pick-platform/server/.env';

const db = new DatabaseSync(DB_FILE, { readOnly: true });
const rows = db.prepare('SELECT id, actor_role, actor_name, action, target, actor_ip, created_at FROM audit_logs ORDER BY id').all();
const users = db.prepare('SELECT id, nickname FROM users ORDER BY id').all();
const counts = {
  users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
  admins: db.prepare('SELECT COUNT(*) c FROM admins').get().c,
  characters: db.prepare('SELECT COUNT(*) c FROM characters').get().c,
  images: db.prepare('SELECT COUNT(*) c FROM images').get().c,
  selections: db.prepare('SELECT COUNT(*) c FROM selections').get().c,
  progress: db.prepare('SELECT COUNT(*) c FROM progress').get().c,
  audit_logs: rows.length,
};
db.close();

const uitest = rows.filter(r => /^uitest/i.test(r.actor_name || '')).length;
const autoNamed = rows.filter(r => /^(deploy_smoke|imgload|status_repro)/.test(r.actor_name || '')).length;
const v4loop = rows.filter(r => r.actor_ip === '127.0.0.1').length;
const v6loop = rows.filter(r => r.actor_ip === '::1').length;
const perm = (fs.statSync(ENV_FILE).mode & 0o777).toString(8);

const get = async (p) => { const r = await fetch(BASE + p, { headers: { 'User-Agent': UA } }); return r.status; };
const home = await get('/');
const health = await get('/api/health');
const metaRes = await fetch(BASE + '/api/meta', { headers: { 'User-Agent': UA } });
const meta = await metaRes.json().catch(() => null);

console.log('COUNTS ' + JSON.stringify(counts));
console.log('USERS ' + JSON.stringify(users));
console.log(`AUDIT uitest=${uitest} autoNamed=${autoNamed} loopbackV4=${v4loop} loopbackV6=${v6loop} total=${rows.length}`);
console.log('LAST5 ' + JSON.stringify(rows.slice(-5).map(r => [r.id, r.actor_name, r.action, r.target, r.actor_ip || '-', r.created_at])));
console.log(`ENV perm=${perm}`);
console.log(`API home=${home} health=${health} meta=${metaRes.status} meta.users=${meta && meta.users}`);

const checks = [
  ['uitest 行为 0', uitest === 0],
  ['自动化账号行为 0', autoNamed === 0],
  ['无 127.0.0.1 自动化行', v4loop === 0],
  ['users = 2', counts.users === 2],
  ['characters/images 不变', counts.characters === 3440 && counts.images === 86456],
  ['.env 权限 600', perm === '600'],
  ['首页 200', home === 200],
  ['健康接口 200', health === 200],
  ['meta 200 且 users=2', metaRes.status === 200 && meta && meta.users === counts.users],
];
let fail = 0;
for (const [n, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} | ${n}`); if (!ok) fail++; }
console.log(`SUMMARY ${checks.length - fail}/${checks.length}`);
process.exit(fail ? 1 : 0);
