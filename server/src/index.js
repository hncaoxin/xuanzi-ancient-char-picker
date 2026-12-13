import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, initDb, getAgeGroup, USER_TYPES } from './db.js';
import { signToken, hashPassword, verifyPassword, authRequired, adminRequired, getUserById, INSECURE_JWT_SECRET } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadCharMap() {
  const candidates = [
    path.resolve(process.env.CHAR_MAP_PATH || ''),
    path.resolve(__dirname, '../../../app/chars_map.json'),
    path.resolve(__dirname, '../chars_map.json'),
    path.resolve(process.cwd(), 'chars_map.json'),
  ].filter(Boolean);
  const m = new Map(); // char -> {simp, trad}
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      if (!fs.statSync(p).isFile()) continue;
      const arr = JSON.parse(fs.readFileSync(p, 'utf-8'));
      if (Array.isArray(arr)) {
        for (const it of arr) {
          const simp = it.s || it.simplified || it.char;
          const trad = it.t || it.traditional || it.char;
          if (simp) m.set(simp, { simplified: simp, traditional: trad || simp });
          if (trad) m.set(trad, { simplified: simp || trad, traditional: trad });
        }
      } else if (arr && typeof arr === 'object') {
        for (const [k,v] of Object.entries(arr)) {
          if (typeof v === 'string') { m.set(k,{simplified:k,traditional:v}); m.set(v,{simplified:k,traditional:v}); }
          else if (v && typeof v==='object') { const simp=v.s||v.simplified||k; const trad=v.t||v.traditional||k; m.set(k,{simplified:simp,traditional:trad}); }
        }
      }
      console.log('[charmap] loaded', m.size, 'from', p);
      return m;
    } catch (e) { console.warn('[charmap] failed', p, e.message); }
  }
  console.log('[charmap] no map found');
  return m;
}
const charMap = loadCharMap();
function charInfo(ch){
  const v = charMap.get(ch);
  if (v) return { char: ch, simplified: v.simplified, traditional: v.traditional, isSimplified: ch===v.simplified, isTraditional: ch===v.traditional, same: v.simplified===v.traditional };
  return { char: ch, simplified: ch, traditional: ch, isSimplified: true, isTraditional: true, same: true };
}
// 字形分类：0 通用 / 1 繁体 / 2 简体（字形级判断，仅用于展示与筛选）
function charVariants(ch) {
  const info = charInfo(ch);
  if (info.same) return { type: 0, variants: [] };
  const type = ch === info.traditional ? 1 : 2;
  const variant = type === 1 ? info.simplified : info.traditional;
  return { type, variants: variant && variant !== ch ? [variant] : [] };
}
const app = express();
app.disable('x-powered-by');

const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const corsOrigins = CORS_ORIGIN === '*' ? '*' : CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean);
app.use(cors({ origin: corsOrigins.length === 1 ? corsOrigins[0] : corsOrigins }));

app.use(express.json({ limit: '1mb' }));
// basic hardening + no-store for API (survey data must be fresh)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});

// --- tiny in-memory rate limiter (per IP + bucket) ---
const buckets = new Map();
function rateLimit({ windowMs, max, key = 'global' }) {
  return (req, res, next) => {
    const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').toString().split(',')[0].trim();
    const k = `${key}:${ip}`;
    const now = Date.now();
    let b = buckets.get(k);
    if (!b || now > b.resetAt) { b = { n: 0, resetAt: now + windowMs }; buckets.set(k, b); }
    b.n++;
    if (b.n > max) {
      res.setHeader('Retry-After', Math.ceil((b.resetAt - now) / 1000));
      return bad(res, '请求过于频繁，请稍后再试', 429);
    }
    next();
  };
}
setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (now > v.resetAt) buckets.delete(k); }, 60_000).unref();

const PORT = Number(process.env.PORT || 3000);
const IMG_DIR = path.resolve(process.env.IMG_DIR || path.resolve(__dirname, '../../../app/cache/img'));
const WEB_DIST = path.resolve(__dirname, '../../web/dist');
const IS_PROD = process.env.NODE_ENV === 'production';

initDb();
ensureAdmin();
normalizeLegacyProgress();

// 旧版曾把繁简对应字同步成 done 但没有任何选票，这里统一恢复为未选。
function normalizeLegacyProgress() {
  const info = db.prepare(`
    UPDATE progress
    SET status='pending', selected_count=0, skip_reason=''
    WHERE status='done'
      AND NOT EXISTS (
        SELECT 1 FROM selections s
        WHERE s.user_id=progress.user_id AND s.char_id=progress.char_id
      )
  `).run();
  if (info.changes) console.log('[migrate] reset done-without-selections rows:', info.changes);
}

