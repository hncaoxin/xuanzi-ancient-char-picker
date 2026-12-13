// Minimal smoke test against a running local server (no external deps).
// Usage: BASE_URL=http://127.0.0.1:3001 ADMIN_USER=admin ADMIN_PASS=... node scripts/smoke.mjs
const base = (process.env.BASE_URL || 'http://127.0.0.1:3001').replace(/\/$/,'');
const adminUser = process.env.ADMIN_USER || 'admin';
const adminPass = process.env.ADMIN_PASS || 'admin123456';
const j = async (r) => { const t = await r.text(); try { return JSON.parse(t); } catch { return { _text: t }; } };
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

async function main() {
  const health = await j(await fetch(base + '/api/health'));
  must(health.ok === true, 'health not ok: ' + JSON.stringify(health));
  console.log('health ok');

  const meta = await j(await fetch(base + '/api/meta'));
  must(typeof meta.chars === 'number', 'meta.chars missing');
  console.log('meta chars=', meta.chars, 'images=', meta.images);

  // admin login
  const login = await j(await fetch(base + '/api/admin/login', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ username: adminUser, password: adminPass }) }));
  must(login.token, 'admin login failed: ' + JSON.stringify(login));
  const H = { Authorization: 'Bearer ' + login.token, 'Content-Type':'application/json' };
  console.log('admin login ok');

  const ov = await j(await fetch(base + '/api/admin/overview', { headers:H }));
  must(typeof ov.users === 'number', 'overview missing');
  console.log('overview users=', ov.users, 'selections=', ov.selections);

  const users = await j(await fetch(base + '/api/admin/users?page=1&pageSize=5', { headers:H }));
  must(Array.isArray(users.items), 'users.items missing');
  console.log('users total=', users.total);

  const sel = await j(await fetch(base + '/api/admin/selections?page=1&pageSize=5', { headers:H }));
  must(Array.isArray(sel.items), 'selections.items missing');
  console.log('selections total=', sel.total);

  const stats = await j(await fetch(base + '/api/admin/stats', { headers:H }));
  must(Array.isArray(stats.byStyle), 'stats.byStyle missing');
  console.log('stats byStyle=', stats.byStyle.length, 'quality=', !!stats.quality);

  const audits = await j(await fetch(base + '/api/admin/audits?page=1&pageSize=5', { headers:H }));
  must(Array.isArray(audits.items), 'audits.items missing');
  console.log('audits total=', audits.total);

  console.log('SMOKE OK');
}
main().catch(e => { console.error('SMOKE FAIL:', e.message); process.exit(1); });
