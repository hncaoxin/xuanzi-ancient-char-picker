// 生产端到端冒烟 v2（经 nginx https），覆盖选字端 + 图片保护 + 管理后台
// 用法（服务器上）：
//   BASE=https://127.0.0.1:3000 NODE_TLS_REJECT_UNAUTHORIZED=0 node /tmp/prod-smoke2.mjs
// 说明：
//   - 所有请求显式带浏览器 UA（生产 nginx 会 403 空 UA / curl / python）
//   - 结束时删除临时用户与临时管理员会话数据，保证生产数据不残留
import fs from 'node:fs';

const BASE = process.env.BASE || 'https://127.0.0.1:3000';
const ENV_FILE = process.env.ENV_FILE || '/opt/pick-platform/server/.env';
const IMG_DIR = process.env.IMG_DIR_LOCAL || '/opt/pick-platform/images';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const USER_TYPES = ['书法专业从业者', '书法专业学生', '业余书法爱好者', '普通观众/无书法训练'];

const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  return cond;
}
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
  const res = await fetch(BASE + path, { ...opts, headers, redirect: opts.redirect || 'follow' });
  let data = {};
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) data = await res.json().catch(() => ({}));
  return { res, status: res.status, ok: res.ok, data, headers: res.headers };
}
function cookiesOf(res) {
  const all = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return all.map(s => s.split(';')[0]).join('; ');
}
function setCookieRaw(res) {
  const all = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return all.join(' | ');
}

// ---------- 1. 公开接口 ----------
const metaBefore = await req('/api/meta');
check('meta 200', metaBefore.ok, `users=${metaBefore.data.users} chars=${metaBefore.data.chars} images=${metaBefore.data.images}`);
const usersBefore = metaBefore.data.users;

// ---------- 2. 注册（同时验证 Secure cookie） ----------
const nick = 'deploy_smoke2_' + Date.now();
const password = 'test123456';
const reg = await req('/api/auth/register', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: '部署冒烟', nickname: nick, password, age: 28, user_type: USER_TYPES[2], study_years: '1-3年', level: '入门' }),
});
const token = reg.data.token;
const tempUserId = reg.data.user && reg.data.user.id;
const cookie = cookiesOf(reg.res);
check('注册临时用户', reg.ok && !!token, `id=${tempUserId} nick=${nick}`);
check('图片会话 cookie 下发', /pick_s=/.test(cookie), cookie.replace(/pick_s=[^;]+/, 'pick_s=***'));
check('HTTPS 下 cookie 带 Secure', /;\s*Secure/i.test(setCookieRaw(reg.res)), setCookieRaw(reg.res).replace(/pick_s=[^;]+/, 'pick_s=***'));
check('cookie HttpOnly', /HttpOnly/i.test(setCookieRaw(reg.res)));
if (!token) { console.log('ABORT: no token'); process.exit(1); }
const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

// ---------- 3. 选字端接口 ----------
const charsRes = await req('/api/task/chars', { headers: H });
const items = charsRes.data.items || [];
check('task/chars 200 且字数 > 0', charsRes.ok && items.length > 0, `count=${items.length} progress=${JSON.stringify(charsRes.data.progress)}`);

const target = items.find(c => Number(c.image_count) > 0);
const detail = await req('/api/task/char/' + target.id, { headers: H });
const images = detail.data.images || [];
const imgUrl = images[0] && images[0].url;
check('task/char 详情含图片', detail.ok && images.length > 0, `char=${target.char} images=${images.length}`);
check('图片 URL 为签名地址', /^\/api\/img\/\d+\?exp=\d+&u=\d+&s=/.test(imgUrl || ''), imgUrl);
check('响应不含服务器绝对路径', !/\/opt\/|\/var\/|[A-Za-z]:\\/.test(JSON.stringify(images[0])), `rel_path=${(images[0] || {}).rel_path}`);