function ensureAdmin() {
  const u = process.env.ADMIN_NICKNAME || 'admin';
  const p = process.env.ADMIN_PASSWORD || 'admin123456';
  const exists = db.prepare('SELECT id FROM admins WHERE username=?').get(u);
  if (!exists) {
    db.prepare('INSERT INTO admins(username,password_hash,role) VALUES (?,?,?)').run(u, hashPassword(p), 'admin');
    console.log('[init] admin created:', u);
  }
  if (IS_PROD && INSECURE_JWT_SECRET) console.warn('[SECURITY] JWT_SECRET is default/insecure. Set a strong JWT_SECRET.');
  if (IS_PROD && p === 'admin123456') console.warn('[SECURITY] ADMIN_PASSWORD is default. Change it immediately.');
}

function ok(res, data) { return res.json(data); }
function bad(res, msg, code = 400) { return res.status(code).json({ error: msg }); }
function asInt(v, def, min = 0, max = Number.MAX_SAFE_INTEGER) { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; }
function cleanStr(v, max = 200) { return String(v ?? '').trim().slice(0, max); }
function clientIp(req) { return (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim().slice(0, 80); }
function audit(req, action, target = '', meta = '') {
  try {
    // 外网IP：优先取真实HTTP请求的客户端IP；若传入的是精简user对象（无headers），则回退到meta里的ip
    const ip = req && req.headers ? clientIp(req) : (meta && typeof meta === 'object' && meta.ip ? String(meta.ip) : '');
    db.prepare('INSERT INTO audit_logs(actor_role,actor_id,actor_name,action,target,meta,actor_ip) VALUES (?,?,?,?,?,?,?)')
      .run(req.user?.role || 'system', req.user?.id || null, req.user?.nickname || req.user?.username || '', action, String(target).slice(0, 200), typeof meta === 'string' ? meta.slice(0, 2000) : JSON.stringify(meta).slice(0, 2000), ip);
  } catch (e) { console.warn('[audit] failed', e.message); }
}

// --- static images ---
if (fs.existsSync(IMG_DIR)) {
  app.use('/images', express.static(IMG_DIR, { maxAge: '30d', immutable: true, etag: true }));
  console.log('[img] serving from', IMG_DIR);
} else {
  console.warn('[img] IMG_DIR missing:', IMG_DIR);
}

// --- health/meta ---
app.get('/api/health', (_req, res) => {
  let dbOk = true;
  try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
  res.status(dbOk ? 200 : 503).json({ ok: dbOk, status: dbOk ? 'ok' : 'degraded', now: new Date().toISOString() });
});
app.get('/api/meta', (_req, res) => {
  const chars = db.prepare('SELECT COUNT(*) c FROM characters WHERE enabled=1').get().c;
  const images = db.prepare('SELECT COUNT(*) c FROM images WHERE enabled=1').get().c;
  const users = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  ok(res, { chars, images, users, userTypes: USER_TYPES, ageGroups: ['≤12 少儿','13-17 青少年','18-25 青年','26-40 青壮年','41-59 中年','≥60 老年'] });
});

// --- auth ---
app.post('/api/auth/register', rateLimit({ windowMs: 10 * 60_000, max: 30, key: 'register' }), (req, res) => {
  const name = cleanStr(req.body?.name, 40);
  const nickname = cleanStr(req.body?.nickname, 30);
  const password = String(req.body?.password ?? '');
  const age = req.body?.age;
  const user_type = cleanStr(req.body?.user_type, 30);
  const study_years = cleanStr(req.body?.study_years, 30);
  const level = cleanStr(req.body?.level, 30);
  if (!name || !nickname || !password || age === undefined || age === null || !user_type) return bad(res, '请填写完整：姓名、昵称、密码、年龄、类型');
  if (nickname.length < 2) return bad(res, '昵称至少 2 个字符');
  if (password.length < 6 || password.length > 72) return bad(res, '密码长度需为 6-72 位');
  const ageNum = Number(age);
  if (!Number.isFinite(ageNum) || ageNum < 5 || ageNum > 120) return bad(res, '年龄请填写 5-120 之间的数字');
  if (!USER_TYPES.includes(user_type)) return bad(res, '人群类型不合法');
  const exists = db.prepare('SELECT id FROM users WHERE nickname=?').get(nickname);
  if (exists) return bad(res, '该昵称已被注册，请换一个或直接登录');
  const age_group = getAgeGroup(ageNum);
  const info = db.prepare(`INSERT INTO users(name,nickname,password_hash,age,age_group,user_type,study_years,level)
    VALUES (?,?,?,?,?,?,?,?)`).run(name, nickname, hashPassword(password), ageNum, age_group, user_type, study_years, level);
  const user = getUserById(info.lastInsertRowid);
  const token = signToken({ id: user.id, nickname: user.nickname, role: 'user' });
  audit({ user: { id: user.id, role: 'user', nickname: user.nickname } }, 'user.register', `user:${user.id}`, { nickname });
  ok(res, { token, user });
});

app.post('/api/auth/login', rateLimit({ windowMs: 10 * 60_000, max: 60, key: 'login' }), (req, res) => {
  const nickname = cleanStr(req.body?.nickname, 30);
  const password = String(req.body?.password ?? '');
  if (!nickname || !password) return bad(res, '请输入昵称和密码');
  const row = db.prepare('SELECT id,password_hash,disabled FROM users WHERE nickname=?').get(nickname);
  if (!row || !verifyPassword(password, row.password_hash)) return bad(res, '昵称或密码错误');
  if (row.disabled) return bad(res, '该账号已被停用，请联系管理员', 403);
  db.prepare("UPDATE users SET last_login_at=datetime('now') WHERE id=?").run(row.id);
  const user = getUserById(row.id);
  const token = signToken({ id: user.id, nickname: user.nickname, role: 'user' });
  ok(res, { token, user });
});

app.get('/api/auth/me', authRequired, (req, res) => {
  const user = getUserById(req.user.id);
  if (!user) return bad(res, '用户不存在', 404);
  ok(res, { user });
});

app.post('/api/auth/change-password', authRequired, (req, res) => {
  const oldPassword = String(req.body?.oldPassword ?? '');
  const newPassword = String(req.body?.newPassword ?? '');
  if (!oldPassword || !newPassword) return bad(res, '请填写旧密码和新密码');
  if (newPassword.length < 6 || newPassword.length > 72) return bad(res, '新密码长度需为 6-72 位');
  const row = db.prepare('SELECT id, password_hash FROM users WHERE id=?').get(req.user.id);
  if (!row || !verifyPassword(oldPassword, row.password_hash)) return bad(res, '旧密码错误');
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(newPassword), req.user.id);
  audit(req, 'user.change_password', `user:${req.user.id}`);
  ok(res, { ok: true });
});

