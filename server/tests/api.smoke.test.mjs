import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

async function waitForHealth(base, child) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`server exited early: ${child.exitCode}`);
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('health timeout');
}

async function startServer(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pick-api-'));
  const dbPath = path.join(dir, 'app.db');
  const port = await freePort();
  const env = {
    ...process.env,
    PORT: String(port),
    DB_PATH: dbPath,
    IMG_DIR: path.join(dir, 'images'),
    JWT_SECRET: 'test-secret-1234567890',
    IMG_SIGN_KEY: 'test-img-sign-key',
    ADMIN_NICKNAME: 'admin',
    ADMIN_PASSWORD: 'admin123456',
    WEB_DIST: path.join(dir, 'no-web'),
    MAP_TILES_DIR: path.join(dir, 'map-tiles'),
    ...opts.env,
  };
  fs.mkdirSync(env.IMG_DIR, { recursive: true });
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = ''; let err = '';
  child.stdout.on('data', d => { out += d.toString(); });
  child.stderr.on('data', d => { err += d.toString(); });
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(base, child);
  } catch (e) {
    child.kill('SIGKILL');
    throw new Error(`${e.message}\nSTDOUT:${out}\nSTDERR:${err}`);
  }
  return { child, base, dbPath, dir, logs: () => out + '\n' + err };
}

async function stopServer(s) {
  if (!s?.child) return;
  if (s.child.exitCode == null) {
    s.child.kill('SIGTERM');
    await Promise.race([once(s.child, 'exit'), new Promise(r => setTimeout(r, 2000))]);
  }
  if (s.child.exitCode == null) s.child.kill('SIGKILL');
  fs.rmSync(s.dir, { recursive: true, force: true });
}

