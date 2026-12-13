// 图片会话 cookie 的 Secure 三态实测
// 用法：MODE=auto|off|on BASE=http://127.0.0.1:3001 node docs/实测脚本-图片会话cookie-2026-12-13.mjs
//   auto：未设 IMG_COOKIE_SECURE —— 纯 HTTP 不加 Secure，X-Forwarded-Proto: https 时加
//   off ：IMG_COOKIE_SECURE=0   —— 恒不加
//   on  ：IMG_COOKIE_SECURE=1   —— 恒加
const BASE = process.env.BASE || 'http://127.0.0.1:3001';
const MODE = process.env.MODE || 'auto';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0';

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  → ' + detail : ''}`);
}

function setCookieOf(res) {
  const all = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
  return all.find(s => /pick_s=/.test(s)) || '';
}

const meta = await (await fetch(BASE + '/api/meta', { headers: { 'User-Agent': UA } })).json();
const nickname = 'ck' + (Date.now() % 100000000);
const reg = await fetch(BASE + '/api/auth/register', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
  body: JSON.stringify({ name: '会话实测', nickname, password: 'test123456', age: 30, user_type: meta.userTypes[0] }),
});
const { token } = await reg.json();
check('注册成功并下发 pick_s', !!token && !!setCookieOf(reg), setCookieOf(reg).slice(0, 14) + '…');

// 不带 cookie 请求 /api/auth/me，强制重新下发会话
const plain = await fetch(BASE + '/api/auth/me', { headers: { Authorization: `Bearer ${token}`, 'User-Agent': UA } });
const plainCookie = setCookieOf(plain);
const https = await fetch(BASE + '/api/auth/me', {
  headers: { Authorization: `Bearer ${token}`, 'User-Agent': UA, 'X-Forwarded-Proto': 'https' },
});
const httpsCookie = setCookieOf(https);

const hasSecure = s => /;\s*Secure/i.test(s);
const httpLine = `HTTP: ${plainCookie.replace(/pick_s=[^;]+/, 'pick_s=***')}`;
const httpsLine = `XFP=https: ${httpsCookie.replace(/pick_s=[^;]+/, 'pick_s=***')}`;

if (MODE === 'auto') {
  check('纯 HTTP 不下发 Secure', plainCookie && !hasSecure(plainCookie), httpLine);
  check('X-Forwarded-Proto: https 时下发 Secure', httpsCookie && hasSecure(httpsCookie), httpsLine);
} else if (MODE === 'off') {
  check('IMG_COOKIE_SECURE=0：纯 HTTP 不加 Secure', plainCookie && !hasSecure(plainCookie), httpLine);
  check('IMG_COOKIE_SECURE=0：强制不加（即使 XFP=https）', httpsCookie && !hasSecure(httpsCookie), httpsLine);
} else if (MODE === 'on') {
  check('IMG_COOKIE_SECURE=1：纯 HTTP 也加 Secure', plainCookie && hasSecure(plainCookie), httpLine);
  check('IMG_COOKIE_SECURE=1：XFP=https 也加 Secure', httpsCookie && hasSecure(httpsCookie), httpsLine);
} else {
  console.error('MODE 必须是 auto|off|on');
  process.exit(2);
}
check('HttpOnly 始终存在', /HttpOnly/i.test(plainCookie) && /HttpOnly/i.test(httpsCookie));
check('SameSite=Lax 始终存在', /SameSite=Lax/i.test(plainCookie) && /SameSite=Lax/i.test(httpsCookie));

const failed = results.filter(r => !r.ok);
console.log(`\n[${MODE}] 合计 ${results.length} 项，通过 ${results.length - failed.length} 项，失败 ${failed.length} 项`);
if (failed.length) process.exit(1);