// --- user task/progress ---
function getOverallProgress(userId) {
  const total = db.prepare('SELECT COUNT(*) c FROM characters WHERE enabled=1').get().c;
  // 完成口径以真实选票为准：有选票才算 done；只有显式“没有好看的”才算 skipped_none。
  const done = db.prepare(`
    SELECT COUNT(*) c FROM characters c
    WHERE c.enabled=1 AND (
      EXISTS (SELECT 1 FROM selections s WHERE s.user_id=? AND s.char_id=c.id)
      OR EXISTS (SELECT 1 FROM progress p WHERE p.user_id=? AND p.char_id=c.id AND p.status='skipped_none')
    )
  `).get(userId, userId).c;
  const picked = db.prepare('SELECT COUNT(*) c FROM selections WHERE user_id=?').get(userId).c;
  const next = db.prepare(`
    SELECT c.id, c.char FROM characters c
    LEFT JOIN progress p ON p.char_id=c.id AND p.user_id=?
    WHERE c.enabled=1
      AND (p.status IS NULL OR p.status!='skipped_none')
      AND NOT EXISTS (SELECT 1 FROM selections s WHERE s.user_id=? AND s.char_id=c.id)
    ORDER BY c.id LIMIT 1`).get(userId, userId);
  return { total, done, remaining: Math.max(0, total-done), picked, nextCharId: next?.id || null, nextChar: next?.char || null };
}