async function json(method, url, body, token, extraHeaders = {}) {
  const r = await fetch(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}
function imgSig(id, exp, uid, key) {
  return crypto.createHmac('sha256', key).update(`${id}.${exp}.${uid}`).digest('base64url').slice(0, 32);
}

test('API smoke: auth/session/version/feedback/presence hardening', async (t) => {
  const s = await startServer();
  t.after(() => stopServer(s));

  const reg = await json('POST', `${s.base}/api/auth/register`, {
    name: '测试用户', nickname: 'tester1', password: 'pass123456', age: 20, user_type: '普通观众/无书法训练'
  });
  assert.equal(reg.status, 200);
  const token1 = reg.data.token;
  assert.ok(token1);
  const userId = reg.data.user.id;

  // activate user directly in temp DB (manual activation flow)
  const db = new DatabaseSync(s.dbPath);
  db.prepare("UPDATE users SET activated=1, activated_at=datetime('now'), activated_by='test' WHERE id=?").run(userId);
  db.close();

  // change password should invalidate old session token
  const cp = await json('POST', `${s.base}/api/auth/change-password`, { oldPassword: 'pass123456', newPassword: 'pass654321' }, token1);
  assert.equal(cp.status, 200);
  const oldMe = await json('GET', `${s.base}/api/auth/me`, undefined, token1);
  assert.equal(oldMe.status, 401);
  assert.equal(oldMe.data.code, 'SESSION_REPLACED');

  // login with new password works
  const login = await json('POST', `${s.base}/api/auth/login`, { nickname: 'tester1', password: 'pass654321' });
  assert.equal(login.status, 200);
  const token2 = login.data.token;
  assert.ok(token2);

  // admin login (default bootstrap admin) and release semver validation
  const adminLogin = await json('POST', `${s.base}/api/admin/login`, { username: 'admin', password: 'admin123456' });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  const badVer = await json('POST', `${s.base}/api/admin/client-releases`, {
    app_name: 'PickClient', platform: 'win32', version: 'not-semver', download_url: 'https://example.com/a.zip'
  }, adminToken);
  assert.equal(badVer.status, 400);

  const relOld = await json('POST', `${s.base}/api/admin/client-releases`, {
    app_name: 'PickClient', platform: 'win32', version: '1.1.0', download_url: 'https://example.com/1.1.0.zip'
  }, adminToken);
  assert.equal(relOld.status, 200);
  const relPre = await json('POST', `${s.base}/api/admin/client-releases`, {
    app_name: 'PickClient', platform: 'win32', version: '1.2.0-beta.1', download_url: 'https://example.com/1.2.0-beta.1.zip'
  }, adminToken);
  assert.equal(relPre.status, 200);

  // stable client must NOT be offered prerelease
  const latestStable = await json('GET', `${s.base}/api/client/version/latest?app_name=PickClient&platform=win32&current=1.0.9`, undefined, token2);
  assert.equal(latestStable.status, 200);
  assert.equal(latestStable.data.latest.version, '1.1.0');
  assert.equal(latestStable.data.updateAvailable, true);

  // prerelease client may be offered newer prerelease
  const latestPre = await json('GET', `${s.base}/api/client/version/latest?app_name=PickClient&platform=win32&current=1.2.0-alpha.1`, undefined, token2);
  assert.equal(latestPre.status, 200);
  assert.equal(latestPre.data.latest.version, '1.2.0-beta.1');

  // feedback must not expose admin_note to user
  const fb = await json('POST', `${s.base}/api/client/feedback`, { title: 't', content: 'hello', contact: 'c' }, token2);
  assert.equal(fb.status, 200);
  assert.equal(Object.prototype.hasOwnProperty.call(fb.data.item, 'admin_note'), false);
  const myFb = await json('GET', `${s.base}/api/client/feedback`, undefined, token2);
  assert.equal(myFb.status, 200);
  assert.equal(myFb.data.items.some(x => Object.prototype.hasOwnProperty.call(x, 'admin_note')), false);

  // admin can still see/set admin_note
  const adminFb = await json('GET', `${s.base}/api/admin/client-feedback`, undefined, adminToken);
  assert.equal(adminFb.status, 200);
  const row = adminFb.data.items.find(x => x.id === fb.data.item.id);
  assert.ok(row);
  const set = await json('POST', `${s.base}/api/admin/client-feedback/${row.id}/status`, { status: 'in_progress', admin_note: 'internal' }, adminToken);
  assert.equal(set.status, 200);
  assert.equal(set.data.item.admin_note, 'internal');

  // presence: online -> stale offline (manual) -> heartbeat should revive as new session and log online
  const online = await json('POST', `${s.base}/api/client/online`, { client_id: 'dev1', app_name: 'PickClient', app_version: '1.0.0', platform: 'win32' }, token2);
  assert.equal(online.status, 200);
  const db2 = new DatabaseSync(s.dbPath);
  db2.prepare("UPDATE client_presence SET status='offline', offline_at=datetime('now','-120 seconds'), last_seen_at=datetime('now','-120 seconds') WHERE user_id=? AND client_id='dev1'").run(userId);
  const beforeAudit = db2.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action='client.heartbeat'").get().c;
  const beforeOnlineLogs = db2.prepare("SELECT COUNT(*) c FROM login_logs WHERE event='client_online' AND client_id='dev1'").get().c;
  db2.close();

  const hb = await json('POST', `${s.base}/api/client/heartbeat`, { client_id: 'dev1', app_name: 'PickClient', app_version: '1.0.0', platform: 'win32' }, token2);
  assert.equal(hb.status, 200);

  const db3 = new DatabaseSync(s.dbPath);
  const p = db3.prepare("SELECT status, online_at, last_seen_at FROM client_presence WHERE user_id=? AND client_id='dev1'").get(userId);
  const afterAudit = db3.prepare("SELECT COUNT(*) c FROM audit_logs WHERE action='client.heartbeat'").get().c;
  const afterOnlineLogs = db3.prepare("SELECT COUNT(*) c FROM login_logs WHERE event='client_online' AND client_id='dev1'").get().c;
  db3.close();

  assert.equal(p.status, 'online');
  // revive should set a fresh online_at (>= previous stale window) and keep status online
  assert.ok(String(p.online_at).replace(' ','T') >= '2026'); 
  // heartbeat itself should not create client.heartbeat audit rows; revive is audited as client.online
  assert.equal(afterAudit, beforeAudit);
  assert.equal(afterOnlineLogs, beforeOnlineLogs + 1);

  // ready endpoint
  const ready = await json('GET', `${s.base}/api/ready`);
  assert.equal(ready.status, 200);
  assert.equal(ready.data.ok, true);
  assert.equal(ready.data.checks.db, true);

  // CSP report endpoint accepts browser reports (no auth)
  const csp = await fetch(`${s.base}/api/security/csp-report`, {
    method: 'POST',
    headers: { 'content-type': 'application/csp-report' },
    body: JSON.stringify({ 'csp-report': { 'violated-directive': "script-src 'self'", 'blocked-uri': 'https://evil.example/x.js', 'document-uri': `${s.base}/` } })
  });
  assert.equal(csp.status, 204);

  // CSV formula injection guard (admin export)
  const badNickUser = await json('POST', `${s.base}/api/auth/register`, {
    name: '=evil', nickname: '=evilname', password: 'pass123456', age: 20, user_type: '普通观众/无书法训练'
  });
  // nickname may be rejected by validation? but name is stored; ensure export escapes formula-leading cells
  // create a selection row directly to force dangerous content into export
  const db4 = new DatabaseSync(s.dbPath);
  const badUserId = badNickUser.status === 200 ? badNickUser.data.user.id : userId;
  db4.prepare("UPDATE users SET name=?, nickname=? WHERE id=?").run('=HYPERLINK("http://x")', '@attacker', badUserId);
  db4.prepare("INSERT INTO characters(char, enabled) VALUES ('测',1)").run();
  const cid = db4.prepare("SELECT id FROM characters WHERE char='测'").get().id;
  db4.prepare("INSERT INTO images(char_id,char,file_name,rel_path,style,author,dynasty,source_title,enabled) VALUES (?,?,?,?,?,?,?,?,1)").run(cid,'测','=cmd.png','測/=cmd.png','+style','-author','@dyn','	Title');
  const imgId = db4.prepare("SELECT id FROM images WHERE char_id=?").get(cid).id;
  db4.prepare("INSERT INTO selections(user_id,image_id,char_id,char,duration_ms,client) VALUES (?,?,?,?,0,'web')").run(badUserId,imgId,cid,'测');
  db4.close();

  const csvRes = await fetch(`${s.base}/api/admin/export.csv?mode=full`, { headers: { Authorization: `Bearer ${adminToken}` } });
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  // formula-leading fields must be prefixed
  assert.match(csvText, /"'=HYPERLINK/);
  assert.match(csvText, /"'@attacker/);
  assert.match(csvText, /"'=cmd.png/);
  assert.match(csvText, /"'\+style/);
  assert.match(csvText, /"'-author/);
  assert.match(csvText, /"'@dyn/);
  assert.match(csvText, /"'\tTitle/);
});

test('API smoke: activation gate, admin auth mutations, secure logout and tile 404', async (t) => {
  const s = await startServer();
  t.after(() => stopServer(s));
  const https = { 'X-Forwarded-Proto': 'https' };

  const reg = await json('POST', `${s.base}/api/auth/register`, {
    name: '门禁用户', nickname: 'gate_user', password: 'pass123456', age: 20, user_type: '普通观众/无书法训练'
  }, undefined, https);
  assert.equal(reg.status, 200);
  const userId = reg.data.user.id;
  const token1 = reg.data.token;

  // 1) 未激活用户：仅 5 类桌面端接口被门禁，任务与 presence 保持可用
  const gated = [
    ['GET', '/api/repair-library'],
    ['GET', '/api/repair-library/1/file'],
    ['GET', '/api/good-library'],
    ['POST', '/api/good-library', { image_ids: [1] }],
    ['POST', '/api/img-session'],
    ['POST', '/api/auth/img-session'],
  ];
  for (const [method, url, body] of gated) {
    const r = await json(method, `${s.base}${url}`, body, token1);
    assert.equal(r.status, 403, `${method} ${url}`);
    assert.equal(r.data.code, 'ACCOUNT_NOT_ACTIVATED', `${method} ${url}`);
  }
  assert.equal((await json('GET', `${s.base}/api/task/next`, undefined, token1)).status, 200);
  assert.equal((await json('GET', `${s.base}/api/client/presence`, undefined, token1)).status, 200);
  assert.equal((await json('POST', `${s.base}/api/client/online`, { client_id: 'gate-dev1', app_name: 'PickClient', app_version: '1.0.0' }, token1)).status, 200);

  // 2) 管理端 HTTPS __Host-pick_as 会话：登出必须撤销服务端会话并清理 cookie
  const adminLogin = await json('POST', `${s.base}/api/admin/login`, { username: 'admin', password: 'admin123456' }, undefined, https);
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;
  const adminCookies = adminLogin.headers.getSetCookie();
  const hostAdmin = adminCookies.find(c => c.startsWith('__Host-pick_as='));
  assert.ok(hostAdmin, 'HTTPS admin login must issue __Host-pick_as');
  assert.match(hostAdmin, /Secure/);
  assert.match(hostAdmin, /SameSite=Strict/);
  const adminSid = hostAdmin.split(';')[0].split('=')[1];
  const exp = Math.floor(Date.now() / 1000) + 300;
  const signedImg = `/api/img/1?exp=${exp}&u=1&s=${imgSig(1, exp, 1, 'test-img-sign-key')}`;
  const beforeLogout = await fetch(`${s.base}${signedImg}`, { headers: { Cookie: `__Host-pick_as=${adminSid}` } });
  assert.notEqual(beforeLogout.status, 403, 'valid admin img session should pass session check');
  const adminLogout = await json('POST', `${s.base}/api/admin/logout`, undefined, adminToken, {
    ...https, Cookie: `__Host-pick_as=${adminSid}`,
  });
  assert.equal(adminLogout.status, 200);
  const cleared = adminLogout.headers.getSetCookie().find(c => c.startsWith('__Host-pick_as='));
  assert.ok(cleared && /Max-Age=0/.test(cleared) && /Secure/.test(cleared) && /SameSite=Strict/.test(cleared));
  const afterLogout = await fetch(`${s.base}${signedImg}`, { headers: { Cookie: `__Host-pick_as=${adminSid}` } });
  assert.equal(afterLogout.status, 403, 'revoked admin img session must be rejected');

  // 3) 管理端激活后桌面端接口放行，单点登录旧会话失效
  const act = await json('POST', `${s.base}/api/admin/users/${userId}/activate`, { note: 'test' }, adminToken);
  assert.equal(act.status, 200);
  assert.equal(act.data.activated, true);
  assert.equal((await json('GET', `${s.base}/api/good-library`, undefined, token1)).status, 200);
  assert.equal((await json('POST', `${s.base}/api/img-session`, undefined, token1)).status, 200);

  const login2 = await json('POST', `${s.base}/api/auth/login`, { nickname: 'gate_user', password: 'pass123456' });
  assert.equal(login2.status, 200);
  const token2 = login2.data.token;
  const replaced = await json('GET', `${s.base}/api/auth/me`, undefined, token1);
  assert.equal(replaced.status, 401);
  assert.equal(replaced.data.code, 'SESSION_REPLACED');

  // 4) disabled 优先于激活；管理端重置密码同时失效会话
  const disabled = await json('POST', `${s.base}/api/admin/users/${userId}/toggle-disabled`, undefined, adminToken);
  assert.equal(disabled.status, 200);
  assert.equal(disabled.data.disabled, true);
  const gatedDisabled = await json('GET', `${s.base}/api/good-library`, undefined, token2);
  assert.equal(gatedDisabled.status, 403);
  assert.equal(gatedDisabled.data.code, 'ACCOUNT_DISABLED');
  assert.equal((await json('POST', `${s.base}/api/admin/users/${userId}/toggle-disabled`, undefined, adminToken)).data.disabled, false);

  const reset = await json('POST', `${s.base}/api/admin/users/${userId}/reset-password`, { newPassword: 'newpass123' }, adminToken);
  assert.equal(reset.status, 200);
  const afterReset = await json('GET', `${s.base}/api/auth/me`, undefined, token2);
  assert.equal(afterReset.status, 401);
  assert.equal(afterReset.data.code, 'SESSION_REPLACED');

  // 5) 存在 presence / feedback 外键关联的用户仍可删除
  const db = new DatabaseSync(s.dbPath);
  db.prepare("INSERT INTO client_feedback(user_id,type,title,content) VALUES (?,?,?,?)").run(userId, 'feedback', 't', 'c');
  db.close();
  const del = await json('DELETE', `${s.base}/api/admin/users/${userId}`, undefined, adminToken);
  assert.equal(del.status, 200);

});

test('API smoke: missing map tiles return 404 instead of SPA fallback', async (t) => {
  const s = await startServer();
  t.after(() => stopServer(s));
  const tile = await fetch(`${s.base}/map-tiles/amap/11/1685/776.png`, { redirect: 'manual' });
  assert.equal(tile.status, 404);
  assert.doesNotMatch(await tile.text(), /古字真迹审美调研平台/);
});
