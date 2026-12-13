// 端到端实测脚本：图片防下载 / 反爬（配合 plans/实施计划-图片防下载与反爬-P0P1P2-2026-12-13-222827.md）
// 用法： node docs/实测脚本-图片防下载-2026-12-13.mjs
// 前置：本地启动 server（PORT=3101, IMG_DIR 指向真实图片目录, IMG_BURST=20 便于验证风控）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.BASE || 'http://127.0.0.1:3101';
const ROOT = path.resolve(import.meta.dirname, '..');
const envText = fs.readFileSync(path.join(ROOT, 'server/.env'), 'utf-8');
const JWT_SECRET = (envText.match(/^JWT_SECRET=(.*)$/m) || [, ''])[1].trim();
const SIGN_KEY = process.env.IMG_SIGN_KEY || JWT_SECRET;

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  → ' + detail : ''}`);
}
function sig(id, exp, uid) {
  return crypto.createHmac('sha256', SIGN_KEY).update(`${id}.${exp}.${uid}`).digest('base64url').slice(0, 32);
}

const meta = await (await fetch(BASE + '/api/meta')).json();
check('GET /api/meta 可用', meta.images > 0, `images=${meta.images}`);

// 1. 旧静态目录必须已关闭
for (const p of ['/images/', '/images/%E4%B8%80-%E8%A1%8C-%E9%A2%9C%E7%9C%9F%E5%8D%BF-%E5%94%90-%E5%A4%9A%E5%AE%9D%E5%A1%94%E7%A2%91.png', '/images/..%2f..%2fserver%2f.env']) {
  const r = await fetch(BASE + p);
  check(`旧图片目录不可访问 ${p.slice(0, 30)}`, r.status === 404 || r.status === 403, `status=${r.status}`);
}

// 2. 注册临时用户，拿到 token + 图片会话 cookie
const nickname = 'e2e' + (Date.now() % 100000000);
const reg = await fetch(BASE + '/api/auth/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: '实测用户', nickname, password: 'test123456', age: 30, user_type: meta.userTypes[0] }),
});
const regBody = await reg.json();
const token = regBody.token;
const setCookies = reg.headers.getSetCookie ? reg.headers.getSetCookie() : [reg.headers.get('set-cookie')].filter(Boolean);
const cookieUser = setCookies.map(s => s.split(';')[0]).filter(s => s.startsWith('pick_s='))[0] || '';
check('注册返回 token', !!token);
check('注册下发图片会话 cookie（HttpOnly）', setCookies.some(s => /pick_s=/.test(s) && /HttpOnly/i.test(s)), cookieUser.slice(0, 14) + '…');

const authHeaders = { Authorization: `Bearer ${token}` };

// 3. /api/auth/me 在无 cookie 时补发会话（老用户迁移路径）
const me = await fetch(BASE + '/api/auth/me', { headers: authHeaders });
const meCookies = me.headers.getSetCookie ? me.headers.getSetCookie() : [];
check('/api/auth/me 补发图片会话 cookie', me.status === 200 && meCookies.some(s => /pick_s=/.test(s)));

// 4. 取一个字，检查返回的是签名 URL 且不含原文件名
const next = await fetch(BASE + '/api/task/next', { headers: { ...authHeaders, Cookie: cookieUser } });
const task = await next.json();
const img = (task.images || [])[0];
check('任务接口返回签名图片 URL', !!img && /^\/api\/img\/\d+\?exp=\d+&u=\d+&s=/.test(img.url), img?.url);
check('URL 不再暴露原文件名', !!img && !img.url.includes('%E') && !img.url.includes('.png'), img?.file_name);

// 5. 带 cookie 正常取图
const okRes = await fetch(BASE + img.url, { headers: { Cookie: cookieUser } });
const buf = Buffer.from(await okRes.arrayBuffer());
check('登录用户可正常取图', okRes.status === 200 && buf.length > 100, `status=${okRes.status} bytes=${buf.length} type=${okRes.headers.get('content-type')}`);
check('响应头 Cache-Control 为私有短缓存', /private/.test(okRes.headers.get('cache-control') || '') && !/immutable/.test(okRes.headers.get('cache-control') || ''), okRes.headers.get('cache-control'));
check('响应头禁止索引图片', /noimageindex/.test(okRes.headers.get('x-robots-tag') || ''), okRes.headers.get('x-robots-tag'));
check('图片响应无 Access-Control-Allow-Origin', !okRes.headers.get('access-control-allow-origin'), String(okRes.headers.get('access-control-allow-origin')));

// 6. 无会话 cookie（把链接复制到别的浏览器）→ 403
const noCookie = await fetch(BASE + img.url);
check('无可信会话 cookie 时拒绝取图', noCookie.status === 403, `status=${noCookie.status}`);

// 7. 伪造/篡改签名 → 403
const tampered = img.url.replace(/s=([A-Za-z0-9_-])/, (m, c) => 's=' + (c === 'A' ? 'B' : 'A'));
check('篡改签名被拒绝', (await fetch(BASE + tampered, { headers: { Cookie: cookieUser } })).status === 403);

// 8. 过期签名 → 403（用同密钥签一个已过期地址验证过期分支）
const expPast = Math.floor(Date.now() / 1000) - 3600;
const expiredUrl = `/api/img/${img.id}?exp=${expPast}&u=0&s=${sig(img.id, expPast, 0)}`;
check('过期签名被拒绝', (await fetch(BASE + expiredUrl, { headers: { Cookie: cookieUser } })).status === 403);

// 9. 缺参 / 非法 id
check('缺少签名参数被拒绝', (await fetch(`${BASE}/api/img/${img.id}`)).status === 403);
check('非法 id 被拒绝', (await fetch(`${BASE}/api/img/abc?exp=1&u=1&s=x`)).status === 403);

// 10. 风控：连续超频取图触发 429 + Retry-After
let got429 = null;
for (let i = 0; i < 40 && !got429; i++) {
  const r = await fetch(BASE + img.url, { headers: { Cookie: cookieUser } });
  if (r.status === 429) got429 = r;
}
check('超频取图触发 429', !!got429, got429 && `Retry-After=${got429.headers.get('retry-after')}`);
check('429 带 Retry-After', !!got429 && Number(got429.headers.get('retry-after')) > 0);
const afterBan = await fetch(BASE + img.url, { headers: { Cookie: cookieUser } });
check('封禁期内持续拒绝', afterBan.status === 429, `status=${afterBan.status}`);

// 11. 风控已写审计日志
await new Promise(r => setTimeout(r, 150));
const db = new DatabaseSync(path.join(ROOT, 'server/data/app.db'), { readOnly: true });
const banRows = db.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action='risk.auto_ban'").get().c;
check('审计日志记录 risk.auto_ban', banRows > 0, `rows=${banRows}`);
db.close();

// 12. Service Worker 不再缓存图片
const sw = fs.readFileSync(path.join(ROOT, 'web/dist/sw.js'), 'utf-8');
check('构建产物 sw.js 已升级缓存版本', /pick-shell-v3/.test(sw));
check('sw.js 明确跳过图片缓存', /api\/img\/[\s\S]{0,200}return/.test(sw) && /pathname\.startsWith\('\/api\/img\/'\)/.test(sw));

const failed = results.filter(r => !r.ok);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`);
if (failed.length) { console.log('失败项：\n' + failed.map(f => '- ' + f.name + ' ' + f.detail).join('\n')); process.exit(1); }