app.get('/api/task/next', authRequired, (req, res) => {
  const progress = getOverallProgress(req.user.id);
  const charRow = progress.nextCharId
    ? db.prepare('SELECT id,char FROM characters WHERE id=?').get(progress.nextCharId)
    : null;
  if (!charRow) return ok(res, { done: true, progress, char: null, images: [], selectedIds: [] });
  const images = db.prepare(`SELECT id,char,style,author,dynasty,source_title,file_name,rel_path FROM images WHERE char_id=? AND enabled=1 ORDER BY CASE style WHEN '行' THEN 1 WHEN '行书' THEN 1 WHEN '楷' THEN 2 WHEN '楷书' THEN 2 WHEN '隶' THEN 3 WHEN '隶书' THEN 3 WHEN '篆' THEN 4 WHEN '篆书' THEN 4 WHEN '草' THEN 5 WHEN '草书' THEN 5 ELSE 99 END, style, dynasty, author, id`).all(charRow.id)
    .map(img => ({ ...img, url: `/images/${encodeURIComponent(img.file_name)}` }));
  const selectedIds = db.prepare('SELECT image_id FROM selections WHERE user_id=? AND char_id=? ORDER BY id').all(req.user.id, charRow.id).map(r=>r.image_id);
  ok(res, { done: false, progress, char: { ...charRow, meta: charInfo(charRow.char), ...charVariants(charRow.char) }, images, selectedIds });
});

app.get('/api/task/char/:id', authRequired, (req, res) => {
  const charRow = db.prepare('SELECT id,char FROM characters WHERE id=? AND enabled=1').get(Number(req.params.id));
  if (!charRow) return bad(res, '字不存在', 404);
  const images = db.prepare(`SELECT id,char,style,author,dynasty,source_title,file_name,rel_path FROM images WHERE char_id=? AND enabled=1 ORDER BY CASE style WHEN '行' THEN 1 WHEN '行书' THEN 1 WHEN '楷' THEN 2 WHEN '楷书' THEN 2 WHEN '隶' THEN 3 WHEN '隶书' THEN 3 WHEN '篆' THEN 4 WHEN '篆书' THEN 4 WHEN '草' THEN 5 WHEN '草书' THEN 5 ELSE 99 END, style, dynasty, author, id`).all(charRow.id)
    .map(img => ({ ...img, url: `/images/${encodeURIComponent(img.file_name)}` }));
  const selectedIds = db.prepare('SELECT image_id FROM selections WHERE user_id=? AND char_id=? ORDER BY id').all(req.user.id, charRow.id).map(r=>r.image_id);
  const progress = getOverallProgress(req.user.id);
  ok(res, { done: false, progress, char: { ...charRow, meta: charInfo(charRow.char), ...charVariants(charRow.char) }, images, selectedIds });
});

// save selection for a char: selectedIds = array (can be empty when skip_none=true)
app.post('/api/task/char/:id/submit', authRequired, (req, res) => {
  const charId = Number(req.params.id);
  const { selectedIds, skipNone, skipReason, durationMs } = req.body || {};
  const reason = cleanStr(skipReason, 60);
  const dur = asInt(durationMs, 0, 0, 60 * 60 * 1000);
  const client = cleanStr(req.headers['x-client'] || req.body?.client || '', 40);
  const charRow = db.prepare('SELECT id,char FROM characters WHERE id=? AND enabled=1').get(charId);
  if (!charRow) return bad(res, '字不存在', 404);
  const ids = Array.isArray(selectedIds) ? [...new Set(selectedIds.map(Number).filter(n=>Number.isFinite(n)))] : [];

  // validate ids belong to char
  if (ids.length > 0) {
    const placeholders = ids.map(()=>'?').join(',');
    const rows = db.prepare(`SELECT id FROM images WHERE char_id=? AND id IN (${placeholders})`).all(charId, ...ids);
    if (rows.length !== ids.length) return bad(res, '包含无效图片');
  }
  if (ids.length === 0 && !skipNone) {
    // 用户取消全部选择：清空已有选择，回到未作答状态（不记为“没有好看的”）
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM selections WHERE user_id=? AND char_id=?').run(req.user.id, charId);
      db.prepare(`INSERT INTO progress(user_id,char_id,status,selected_count,skip_reason,updated_at) VALUES (?,?,'pending',0,'',datetime('now'))
        ON CONFLICT(user_id,char_id) DO UPDATE SET status='pending', selected_count=0, skip_reason='', updated_at=datetime('now')`)
        .run(req.user.id, charId);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return ok(res, { ok: true, progress: getOverallProgress(req.user.id) });
  }

  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM selections WHERE user_id=? AND char_id=?').run(req.user.id, charId);
    const ins = db.prepare('INSERT OR IGNORE INTO selections(user_id,image_id,char_id,char,duration_ms,client) VALUES (?,?,?,?,?,?)');
    for (const imgId of ids) ins.run(req.user.id, imgId, charId, charRow.char, dur, client);
    const status = ids.length === 0 ? 'skipped_none' : 'done';
    db.prepare(`INSERT INTO progress(user_id,char_id,status,selected_count,skip_reason,updated_at) VALUES (?,?,?,?,?,datetime('now'))
      ON CONFLICT(user_id,char_id) DO UPDATE SET status=excluded.status, selected_count=excluded.selected_count, skip_reason=excluded.skip_reason, updated_at=datetime('now')`)
      .run(req.user.id, charId, status, ids.length, status === 'skipped_none' ? reason : '');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  ok(res, { ok: true, progress: getOverallProgress(req.user.id) });
});

