// 收尾清理：删除 uitest 审计行 + 本批复核登录行；.env 权限 644 → 600
// 顺序：快照 → 登录取 token → 判定删除（含登录行）→ 复用 token 复核 → chmod
import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.BASE || 'https://127.0.0.1:3000';
const DB_FILE = '/opt/pick-platform/server/data/app.db';
const ENV_FILE = '/opt/pick-platform/server/.env';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const readEnv = (f) => {
  const out = {};
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
};
const env = readEnv(ENV_FILE);

const req = async (p, o = {}) => {
  const r = await fetch(BASE + p, { ...o, headers: { 'User-Agent': UA, ...(o.headers || {}) } });
  let d = null;
  if ((r.headers.get('content-type') || '').includes('json')) d = await r.json().catch(() => null);
  return { s: r.status, d };
};

const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const BAK = `/root/app.db.bak-${ts}`;
const DUMP = `/root/audit-removed2-${ts}.json`;

// ---------- 1. 快照 ----------
{
  const db = new DatabaseSync(DB_FILE);
  db.exec(`VACUUM INTO '${BAK}'`);
  db.close();
}
console.log(`SNAPSHOT ${BAK} bytes=${fs.statSync(BAK).size} sha256=${crypto.createHash('sha256').update(fs.readFileSync(BAK)).digest('hex')}`);

// ---------- 2. 先登录（token 供复核；该行随后同批删除） ----------
const login = await req('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: env.ADMIN_NICKNAME, password: env.ADMIN_PASSWORD }) });
if (!login.d || !login.d.token) { console.log(`FAIL 管理员登录 ${login.s}，终止（未做任何改动）`); process.exit(1); }
const AH = { Authorization: `Bearer ${login.d.token}` };

// ---------- 3. 判定 + 取证 + 删除 ----------
const db = new DatabaseSync(DB_FILE);
const before = db.prepare('SELECT * FROM audit_logs ORDER BY id').all();
const isTarget = (r) => /^uitest/i.test(r.actor_name || '') || r.actor_ip === '127.0.0.1' || r.target === 'user:7';
const delRows = before.filter(isTarget);
const keepRows = before.filter(r => !isTarget(r));
fs.writeFileSync(DUMP, JSON.stringify(delRows, null, 1));
console.log(`DUMP ${DUMP} rows=${delRows.length} ids=${delRows.map(r => r.id).join(',')}`);
console.log(`BEFORE total=${before.length} delete=${delRows.length} keep=${keepRows.length}`);
const ids = delRows.map(r => r.id);
const rc = db.prepare(`DELETE FROM audit_logs WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
console.log(`DELETE changes=${rc.changes} (期望 ${ids.length})`);

const after = db.prepare('SELECT * FROM audit_logs ORDER BY id').all();
const afterKeep = after.filter(r => !isTarget(r));
const norm = rows => crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
console.log(`AFTER total=${after.length} keep=${afterKeep.length} uitest_left=${after.filter(r => /^uitest/i.test(r.actor_name || '')).length}`);
console.log(`KEEP_HASH equal=${norm(keepRows) === norm(afterKeep)}`);
db.close();

// ---------- 4. .env 权限 600 ----------
const permBefore = (fs.statSync(ENV_FILE).mode & 0o777).toString(8);
const envKeysBefore = Object.keys(env).sort().join(',');
fs.chmodSync(ENV_FILE, 0o600);
const permAfter = (fs.statSync(ENV_FILE).mode & 0o777).toString(8);
const envAfter = readEnv(ENV_FILE);
const envKeysAfter = Object.keys(envAfter).sort().join(',');
console.log(`ENV perms ${permBefore} -> ${permAfter} keys_unchanged=${envKeysBefore === envKeysAfter} JWT_len=${(envAfter.JWT_SECRET || '').length} SIGN_len=${(envAfter.IMG_SIGN_KEY || '').length} ACCEL=${envAfter.IMG_ACCEL}`);

// ---------- 5. 接口复核（复用 token） ----------
const audits = await req('/api/admin/audits', { headers: AH });
const analytics = await req('/api/admin/analytics', { headers: AH });
const stats = await req('/api/admin/stats', { headers: AH });
const home = await fetch(BASE + '/', { headers: { 'User-Agent': UA } });
const health = await req('/api/health');
const auditRows = Array.isArray(audits.d) ? audits.d.length : ((audits.d && (audits.d.items || audits.d.rows)) || []).length;
console.log(`API audits=${audits.s} rows=${auditRows} analytics=${analytics.s} stats=${stats.s} home=${home.status} health=${health.s}`);

const checks = [
  ['删除行数正确', rc.changes === ids.length],
  ['总数 47 → 46', before.length === 47 && after.length === 46],
  ['uitest 行已清零', after.filter(r => /^uitest/i.test(r.actor_name || '')).length === 0],
  ['保留行逐字段一致', norm(keepRows) === norm(afterKeep)],
  ['.env 权限 600', permAfter === '600'],
  ['.env 键不变', envKeysBefore === envKeysAfter],
  ['IMG_SIGN_KEY/JWT 未变长', (envAfter.IMG_SIGN_KEY || '').length === 64 && (envAfter.JWT_SECRET || '').length === 64],
  ['审计接口 200（46 行）', audits.s === 200 && auditRows === 46],
  ['分析接口 200', analytics.s === 200],
  ['统计接口 200', stats.s === 200],
  ['首页 200', home.status === 200],
  ['健康接口 200', health.s === 200],
  ['取证文件已生成', fs.existsSync(DUMP) && fs.statSync(DUMP).size > 200],
];
let fail = 0;
for (const [n, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} | ${n}`); if (!ok) fail++; }
console.log(`SUMMARY ${checks.length - fail}/${checks.length}`);
process.exit(fail ? 1 : 0);
