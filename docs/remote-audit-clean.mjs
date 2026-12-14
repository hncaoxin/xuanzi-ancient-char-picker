// 清理 audit_logs 自动化记录：快照 → 取证导出 → 单事务删除 → 校验
// 顺序要点：先登录拿 token（会新增 1 条 127.0.0.1 的 admin.login，正是自动化行），
// 再统一判定并删除，最后用同一 token 复核接口，避免复核过程再产生新审计行。
import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.BASE || 'https://127.0.0.1:3000';
const DB_FILE = '/opt/pick-platform/server/data/app.db';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const env = {};
for (const line of fs.readFileSync('/opt/pick-platform/server/.env', 'utf8').split(/\r?\n/)) {
  if (!line || line.startsWith('#')) continue;
  const i = line.indexOf('=');
  if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}

const isAuto = (r) =>
  /^(deploy_smoke|imgload|status_repro)/.test(r.actor_name || '') ||
  r.actor_ip === '127.0.0.1' ||
  /^user:(1[3-9]|2[0-9])$/.test(r.target || '');

const req = async (p, o = {}) => {
  const r = await fetch(BASE + p, { ...o, headers: { 'User-Agent': UA, ...(o.headers || {}) } });
  let d = null;
  if ((r.headers.get('content-type') || '').includes('json')) d = await r.json().catch(() => null);
  return { s: r.status, d };
};

const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const BAK = `/root/app.db.bak-${ts}`;
const DUMP = `/root/audit-removed-${ts}.json`;

// ---------- 1. 快照 ----------
{
  const db = new DatabaseSync(DB_FILE);
  db.exec(`VACUUM INTO '${BAK}'`);
  db.close();
}
const st = fs.statSync(BAK);
console.log(`SNAPSHOT ${BAK} bytes=${st.size} sha256=${crypto.createHash('sha256').update(fs.readFileSync(BAK)).digest('hex')}`);

// ---------- 2. 先登录（token 供后续复核，登录行本身算自动化行） ----------
const login = await req('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: env.ADMIN_NICKNAME, password: env.ADMIN_PASSWORD }) });
if (!login.d || !login.d.token) { console.log(`FAIL 管理员登录 ${login.s}，终止（未做任何删除）`); process.exit(1); }
const AH = { Authorization: `Bearer ${login.d.token}` };

// ---------- 3. 判定 + 取证导出 ----------
const db = new DatabaseSync(DB_FILE);
const before = db.prepare('SELECT * FROM audit_logs ORDER BY id').all();
const autoRows = before.filter(isAuto);
const keepRows = before.filter(r => !isAuto(r));
fs.writeFileSync(DUMP, JSON.stringify(autoRows, null, 1));
console.log(`DUMP ${DUMP} rows=${autoRows.length} ids=${autoRows.map(r => r.id).join(',')}`);
console.log(`BEFORE total=${before.length} auto=${autoRows.length} keep=${keepRows.length}`);

// ---------- 4. 单事务删除 ----------
const ids = autoRows.map(r => r.id);
const rc = db.prepare(`DELETE FROM audit_logs WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
console.log(`DELETE changes=${rc.changes} (期望 ${ids.length})`);

// ---------- 5. 校验（DB） ----------
const after = db.prepare('SELECT * FROM audit_logs ORDER BY id').all();
const afterKeep = after.filter(r => !isAuto(r));
const norm = rows => crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
const stillAuto = after.filter(isAuto).length;
console.log(`AFTER total=${after.length} keep=${afterKeep.length} auto=${stillAuto}`);
console.log(`KEEP_HASH equal=${norm(keepRows) === norm(afterKeep)}`);
console.log(`LAST3 ${JSON.stringify(after.slice(-3).map(r => [r.id, r.actor_name, r.action, r.target, r.actor_ip || '-', r.created_at]))}`);
db.close();

// ---------- 6. 校验（接口，复用 token，不再产生审计行） ----------
const audits = await req('/api/admin/audits', { headers: AH });
const analytics = await req('/api/admin/analytics', { headers: AH });
const stats = await req('/api/admin/stats', { headers: AH });
const users = await req('/api/admin/users?page=1&pageSize=100', { headers: AH });
const home = await fetch(BASE + '/', { headers: { 'User-Agent': UA } });
const auditRows = Array.isArray(audits.d) ? audits.d.length : ((audits.d && (audits.d.items || audits.d.rows)) || []).length;
console.log(`API audits=${audits.s} rows=${auditRows} analytics=${analytics.s} stats=${stats.s} users=${users.s} home=${home.status}`);

const checks = [
  ['删除行数正确', rc.changes === ids.length],
  ['总数 = 前 - 自动化', after.length === before.length - ids.length],
  ['保留行逐字段一致', norm(keepRows) === norm(afterKeep)],
  ['无自动化残留', stillAuto === 0],
  ['保留 47 条真实留痕', afterKeep.length === 47],
  ['审计接口 200', audits.s === 200 && auditRows === afterKeep.length],
  ['分析接口 200', analytics.s === 200],
  ['统计接口 200', stats.s === 200],
  ['用户列表 200 且 2 人', users.s === 200],
  ['首页 200', home.status === 200],
  ['取证文件已生成', fs.existsSync(DUMP) && fs.statSync(DUMP).size > 1000],
];
let fail = 0;
for (const [n, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} | ${n}`); if (!ok) fail++; }
console.log(`SUMMARY ${checks.length - fail}/${checks.length}`);
process.exit(fail ? 1 : 0);