app.get('/api/task/my', authRequired, (req, res) => {
  ok(res, { progress: getOverallProgress(req.user.id) });
});

// list all chars with current user's progress (for left sidebar)
app.get('/api/task/chars', authRequired, (req, res) => {
  const rows = db.prepare(`
    SELECT c.id, c.char,
      CASE
        WHEN COALESCE(sel.cnt, 0) > 0 THEN 'done'
        WHEN p.status = 'skipped_none' THEN 'skipped_none'
        ELSE 'pending'
      END as status,
      COALESCE(sel.cnt, 0) as selected_count,
      COALESCE(ic.cnt, 0) as image_count
    FROM characters c
    LEFT JOIN progress p ON p.char_id=c.id AND p.user_id=?
    LEFT JOIN (SELECT char_id, COUNT(*) cnt FROM selections WHERE user_id=? GROUP BY char_id) sel ON sel.char_id=c.id
    LEFT JOIN (SELECT char_id, COUNT(*) cnt FROM images WHERE enabled=1 GROUP BY char_id) ic ON ic.char_id=c.id
    WHERE c.enabled=1
    ORDER BY c.id
  `).all(req.user.id, req.user.id);
  const items = rows.map((row) => ({ ...row, ...charVariants(row.char) }));
  ok(res, { items, progress: getOverallProgress(req.user.id) });
});

// --- admin ---
app.post('/api/admin/login', rateLimit({ windowMs: 10 * 60_000, max: 30, key: 'admin-login' }), (req, res) => {
  const username = cleanStr(req.body?.username, 50);
  const password = String(req.body?.password ?? '');
  const row = db.prepare('SELECT * FROM admins WHERE username=?').get(username);
  if (!row || !verifyPassword(password, row.password_hash)) return bad(res, '管理员账号或密码错误');
  const token = signToken({ id: row.id, username: row.username, role: 'admin' }, '7d');
  audit({ user: { id: row.id, role: 'admin', username: row.username } }, 'admin.login', `admin:${row.id}`, { ip: clientIp(req) });
  ok(res, { token, admin: { username: row.username, role: row.role } });
});

app.post('/api/admin/change-password', adminRequired, (req, res) => {
  const oldPassword = String(req.body?.oldPassword ?? '');
  const newPassword = String(req.body?.newPassword ?? '');
  if (!oldPassword || !newPassword) return bad(res, '请填写旧密码和新密码');
  if (newPassword.length < 6 || newPassword.length > 72) return bad(res, '新密码长度需为 6-72 位');
  const row = db.prepare('SELECT * FROM admins WHERE id=?').get(req.user.id);
  if (!row || !verifyPassword(oldPassword, row.password_hash)) return bad(res, '旧密码错误');
  db.prepare('UPDATE admins SET password_hash=? WHERE id=?').run(hashPassword(newPassword), req.user.id);
  audit(req, 'admin.change_password', `admin:${req.user.id}`);
  ok(res, { ok: true });
});

app.get('/api/admin/filters', adminRequired, (_req, res) => {
  const styles = db.prepare("SELECT DISTINCT style FROM images WHERE enabled=1 AND style IS NOT NULL AND style<>'' ORDER BY CASE WHEN style='行书' THEN 1 WHEN style='楷书' THEN 2 WHEN style='隶书' THEN 3 WHEN style='篆书' THEN 4 WHEN style='草书' THEN 5 WHEN style='行' THEN 1 WHEN style='楷' THEN 2 WHEN style='隶' THEN 3 WHEN style='篆' THEN 4 WHEN style='草' THEN 5 ELSE 99 END, style").all().map(r=>r.style);
  const userTypes = db.prepare("SELECT DISTINCT user_type FROM users WHERE user_type IS NOT NULL AND user_type<>'' ORDER BY user_type").all().map(r=>r.user_type);
  const ageGroups = db.prepare("SELECT DISTINCT age_group FROM users WHERE age_group IS NOT NULL AND age_group<>'' ORDER BY age_group").all().map(r=>r.age_group);
  const chars = db.prepare("SELECT DISTINCT char FROM selections ORDER BY char LIMIT 500").all().map(r=>r.char);
  ok(res, { styles, userTypes, ageGroups, chars, allUserTypes: USER_TYPES, allAgeGroups: ['≤12 少儿','13-17 青少年','18-25 青年','26-40 青壮年','41-59 中年','≥60 老年'] });
});

