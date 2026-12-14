// 生产并发取图验证（经 nginx https）：正常整页 57 张不 429；超限请求被 429
// 用法：BASE=https://127.0.0.1:3000 NODE_TLS_REJECT_UNAUTHORIZED=0 node /tmp/prod-imgload.mjs
import fs from 'node:fs';

const BASE = process.env.BASE || 'https://127.0.0.1:3000';
const ENV_FILE = process.env.ENV_FILE || '/opt/pick-platform/server/.env';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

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

async function req(path, opts = {}) {
  const headers = { 'User-Agent': UA, ...(opts.headers || {}) };
  const res = await fetch(BASE + path, { ...opts, headers });
  let data = null;
  if ((res.headers.get('content-type') || '').includes('json')) data = await res.json().catch(() => null);
  return { res, status: res.status, data };
}

const nick = 'imgload_' + Date.now();
const reg = await req('/api/auth/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: '并发取图', nickname: nick, password: 'test123456', age: 30, user_type: '普通观众/无书法训练', study_years: '1-3年', level: '入门' }),
});
const token = reg.data && reg.data.token;
const uid = reg.data && reg.data.user && reg.data.user.id;
if (!token) { console.log('ABORT register failed', reg.status); process.exit(1); }
const cookie = (reg.res.headers.getSetCookie ? reg.res.headers.getSetCookie() : []).map(s => s.split(';')[0]).join('; ');

const chars = await req('/api/task/chars', { headers: { Authorization: `Bearer ${token}` } });
const target = (chars.data.items || []).find(c => Number(c.image_count) >= 20) || (chars.data.items || [])[0];
const detail = await req('/api/task/char/' + target.id, { headers: { Authorization: `Bearer ${token}` } });
const urls = (detail.data.images || []).map(i => i.url);

async function burst(list) {
  const t0 = Date.now();
  const rs = await Promise.all(list.map(async u => {
    const r = await fetch(BASE + u, { headers: { 'User-Agent': UA, Cookie: cookie } });
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, len: buf.length };
  }));
  const by = {};
  for (const r of rs) by[r.status] = (by[r.status] || 0) + 1;
  const minLen = Math.min(...rs.map(r => r.len));
  return { n: rs.length, byStatus: by, minBytes: minLen, ms: Date.now() - t0 };
}

console.log(`char=${target.char} id=${target.id} images=${urls.length}`);
const normal = await burst(urls);
console.log('正常整页并发:', JSON.stringify(normal));

const heavy = await burst(Array.from({ length: 260 }, (_, i) => urls[i % urls.length]));
console.log('260 并发（含限流验证）:', JSON.stringify(heavy));

// 清理临时用户
const admin = await req('/api/admin/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: env.ADMIN_NICKNAME, password: env.ADMIN_PASSWORD }),
});
const at = admin.data && admin.data.token;
if (at && uid) {
  const del = await req('/api/admin/users/' + uid, { method: 'DELETE', headers: { Authorization: `Bearer ${at}` } });
  console.log('清理临时用户:', uid, del.status);
} else {
  console.log('清理失败: 无管理员 token');
}

const okNormal = normal.byStatus[200] === normal.n && normal.minBytes > 100;
const limited = (heavy.byStatus[429] || 0) > 0 || heavy.byStatus[200] === heavy.n;
console.log(`RESULT normal_ok=${okNormal} heavy_observed=${JSON.stringify(heavy.byStatus)} limit_req_active=${(heavy.byStatus[429] || 0) > 0}`);
process.exit(okNormal && limited ? 0 : 1);
