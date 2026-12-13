// 生产路径实测：IMG_ACCEL=1 时，Node 只返回 X-Accel-Redirect 头，图片字节交给 nginx internal location
// 用法：node docs/实测脚本-图片防下载-加速模式-2026-12-13.mjs
const BASE = process.env.BASE || 'http://127.0.0.1:3102';
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  → ' + detail : ''}`);
}

const meta = await (await fetch(BASE + '/api/meta')).json();
const nickname = 'accel' + (Date.now() % 100000000);
const reg = await fetch(BASE + '/api/auth/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: '加速实测', nickname, password: 'test123456', age: 30, user_type: meta.userTypes[0] }),
});
const { token } = await reg.json();
const cookie = (reg.headers.getSetCookie() || []).map(s => s.split(';')[0]).find(s => s.startsWith('pick_s=')) || '';
const next = await fetch(BASE + '/api/task/next', { headers: { Authorization: `Bearer ${token}`, Cookie: cookie } });
const task = await next.json();
const img = (task.images || [])[0];
const r = await fetch(BASE + img.url, { headers: { Cookie: cookie } });
const body = Buffer.from(await r.arrayBuffer());
const accel = r.headers.get('x-accel-redirect') || '';
check('加速模式返回 200', r.status === 200, `status=${r.status}`);
check('下发 X-Accel-Redirect 内部路径', accel.startsWith('/_img/'), accel);
check('Node 不再回传图片字节', body.length === 0, `bytes=${body.length}`);
check('Accel 路径已做 URL 编码（含中文安全）', !/[\u4e00-\u9fa5]/.test(accel));

const failed = results.filter(x => !x.ok);
console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`);
if (failed.length) process.exit(1);
