// 生产环境端到端冒烟：经 nginx(https:3000) 验证选字端依赖的全部接口契约，
// 结束时删除临时账号，保证生产数据不残留。
// 用法（在服务器上）：BASE=https://127.0.0.1:3000 NODE_TLS_REJECT_UNAUTHORIZED=0 node prod-smoke.mjs
import fs from 'node:fs';

const BASE = process.env.BASE || 'https://127.0.0.1:3000';
const ENV_FILE = process.env.ENV_FILE || '/opt/pick-platform/server/.env';
const USER_TYPES = ['书法专业从业者', '书法专业学生', '业余书法爱好者', '普通观众/无书法训练'];
const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  return cond;
}
async function j(path, opts = {}) {
  const res = await fetch(BASE + path, opts);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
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
const adminUser = env.ADMIN_NICKNAME || 'admin';
const adminPass = env.ADMIN_PASSWORD || '';
const nick = 'deploy_smoke_' + Date.now();
const password = 'test123456';

const metaBefore = await j('/api/meta');
check('meta before', metaBefore.ok, `users=${metaBefore.data.users} chars=${metaBefore.data.chars} images=${metaBefore.data.images}`);
const usersBefore = metaBefore.data.users;

const reg = await j('/api/auth/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: '部署冒烟', nickname: nick, password, age: 28, user_type: USER_TYPES[2], study_years: '1-3年', level: '入门' }),
});
const token = reg.data.token;
const tempUserId = reg.data.user && reg.data.user.id;
check('register temp user', reg.ok && !!token, `id=${tempUserId} nick=${nick}`);
if (!token) { console.log('ABORT: no token'); process.exit(1); }
const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

const charsRes = await j('/api/task/chars', { headers: H });
const items = charsRes.data.items || [];
check('task chars', charsRes.ok && items.length > 0, `count=${items.length} progress=${JSON.stringify(charsRes.data.progress)}`);

const target = items.find(c => Number(c.image_count) > 0);
const detail = await j('/api/task/char/' + target.id, { headers: H });
const images = detail.data.images || [];
check('char detail', detail.ok && images.length > 0, `char=${target.char} images=${images.length} type=${detail.data.char && detail.data.char.type}`);

// 图片保护：无图片会话 cookie 时签名链接仍应拒绝；换取会话后方可读取
const imgNoSession = await fetch(BASE + images[0].url, { method: 'HEAD' });
check('image blocked without session', imgNoSession.status === 403, `${imgNoSession.status}`);
const imgSession = await fetch(BASE + '/api/auth/img-session', { method: 'POST', headers: H });
const cookies = (imgSession.headers.getSetCookie?.() || [imgSession.headers.get('set-cookie')].filter(Boolean)).map(c => c.split(';')[0]).join('; ');
const imgHead = await fetch(BASE + images[0].url, { method: 'HEAD', headers: { cookie: cookies } });
check('image HEAD with session', imgHead.status === 200 && String(imgHead.headers.get('content-type')).includes('image'), `${imgHead.status} ${imgHead.headers.get('content-type')}`);

const submit = await j(`/api/task/char/${target.id}/submit`, {
  method: 'POST', headers: H, body: JSON.stringify({ selectedIds: [images[0].id], skipNone: false, durationMs: 1000 }),
});
const afterSubmit = await j('/api/task/char/' + target.id, { headers: H });
check('submit selection', submit.ok && (afterSubmit.data.selectedIds || []).includes(images[0].id), `server=${JSON.stringify(afterSubmit.data.selectedIds)}`);

const charsAfter = await j('/api/task/chars', { headers: H });
const row = (charsAfter.data.items || []).find(c => c.id === target.id);
check('row status done', row && row.status === 'done' && row.selected_count === 1, `${row && row.status}/${row && row.selected_count}`);

const reset = await j(`/api/task/char/${target.id}/submit`, {
  method: 'POST', headers: H, body: JSON.stringify({ selectedIds: [], skipNone: false, durationMs: 0 }),
});
const charsReset = await j('/api/task/chars', { headers: H });
const row2 = (charsReset.data.items || []).find(c => String(c.id) === String(target.id));
check('reset pending', reset.ok && row2 && row2.status === 'pending', `${row2 && row2.status}/${row2 && row2.selected_count}`);

// 前端产物校验（经 nginx）
const html = await fetch(BASE + '/');
const htmlText = await html.text();
const jsMatch = htmlText.match(/assets\/index-[A-Za-z0-9_-]+\.js/);
check('spa index 200', html.status === 200 && !!jsMatch, jsMatch && jsMatch[0]);
if (jsMatch) {
  const js = await fetch(BASE + '/' + jsMatch[0]);
  const jsText = await js.text();
  check('new bundle served via nginx', js.status === 200 && jsText.includes('已撤销上一步'), `bytes=${jsText.length}`);
}
const adminPage = await fetch(BASE + '/admin/');
check('admin page 200', adminPage.status === 200);

// 清理：管理员接口删除临时账号
const adminLogin = await j('/api/admin/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: adminUser, password: adminPass }),
});
check('admin login', adminLogin.ok && !!adminLogin.data.token, `admin=${adminUser}`);
if (adminLogin.data.token && tempUserId) {
  const AH = { Authorization: `Bearer ${adminLogin.data.token}` };
  const del = await j('/api/admin/users/' + tempUserId, { method: 'DELETE', headers: AH });
  check('delete temp user', del.ok, `id=${tempUserId}`);
}

const metaAfter = await j('/api/meta');
check('users count restored', metaAfter.data.users === usersBefore, `before=${usersBefore} after=${metaAfter.data.users}`);

const failed = results.filter(r => !r.ok);
console.log(`\nSUMMARY: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