app.get('/api/admin/overview', adminRequired, (_req, res) => {
  const users = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  const chars = db.prepare('SELECT COUNT(*) c FROM characters WHERE enabled=1').get().c;
  const images = db.prepare('SELECT COUNT(*) c FROM images WHERE enabled=1').get().c;
  const selections = db.prepare('SELECT COUNT(*) c FROM selections').get().c;
  const done = db.prepare("SELECT COUNT(*) c FROM progress WHERE status IN ('done','skipped_none')").get().c;
  const skippedNone = db.prepare("SELECT COUNT(*) c FROM progress WHERE status = 'skipped_none'").get().c;
  const pickedDone = db.prepare("SELECT COUNT(*) c FROM progress WHERE status = 'done'").get().c;
  const byType = db.prepare(`SELECT user_type, COUNT(*) c FROM users GROUP BY user_type ORDER BY c DESC`).all();
  const byAge = db.prepare(`SELECT age_group, COUNT(*) c FROM users GROUP BY age_group ORDER BY age_group`).all();
  ok(res, { users, chars, images, selections, doneProgress: done, pickedDone, skippedNone, byType, byAge });
});

app.get('/api/admin/users', adminRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 50, 1, 200);
  const q = cleanStr(req.query.q, 60);
  const userType = cleanStr(req.query.user_type, 30);
  const status = cleanStr(req.query.status, 10);
  const where = ['1=1']; const args = [];
  if (q) { where.push('(u.nickname LIKE ? OR u.name LIKE ? OR u.user_type LIKE ? OR u.age_group LIKE ?)'); const like = `%${q}%`; args.push(like, like, like, like); }
  if (userType) { where.push('u.user_type=?'); args.push(userType); }
  if (status === 'on') where.push('COALESCE(u.disabled,0)=0');
  if (status === 'off') where.push('COALESCE(u.disabled,0)=1');
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM users u WHERE ${whereSql}`).get(...args).c;
  const items = db.prepare(`
    SELECT u.id,u.name,u.nickname,u.age,u.age_group,u.user_type,u.study_years,u.level,u.created_at,u.last_login_at,u.disabled,
      (SELECT COUNT(*) FROM selections s WHERE s.user_id=u.id) as pick_count,
      (SELECT COUNT(*) FROM progress p WHERE p.user_id=u.id AND p.status IN ('done','skipped_none')) as done_chars
    FROM users u WHERE ${whereSql} ORDER BY u.id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
  ok(res, { items, total, page, pageSize });
});

app.post('/api/admin/users/:id/reset-password', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const newPassword = String(req.body?.newPassword ?? '');
  if (newPassword.length < 6 || newPassword.length > 72) return bad(res, '新密码长度需为 6-72 位');
  const row = db.prepare('SELECT id,nickname FROM users WHERE id=?').get(id);
  if (!row) return bad(res, '用户不存在', 404);
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(newPassword), id);
  audit(req, 'admin.reset_user_password', `user:${id}`, { nickname: row.nickname });
  ok(res, { ok: true });
});

app.post('/api/admin/users/:id/toggle-disabled', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,nickname,disabled FROM users WHERE id=?').get(id);
  if (!row) return bad(res, '用户不存在', 404);
  const disabled = row.disabled ? 0 : 1;
  db.prepare('UPDATE users SET disabled=? WHERE id=?').run(disabled, id);
  audit(req, disabled ? 'admin.disable_user' : 'admin.enable_user', `user:${id}`, { nickname: row.nickname });
  ok(res, { ok: true, disabled: !!disabled });
});

app.delete('/api/admin/users/:id', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,nickname FROM users WHERE id=?').get(id);
  if (!row) return bad(res, '用户不存在', 404);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM selections WHERE user_id=?').run(id);
    db.prepare('DELETE FROM progress WHERE user_id=?').run(id);
    db.prepare('DELETE FROM users WHERE id=?').run(id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  audit(req, 'admin.delete_user', `user:${id}`, { nickname: row.nickname });
  ok(res, { ok: true });
});