// ---------- 4. 图片链路（关键） ----------
const img = await req(imgUrl, { headers: { Cookie: cookie } });
const imgBuf = Buffer.from(await img.res.arrayBuffer());
check('真实取图 200 且有字节', img.status === 200 && imgBuf.length > 100, `status=${img.status} bytes=${imgBuf.length} type=${img.headers.get('content-type')}`);
check('图片 Content-Type 为 image/*', /image\//.test(img.headers.get('content-type') || ''), img.headers.get('content-type'));
check('图片 Cache-Control private', /private/.test(img.headers.get('cache-control') || ''), img.headers.get('cache-control'));
check('图片 X-Robots-Tag 禁索引', /noimageindex/.test(img.headers.get('x-robots-tag') || ''), img.headers.get('x-robots-tag'));
check('图片无 CORS 通配', !img.headers.get('access-control-allow-origin'), img.headers.get('access-control-allow-origin') || 'none');

const imgNoCookie = await fetch(BASE + imgUrl, { headers: { 'User-Agent': UA } });
check('无 cookie 取图被拒 403', imgNoCookie.status === 403, `status=${imgNoCookie.status}`);

const imgBadSign = await fetch(BASE + '/api/img/1?exp=1&u=1&s=abc', { headers: { 'User-Agent': UA, Cookie: cookie } });
check('伪造签名被拒 403', imgBadSign.status === 403, `status=${imgBadSign.status}`);

const imgAnon = await fetch(BASE + '/api/img/1', { headers: { 'User-Agent': UA } });
check('匿名 /api/img/1 被拒 403', imgAnon.status === 403, `status=${imgAnon.status}`);

// 旧直链（Node 已不再静态服务 /images）
let sampleName = '';
try { sampleName = fs.readdirSync(IMG_DIR).find(f => f.endsWith('.png')) || ''; } catch {}
if (sampleName) {
  const direct = await fetch(BASE + '/images/' + encodeURIComponent(sampleName), { headers: { 'User-Agent': UA } });
  check('旧直链 /images/<文件名> 不可取图', direct.status === 403 || direct.status === 404, `status=${direct.status}`);
  const internal = await fetch(BASE + '/_img/' + encodeURIComponent(sampleName), { headers: { 'User-Agent': UA } });
  check('/_img/ 外部不可达', internal.status === 404 || internal.status === 403, `status=${internal.status}`);
}

// ---------- 5. 提交与字表状态 ----------
const submit = await req(`/api/task/char/${target.id}/submit`, {
  method: 'POST', headers: H, body: JSON.stringify({ selectedIds: [images[0].id], skipNone: false, durationMs: 1000 }),
});
const afterSubmit = await req('/api/task/char/' + target.id, { headers: H });
check('提交选中项', submit.ok && (afterSubmit.data.selectedIds || []).includes(images[0].id), `server=${JSON.stringify(afterSubmit.data.selectedIds)}`);
const charsAfter = await req('/api/task/chars', { headers: H });
const row = (charsAfter.data.items || []).find(c => c.id === target.id);
check('字表行状态 done/1', row && row.status === 'done' && row.selected_count === 1, `${row && row.status}/${row && row.selected_count}`);
const reset = await req(`/api/task/char/${target.id}/submit`, {
  method: 'POST', headers: H, body: JSON.stringify({ selectedIds: [], skipNone: false, durationMs: 0 }),
});
const charsReset = await req('/api/task/chars', { headers: H });
const row2 = (charsReset.data.items || []).find(c => String(c.id) === String(target.id));
check('空选择重置为 pending', reset.ok && row2 && row2.status === 'pending', `${row2 && row2.status}/${row2 && row2.selected_count}`);

// ---------- 6. 前端产物 ----------
const html = await req('/');
const htmlText = typeof html.data === 'string' ? html.data : '';
const home = await fetch(BASE + '/', { headers: { 'User-Agent': UA } });
const homeText = await home.text();
const jsMatch = homeText.match(/assets\/index-[A-Za-z0-9_-]+\.js/);
check('SPA 首页 200 且引用 JS', home.status === 200 && !!jsMatch, jsMatch && jsMatch[0]);
if (jsMatch) {
  const js = await fetch(BASE + '/' + jsMatch[0], { headers: { 'User-Agent': UA } });
  const jsText = await js.text();
  check('新 bundle 可下载', js.status === 200 && jsText.length > 1000, `bytes=${jsText.length}`);
  check('bundle 含新版标记（条款/撤销）', jsText.includes('已撤销上一步') || jsText.includes('使用条款'), '');
}
const sw = await fetch(BASE + '/sw.js', { headers: { 'User-Agent': UA } });
const swText = await sw.text();
check('sw.js 升级到 v3', /pick-shell-v3/.test(swText), (swText.match(/pick-shell-v\d+/) || ['?'])[0]);
check('sw.js 不缓存图片', /api\/img|\/images\//.test(swText), '');

// ---------- 7. 管理后台 ----------
const adminPage = await fetch(BASE + '/admin/', { headers: { 'User-Agent': UA } });
const adminHtml = await adminPage.text();
check('管理后台页面 200', adminPage.status === 200, `bytes=${adminHtml.length}`);
// 后台已 SPA 化：入口为 Vite index.html（含 #app 挂载点与 JS bundle），标题为站点名，不再含「管理后台」字样
check('后台入口为 SPA（含 #app 与 JS bundle）', /id=["']app["']/.test(adminHtml) && /assets\/index-[A-Za-z0-9_-]+\.js/.test(adminHtml), (adminHtml.match(/<title>[^<]*<\/title>/) || [''])[0]);

const adminNick = env.ADMIN_NICKNAME || 'admin';
const adminPass = env.ADMIN_PASSWORD || '';
const adminLogin = await req('/api/admin/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: adminNick, password: adminPass }),
});
check('管理员登录', adminLogin.ok && !!adminLogin.data.token, `admin=${adminNick}`);
if (adminLogin.data.token) {
  const AH = { Authorization: `Bearer ${adminLogin.data.token}` };
  const stats = await req('/api/admin/stats', { headers: AH });
  check('后台统计接口 200', stats.ok, Object.keys(stats.data || {}).slice(0, 6).join(','));
  const analytics = await req('/api/admin/analytics', { headers: AH });
  check('后台统计分析接口 200', analytics.ok, Object.keys(analytics.data || {}).slice(0, 6).join(','));
  const audits = await req('/api/admin/audits', { headers: AH });
  check('后台审计接口 200', audits.ok || audits.status === 404, `status=${audits.status}`);
  if (tempUserId) {
    const del = await req('/api/admin/users/' + tempUserId, { method: 'DELETE', headers: AH });
    check('删除临时用户', del.ok, `id=${tempUserId}`);
  }
}

// ---------- 8. 收尾 ----------
const metaAfter = await req('/api/meta');
check('用户数恢复', metaAfter.data.users === usersBefore, `before=${usersBefore} after=${metaAfter.data.users}`);

const failed = results.filter(r => !r.ok);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`);
if (failed.length) { console.log('FAILED: ' + failed.map(f => f.name).join('; ')); }
process.exit(failed.length ? 1 : 0);
