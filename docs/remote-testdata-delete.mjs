// 生产测试账号清理：快照备份 → 基线 → 走应用接口删除 → 校验
// 用法：BASE=https://127.0.0.1:3000 NODE_TLS_REJECT_UNAUTHORIZED=0 node /tmp/testdata-delete.mjs
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.BASE || 'https://127.0.0.1:3000';
const ENV_FILE = process.env.ENV_FILE || '/opt/pick-platform/server/.env';
const DB_FILE = process.env.DB_FILE || '/opt/pick-platform/server/data/app.db';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const TARGET_ID = Number(process.env.TARGET_ID || 13);

function readEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}
const env = { ...process.env, ...readEnv(ENV_FILE) };

const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const BAK = `/root/app.db.bak-${ts}`;

// ---------- 1. 快照备份 ----------
{
  const db = new DatabaseSync(DB_FILE);
  db.exec(`VACUUM INTO '${BAK}'`);
  db.close();
  const st = fs.statSync(BAK);
  const crypto = await import('node:crypto');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(BAK)).digest('hex');
  console.log(`SNAPSHOT ${BAK} bytes=${st.size} sha256=${sha}`);
}

// ---------- 2. 基线 ----------
const snap = () => {
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  const c = (sql, ...p) => db.prepare(sql).get(...p).c;
  const out = {
    users: c('SELECT COUNT(*) c FROM users'),
    admins: c('SELECT COUNT(*) c FROM admins'),
    characters: c('SELECT COUNT(*) c FROM characters'),
    images: c('SELECT COUNT(*) c FROM images'),
    selections: c('SELECT COUNT(*) c FROM selections'),
    progress: c('SELECT COUNT(*) c FROM progress'),
    auditLogs: c('SELECT COUNT(*) c FROM audit_logs'),
    orphans: c('SELECT (SELECT COUNT(*) FROM selections WHERE user_id NOT IN (SELECT id FROM users)) + (SELECT COUNT(*) FROM progress WHERE user_id NOT IN (SELECT id FROM users)) c'),
    target: {
      user: c('SELECT COUNT(*) c FROM users WHERE id=?', TARGET_ID),
      sel: c('SELECT COUNT(*) c FROM selections WHERE user_id=?', TARGET_ID),
      prg: c('SELECT COUNT(*) c FROM progress WHERE user_id=?', TARGET_ID),
    },
    keep: db.prepare('SELECT u.id, u.nickname, (SELECT COUNT(*) FROM selections s WHERE s.user_id=u.id) sel, (SELECT COUNT(*) FROM progress p WHERE p.user_id=u.id) prg FROM users u WHERE u.id IN (1,8) ORDER BY u.id').all(),
  };
  db.close();
  return out;
};

const before = snap();
console.log('BEFORE ' + JSON.stringify(before));

// ---------- 3. 走应用接口删除 ----------
async function req(path, opts = {}) {
  const headers = { 'User-Agent': UA, ...(opts.headers || {}) };
  const res = await fetch(BASE + path, { ...opts, headers });
  let data = null;
  if ((res.headers.get('content-type') || '').includes('json')) data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

const login = await req('/api/admin/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: env.ADMIN_NICKNAME, password: env.ADMIN_PASSWORD }),
});
const token = login.data && login.data.token;
if (!token) { console.log(`FAIL 管理员登录 status=${login.status}，终止（未删除任何数据）`); process.exit(1); }
const AH = { Authorization: `Bearer ${token}` };

const usersBefore = await req('/api/admin/users?page=1&pageSize=100', { headers: AH });
const listBefore = Array.isArray(usersBefore.data) ? usersBefore.data : (usersBefore.data && (usersBefore.data.items || usersBefore.data.users)) || [];
console.log(`ADMIN_USERS_BEFORE total=${listBefore.length} ids=${listBefore.map(u => u.id).join(',')}`);

const del = await req('/api/admin/users/' + TARGET_ID, { method: 'DELETE', headers: AH });
console.log(`DELETE /api/admin/users/${TARGET_ID} -> status=${del.status} body=${JSON.stringify(del.data)}`);
if (!del.ok) { console.log('FAIL 删除失败，未做任何其它改动'); process.exit(2); }

// ---------- 4. 校验 ----------
const after = snap();
console.log('AFTER ' + JSON.stringify(after));

const usersAfter = await req('/api/admin/users?page=1&pageSize=100', { headers: AH });
const listAfter = Array.isArray(usersAfter.data) ? usersAfter.data : (usersAfter.data && (usersAfter.data.items || usersAfter.data.users)) || [];
console.log(`ADMIN_USERS_AFTER total=${listAfter.length} nicknames=${listAfter.map(u => u.nickname).join(',')}`);

const meta = await req('/api/meta');
const home = await fetch(BASE + '/', { headers: { 'User-Agent': UA } });
const admin = await fetch(BASE + '/admin/', { headers: { 'User-Agent': UA } });

const checks = [
  ['快照存在', fs.existsSync(BAK) && fs.statSync(BAK).size > 100000],
  ['用户数 3 → 2', before.users === 3 && after.users === 2],
  ['目标账号已删除', before.target.user === 1 && after.target.user === 0],
  ['目标 selections 已清理', before.target.sel === 1 && after.target.sel === 0],
  ['目标 progress 已清理', before.target.prg === 2 && after.target.prg === 0],
  ['孤儿行 0', after.orphans === 0],
  ['真实用户数据不变', JSON.stringify(before.keep) === JSON.stringify(after.keep)],
  ['characters 不变', before.characters === after.characters],
  ['images 不变', before.images === after.images],
  ['admins 不变', before.admins === after.admins],
  ['selections 总数减少 1', after.selections === before.selections - 1],
  ['progress 总数减少 2', after.progress === before.progress - 2],
  ['审计日志新增', after.auditLogs > before.auditLogs],
  ['后台用户列表不含测试账号', !listAfter.some(u => String(u.nickname || '').startsWith('status_repro'))],
  ['后台用户列表剩 2 人', listAfter.length === 2],
  ['/api/meta users=2', meta.ok && meta.data && meta.data.users === 2],
  ['首页 200', home.status === 200],
  ['/admin/ 200', admin.status === 200],
];
let fail = 0;
for (const [n, ok] of checks) { console.log(`${ok ? 'PASS' : 'FAIL'} | ${n}`); if (!ok) fail++; }
console.log(`SUMMARY ${checks.length - fail}/${checks.length}`);
process.exit(fail ? 1 : 0);