app.get('/api/admin/selections', adminRequired, (req, res) => {
  const { char, style, user_type, age_group } = req.query;
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 100, 1, 500);
  const q = cleanStr(req.query.q, 60);
  const userId = req.query.user_id ? asInt(req.query.user_id, 0, 1) : 0;
  const where = ['1=1']; const args = [];
  if (char) { where.push('s.char=?'); args.push(cleanStr(char, 10)); }
  if (style) { where.push('i.style=?'); args.push(cleanStr(style, 20)); }
  if (user_type) { where.push('u.user_type=?'); args.push(cleanStr(user_type, 30)); }
  if (age_group) { where.push('u.age_group=?'); args.push(cleanStr(age_group, 30)); }
  if (userId) { where.push('s.user_id=?'); args.push(userId); }
  if (q) {
    where.push('(s.char LIKE ? OR i.author LIKE ? OR i.dynasty LIKE ? OR i.source_title LIKE ? OR u.nickname LIKE ? OR u.name LIKE ?)');
    const like = `%${q}%`; args.push(like, like, like, like, like, like);
  }
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM selections s JOIN users u ON u.id=s.user_id JOIN images i ON i.id=s.image_id WHERE ${whereSql}`).get(...args).c;
  const sql = `
    SELECT s.id, s.user_id, s.created_at, s.duration_ms, u.nickname, u.name, u.age_group, u.user_type, s.char, i.style, i.author, i.dynasty, i.source_title, i.file_name
    FROM selections s
    JOIN users u ON u.id=s.user_id
    JOIN images i ON i.id=s.image_id
    WHERE ${whereSql}
    ORDER BY s.id DESC LIMIT ? OFFSET ?`;
  ok(res, { items: db.prepare(sql).all(...args, pageSize, (page - 1) * pageSize), total, page, pageSize });
});

app.get('/api/admin/stats', adminRequired, (_req, res) => {
  const topImages = db.prepare(`
    SELECT i.id, i.char, i.style, i.author, i.dynasty, i.source_title, i.file_name, COUNT(*) votes
    FROM selections s JOIN images i ON i.id=s.image_id
    GROUP BY i.id ORDER BY votes DESC, i.char LIMIT 100`).all().map(r => ({ ...r, url: `/images/${encodeURIComponent(r.file_name)}` }));
  const byStyle = db.prepare(`
    SELECT i.style, COUNT(*) votes FROM selections s JOIN images i ON i.id=s.image_id GROUP BY i.style ORDER BY votes DESC`).all();
  const byDynasty = db.prepare(`
    SELECT i.dynasty, COUNT(*) votes FROM selections s JOIN images i ON i.id=s.image_id GROUP BY i.dynasty ORDER BY votes DESC LIMIT 20`).all();
  const byTypeStyle = db.prepare(`
    SELECT u.user_type, i.style, COUNT(*) votes
    FROM selections s JOIN users u ON u.id=s.user_id JOIN images i ON i.id=s.image_id
    GROUP BY u.user_type, i.style ORDER BY u.user_type, votes DESC`).all();
  const byAgeStyle = db.prepare(`
    SELECT u.age_group, i.style, COUNT(*) votes
    FROM selections s JOIN users u ON u.id=s.user_id JOIN images i ON i.id=s.image_id
    GROUP BY u.age_group, i.style ORDER BY u.age_group, votes DESC`).all();
  const skipReasons = db.prepare(`
    SELECT COALESCE(NULLIF(skip_reason,''), '未填写原因') reason, COUNT(*) c
    FROM progress WHERE status='skipped_none' GROUP BY reason ORDER BY c DESC LIMIT 20`).all();
  const quality = {
    avgDurationMs: Math.round(db.prepare('SELECT AVG(duration_ms) v FROM selections WHERE duration_ms > 0').get().v || 0),
    fastSelections: db.prepare('SELECT COUNT(*) c FROM selections WHERE duration_ms > 0 AND duration_ms < 800').get().c,
    totalSelections: db.prepare('SELECT COUNT(*) c FROM selections').get().c,
    skippedNone: db.prepare("SELECT COUNT(*) c FROM progress WHERE status='skipped_none'").get().c,
    activeUsers7d: db.prepare("SELECT COUNT(DISTINCT user_id) c FROM selections WHERE created_at >= datetime('now','-7 days')").get().c,
  };
  ok(res, { topImages, byStyle, byDynasty, byTypeStyle, byAgeStyle, skipReasons, quality });
});

app.get('/api/admin/export.csv', adminRequired, (req, res) => {
  const mode = cleanStr(req.query.mode, 20) || 'masked'; // masked | full
  const { char, style, user_type, age_group } = req.query;
  const q = cleanStr(req.query.q, 60);
  const userId = req.query.user_id ? asInt(req.query.user_id, 0, 1) : 0;
  const where = ['1=1']; const args = [];
  if (char) { where.push('s.char=?'); args.push(cleanStr(char, 10)); }
  if (style) { where.push('i.style=?'); args.push(cleanStr(style, 20)); }
  if (user_type) { where.push('u.user_type=?'); args.push(cleanStr(user_type, 30)); }
  if (age_group) { where.push('u.age_group=?'); args.push(cleanStr(age_group, 30)); }
  if (userId) { where.push('s.user_id=?'); args.push(userId); }
  if (q) {
    where.push('(s.char LIKE ? OR i.author LIKE ? OR i.dynasty LIKE ? OR i.source_title LIKE ? OR u.nickname LIKE ? OR u.name LIKE ?)');
    const like = `%${q}%`; args.push(like, like, like, like, like, like);
  }
  const whereSql = where.join(' AND ');
  const rows = db.prepare(`
    SELECT s.id, s.created_at, s.duration_ms, u.id as user_id, u.name, u.nickname, u.age, u.age_group, u.user_type, s.char, i.style, i.author, i.dynasty, i.source_title, i.file_name
    FROM selections s JOIN users u ON u.id=s.user_id JOIN images i ON i.id=s.image_id
    WHERE ${whereSql}
    ORDER BY s.id DESC`).all(...args);
  const mask = (v) => {
    const str = String(v ?? '');
    if (!str) return '';
    if (str.length <= 1) return '*';
    return str[0] + '*'.repeat(Math.min(4, str.length - 1));
  };
  const isFull = mode === 'full';
  const header = isFull
    ? ['id','created_at','duration_ms','user_id','name','nickname','age','age_group','user_type','char','style','author','dynasty','source_title','file_name']
    : ['id','created_at','duration_ms','user_id','nickname_masked','age_group','user_type','char','style','author','dynasty','source_title','file_name'];
  const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const line = (r) => isFull
    ? [r.id,r.created_at,r.duration_ms,r.user_id,r.name,r.nickname,r.age,r.age_group,r.user_type,r.char,r.style,r.author,r.dynasty,r.source_title,r.file_name]
    : [r.id,r.created_at,r.duration_ms,r.user_id,mask(r.nickname),r.age_group,r.user_type,r.char,r.style,r.author,r.dynasty,r.source_title,r.file_name];
  const csv = [header.join(','), ...rows.map(r => line(r).map(esc).join(','))].join('\n');
  audit(req, 'admin.export_csv', 'selections', { mode, filters: { char, style, user_type, age_group }, rows: rows.length });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="selections-${mode}.csv"`);
  res.send('\uFEFF' + csv);
});

app.get('/api/admin/audits', adminRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 50, 1, 200);
  const action = cleanStr(req.query.action, 60);
  const actor = cleanStr(req.query.actor, 60);
  const q = cleanStr(req.query.q, 60);
  const where = ['1=1']; const args = [];
  if (action) { where.push('action LIKE ?'); args.push(`%${action}%`); }
  if (actor) { where.push('(actor_name LIKE ? OR CAST(actor_id AS TEXT) LIKE ?)'); args.push(`%${actor}%`, `%${actor}%`); }
  if (q) {
    where.push('(actor_name LIKE ? OR CAST(actor_id AS TEXT) LIKE ? OR action LIKE ? OR target LIKE ? OR meta LIKE ? OR actor_ip LIKE ?)');
    const like = `%${q}%`; args.push(like, like, like, like, like, like);
  }
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM audit_logs WHERE ${whereSql}`).get(...args).c;
  const items = db.prepare(`SELECT id,actor_role,actor_id,actor_name,action,target,meta,actor_ip,created_at FROM audit_logs WHERE ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
  ok(res, { items, total, page, pageSize });
});

// serve built web
if (fs.existsSync(WEB_DIST)) {
  app.use(express.static(WEB_DIST, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      if (filePath.endsWith('.css')) res.setHeader('Content-Type', 'text/css; charset=utf-8');
      if (filePath.endsWith('.webmanifest') || filePath.endsWith('.json')) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
  }));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/images')) return next();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.sendFile(path.join(WEB_DIST, 'index.html'));
  });
  console.log('[web] serving dist from', WEB_DIST);
}

app.listen(PORT, () => {
  console.log(`pick-platform server listening on http://localhost:${PORT}`);
  console.log(`images: ${IMG_DIR}`);
});
