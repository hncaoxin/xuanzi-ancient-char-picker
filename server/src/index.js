import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, initDb, getAgeGroup, USER_TYPES } from './db.js';
import { parseImageInfo, parsePngInfo, validateRepairUpload } from './repairUpload.js';
import { validateRepairVector } from './repairVector.js';
import { selectServingFile } from './imageVariant.js';
import { signToken, hashPassword, verifyPassword, authRequired, adminRequired, getUserById, INSECURE_JWT_SECRET, newSessionId, requireActivatedUser } from './auth.js';
import { cmpVersion as cmpVersionSemver, normalizeVersion, isPrerelease } from './versionCompare.js';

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
// Nginx terminates TLS on the same host and forwards to 127.0.0.1:3001.
app.set('trust proxy', 'loopback');

const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const corsOrigins = CORS_ORIGIN === '*' ? '*' : CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean);
const corsMw = cors({ origin: corsOrigins.length === 1 ? corsOrigins[0] : corsOrigins });
// 图片接口按设计不开放跨站读取（否则第三方页面可用 canvas 抓像素），仅对 /api/img/:id 跳过 CORS。
app.use((req, res, next) => (/^\/api\/img\/[^/]+\/?$/.test(req.path) ? next() : corsMw(req, res, next)));

app.use('/api/security/csp-report', express.json({ type: ['application/csp-report', 'application/reports+json', 'application/json'], limit: '64kb' }));
app.use(express.json({ limit: '1mb' }));
// basic hardening + no-store for API (survey data must be fresh)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noimageindex');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});

// --- tiny in-memory rate limiter (per IP + bucket) ---
const buckets = new Map();
function rateLimit({ windowMs, max, key = 'global' }) {
  return (req, res, next) => {
    const ip = clientIp(req);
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
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) if (now > v.resetAt) buckets.delete(k); }, 60_000).unref();
}

const PORT = Number(process.env.PORT || 3000);
const IMG_DIR = path.resolve(process.env.IMG_DIR || path.resolve(__dirname, '../../../app/cache/img'));
// 修复版本不能写进 IMG_DIR：生产环境图片目录是只读挂载，且需要与原始字迹分开保存。
const REPAIR_DIR = path.resolve(process.env.REPAIR_DIR || path.resolve(__dirname, '../data/repairs'));
const WEB_DIST = path.resolve(__dirname, '../../web/dist');
const IS_PROD = process.env.NODE_ENV === 'production';

try {
  if (!fs.existsSync(REPAIR_DIR)) fs.mkdirSync(REPAIR_DIR, { recursive: true });
} catch (e) {
  console.error('[repair] 修复目录不可写:', REPAIR_DIR, e.message);
}

// 图片尺寸解析见 ./repairUpload.js（纯模块，便于单测）。
function readImageSize(file) {
  try {
    return parseImageInfo(fs.readFileSync(file), path.basename(file));
  } catch {
    return null;
  }
}
function readPngSize(file) { return readImageSize(file); }
function resolveImgFile(name) {
  const base = path.basename(String(name || ''));
  if (!base) return '';
  const abs = path.join(IMG_DIR, base);
  return abs.startsWith(IMG_DIR + path.sep) && fs.existsSync(abs) ? abs : '';
}
function resolveRepairFile(name) {
  const base = path.basename(String(name || ''));
  if (!base) return '';
  const abs = path.join(REPAIR_DIR, base);
  return abs.startsWith(REPAIR_DIR + path.sep) && fs.existsSync(abs) ? abs : '';
}
function resolveVectorFile(name) {
  const base = path.basename(String(name || ''));
  if (!base || !base.endsWith('.svg')) return '';
  const abs = path.join(REPAIR_DIR, base);
  return abs.startsWith(REPAIR_DIR + path.sep) && fs.existsSync(abs) ? abs : '';
}

// --- 图片访问控制配置（禁止匿名/外链/批量获取图片）---
const IMG_URL_TTL = Math.max(60, Number(process.env.IMG_URL_TTL || 3600));            // 签名 URL 有效期（秒）
const IMG_SIGN_KEY = process.env.IMG_SIGN_KEY || process.env.JWT_SECRET || 'pick-dev-img-sign-key';
const IMG_SESS_TTL_MS = 7 * 24 * 3600 * 1000;                                        // 图片会话 cookie 有效期
const IMG_ACCEL = String(process.env.IMG_ACCEL || (IS_PROD ? '1' : '0')) === '1';     // 生产交给 nginx 内部 location 发文件
const IMG_ACCEL_PREFIX = '/_img/';
const IMG_BURST = Math.max(30, Number(process.env.IMG_BURST || 600));                 // 60 秒内取图上限（按用户与 IP 各一份）
const IMG_BURST_LONG = Math.max(IMG_BURST, Number(process.env.IMG_BURST_LONG || 2000)); // 10 分钟上限
const CHAR_ENUM_MAX = Math.max(60, Number(process.env.CHAR_ENUM_MAX || 300));         // 10 分钟内不同字上限
const RISK_BAN_MS = 10 * 60_000;
const IMG_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp' };


if (process.env.PICK_SKIP_INIT_DB !== '1') {
  initDb();
}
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
function getConfig(key, def='') {
  try { const row = db.prepare('SELECT value FROM system_config WHERE key=?').get(String(key)); return row ? String(row.value ?? '') : def; } catch { return def; }
}
function setConfig(key, value) {
  db.prepare(`INSERT INTO system_config(key,value,updated_at) VALUES (?,?,datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')`).run(String(key), String(value ?? ''));
}
const CONFIG_KEYS = new Set(['announcement','announcement_enabled','min_client_version_notice']);
function bad(res, msg, code = 400, extra) { return res.status(code).json({ error: msg, ...(extra && typeof extra === 'object' ? extra : {}) }); }
function asInt(v, def, min = 0, max = Number.MAX_SAFE_INTEGER) { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; }
function cleanStr(v, max = 200) { return String(v ?? '').trim().slice(0, max); }
function cleanClientId(v) { return cleanStr(v, 120).replace(/[^a-zA-Z0-9._:-]/g, '').slice(0, 120); }
function normalizePresenceStatus(v) {
  const s = cleanStr(v, 20).toLowerCase();
  if (['online', 'offline', 'heartbeat'].includes(s)) return s;
  return '';
}
const CLIENT_PRESENCE_OFFLINE_MS = Math.max(60_000, Number(process.env.CLIENT_PRESENCE_OFFLINE_MS || 120_000));
function markStaleClientsOffline() {
  try {
    const cutoffMs = Date.now() - CLIENT_PRESENCE_OFFLINE_MS;
    const before = new Date(cutoffMs).toISOString().slice(0, 19).replace('T', ' ');
    const stale = db.prepare(`
      SELECT id,user_id,client_id,app_name,app_version,platform,ip,reported_ip,country,region,city,lat,lon,user_agent,online_at,last_seen_at
      FROM client_presence
      WHERE status IN ('online','heartbeat') AND last_seen_at < ?
    `).all(before);
    if (!stale.length) return;
    db.exec('BEGIN');
    try {
      const changed = db.prepare(`
        UPDATE client_presence
        SET status='offline', offline_at=COALESCE(offline_at, last_seen_at), updated_at=datetime('now')
        WHERE status IN ('online','heartbeat') AND last_seen_at < ?
      `).run(before);
      if (changed.changes) {
        const userStmt = db.prepare('SELECT nickname,name FROM users WHERE id=?');
        for (const r of stale) {
          const u = r.user_id ? userStmt.get(r.user_id) : null;
          const onlineAtMs = r.online_at ? Date.parse(String(r.online_at).replace(' ', 'T') + 'Z') : NaN;
          // 用 last_seen_at 作为离线时刻，避免扫表延迟把时长算长。
          const endMs = r.last_seen_at ? Date.parse(String(r.last_seen_at).replace(' ', 'T') + 'Z') : NaN;
          const durationMs = (Number.isFinite(onlineAtMs) && Number.isFinite(endMs)) ? Math.max(0, endMs - onlineAtMs) : null;
          insertLoginLog({
            actor_role: 'user',
            user_id: r.user_id,
            username: u?.nickname || u?.name || '',
            client_id: r.client_id,
            app_name: r.app_name,
            app_version: r.app_version,
            platform: r.platform,
            ip: r.ip,
            reported_ip: r.reported_ip,
            country: r.country, region: r.region, city: r.city, lat: r.lat, lon: r.lon,
            user_agent: r.user_agent,
            event: 'client_offline',
            duration_ms: durationMs,
          });
        }
      }
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  } catch (e) { console.warn('[presence] stale-mark failed', e.message); }
}

const LOG_RETENTION_DAYS = Math.max(7, Number(process.env.LOG_RETENTION_DAYS || 90));
const PRESENCE_RETENTION_DAYS = Math.max(7, Number(process.env.PRESENCE_RETENTION_DAYS || 30));
function cleanupOldLogs() {
  try {
    const logCutoff = `-${LOG_RETENTION_DAYS} days`;
    const presenceCutoff = `-${PRESENCE_RETENTION_DAYS} days`;
    const delAudit = db.prepare("DELETE FROM audit_logs WHERE created_at < datetime('now', ?)").run(logCutoff).changes;
    const delLogin = db.prepare("DELETE FROM login_logs WHERE created_at < datetime('now', ?)").run(logCutoff).changes;
    const delPresence = db.prepare("DELETE FROM client_presence WHERE status='offline' AND updated_at < datetime('now', ?)").run(presenceCutoff).changes;
    if (delAudit || delLogin || delPresence) console.log('[retention] cleaned', { audit: delAudit, login: delLogin, presence: delPresence });
  } catch (e) { console.warn('[retention] cleanup failed', e.message); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  setInterval(markStaleClientsOffline, 30_000).unref();
  setInterval(cleanupOldLogs, 6 * 60 * 60_000).unref();
  setTimeout(() => { try { cleanupOldLogs(); } catch {} }, 60_000).unref();
}

// --- geo lookup (best-effort, cached; no external dep) ---
const geoCache = new Map(); // ip -> {country,region,city,lat,lon,ts}
const GEO_TTL_MS = 24 * 60 * 60 * 1000;
function isPrivateIp(ip) {
  const v = String(ip || '').trim().replace(/^::ffff:/i, '');
  if (!v) return true;
  if (v === '::1' || v === '127.0.0.1' || v === 'localhost') return true;
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(v)) return true;
  if (/^(fc|fd|fe80:)/i.test(v)) return true;
  return false;
}
function normalizeIp(ip) { return String(ip || '').trim().replace(/^::ffff:/i, '').slice(0, 80); }
async function lookupGeo(ip) {
  const norm = normalizeIp(ip);
  if (!norm || isPrivateIp(norm)) return null;
  const hit = geoCache.get(norm);
  if (hit && (Date.now() - hit.ts) < GEO_TTL_MS) return hit;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1800);
    // lang=zh-CN 返回中文国家/省市名；坐标由 IP 地理库提供
    const r = await fetch(`http://ip-api.com/json/${encodeURIComponent(norm)}?lang=zh-CN&fields=status,country,regionName,city,lat,lon`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    if (!d || d.status !== 'success') return null;
    const geo = { country: cleanStr(d.country, 60), region: cleanStr(d.regionName, 60), city: cleanStr(d.city, 60), lat: Number.isFinite(Number(d.lat)) ? Number(d.lat) : null, lon: Number.isFinite(Number(d.lon)) ? Number(d.lon) : null, ts: Date.now() };
    geoCache.set(norm, geo);
    if (geoCache.size > 5000) {
      const first = geoCache.keys().next().value;
      if (first) geoCache.delete(first);
    }
    return geo;
  } catch {
    return null;
  }
}
async function resolveGeoForRequest(req, body) {
  // prefer client-reported public ip, else observed source ip
  const reported = normalizeIp(body?.public_ip || body?.publicIp || body?.external_ip || body?.externalIp || body?.reported_ip || '');
  const observed = normalizeIp(clientIp(req));
  const ip = (!isPrivateIp(reported) ? reported : observed);
  const geo = await lookupGeo(ip);
  return { ipObserved: observed, ipReported: reported, geo };
}
function insertLoginLog(entry) {
  try {
    db.prepare(`
      INSERT INTO login_logs(actor_role,user_id,username,client_id,app_name,app_version,platform,ip,reported_ip,country,region,city,lat,lon,user_agent,event,duration_ms,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
    `).run(
      entry.actor_role || 'user',
      entry.user_id || null,
      cleanStr(entry.username, 80),
      cleanStr(entry.client_id, 120),
      cleanStr(entry.app_name, 80),
      cleanStr(entry.app_version, 40),
      cleanStr(entry.platform, 40),
      cleanStr(entry.ip, 80),
      cleanStr(entry.reported_ip, 80),
      cleanStr(entry.country, 60),
      cleanStr(entry.region, 60),
      cleanStr(entry.city, 60),
      Number.isFinite(Number(entry.lat)) ? Number(entry.lat) : null,
      Number.isFinite(Number(entry.lon)) ? Number(entry.lon) : null,
      cleanStr(entry.user_agent, 300),
      cleanStr(entry.event || 'login', 40),
      Number.isFinite(Number(entry.duration_ms)) ? Math.max(0, Math.round(Number(entry.duration_ms))) : null,
    );
  } catch (e) { console.warn('[login_log] insert failed', e.message); }
}
function clientIp(req) {
  // With trust proxy=loopback, Express resolves req.ip from X-Forwarded-For safely.
  const ip = (req.ip || req.socket?.remoteAddress || '').toString().trim();
  return ip.slice(0, 80) || 'unknown';
}
function audit(req, action, target = '', meta = '') {
  try {
    // 外网IP：优先取真实HTTP请求的客户端IP；若传入的是精简user对象（无headers），则回退到meta里的ip
    const ip = req && req.headers ? clientIp(req) : (meta && typeof meta === 'object' && meta.ip ? String(meta.ip) : '');
    db.prepare('INSERT INTO audit_logs(actor_role,actor_id,actor_name,action,target,meta,actor_ip) VALUES (?,?,?,?,?,?,?)')
      .run(req.user?.role || 'system', req.user?.id || null, req.user?.nickname || req.user?.username || '', action, String(target).slice(0, 200), typeof meta === 'string' ? meta.slice(0, 2000) : JSON.stringify(meta).slice(0, 2000), ip);
  } catch (e) { console.warn('[audit] failed', e.message); }
}

// --- 图片访问控制：签名 URL + 浏览器会话绑定 + 行为风控（禁止匿名下载/外链/批量抓取）---
const imgSessions = new Map(); // sid -> { uid, role, exp }
function parseCookies(req) {
  const out = {};
  const raw = req?.headers?.cookie;
  if (!raw) return out;
  for (const part of String(raw).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); }
  }
  return out;
}
// 登录成功后下发 HttpOnly 会话 cookie：签名 URL 被复制到别的浏览器/设备后无法使用
function isHttpsReq(req) {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}
// Secure 三态：IMG_COOKIE_SECURE=1 强制开、=0 强制关、未设置时按请求协议自动判定
function wantSecureCookie(req) {
  const raw = String(process.env.IMG_COOKIE_SECURE ?? '').trim();
  if (raw === '1') return true;
  if (raw === '0') return false;
  return isHttpsReq(req);
}
function imgCookieCandidates(role) {
  const base = role === 'admin' ? 'pick_as' : 'pick_s';
  return [`__Host-${base}`, base];
}
function appendSetCookie(res, value) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, value) : value);
}
function issueImgSession(req, res, user) {
  if (!user || !user.id) return '';
  const role = user.role === 'admin' ? 'admin' : 'user';
  const secure = wantSecureCookie(req);
  const name = secure ? (role === 'admin' ? '__Host-pick_as' : '__Host-pick_s') : (role === 'admin' ? 'pick_as' : 'pick_s');
  const now = Date.now();
  const ck = parseCookies(req);
  const curSid = imgCookieCandidates(role).map((n) => ck[n]).find(Boolean) || '';
  const cur = imgSessions.get(curSid);
  if (cur && cur.uid === user.id && cur.role === role && cur.exp > now) return '';
  const sid = crypto.randomBytes(18).toString('base64url');
  imgSessions.set(sid, { uid: user.id, role, exp: now + IMG_SESS_TTL_MS });
  // __Host- cookie requires Secure + Path=/ and no Domain (OWASP session guidance).
  const attrs = [`${name}=${sid}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${Math.floor(IMG_SESS_TTL_MS / 1000)}`];
  if (secure) attrs.push('Secure');
  appendSetCookie(res, attrs.join('; '));
  return sid;
}
function imgSessionFor(req, uid) {
  const ck = parseCookies(req);
  // 签名 URL 只含 uid（不含 role），管理端预览也用 admin uid 签名，因此此处按 uid 校验；
  // 跨角色混淆需在签名协议中引入 role 才能彻底消除（兼容性变更，留待后续）。
  for (const sid of [ck['__Host-pick_s'], ck.pick_s, ck['__Host-pick_as'], ck.pick_as]) {
    const s = sid ? imgSessions.get(sid) : null;
    if (s && s.uid === uid && s.exp > Date.now()) return s;
  }
  return null;
}
function clearImgSessionsForUser(uid) {
  for (const [sid, s] of imgSessions.entries()) {
    if (s.uid === uid) imgSessions.delete(sid);
  }
}
function clearImgSessionCookie(req, res) {
  const ck = parseCookies(req);
  const secure = wantSecureCookie(req);
  for (const name of ['__Host-pick_s', 'pick_s', '__Host-pick_as', 'pick_as']) {
    if (!ck[name]) continue;
    const attrs = [`${name}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT'];
    if (secure || name.startsWith('__Host-')) attrs.push('Secure');
    appendSetCookie(res, attrs.join('; '));
  }
}
function imgSig(id, exp, uid) {
  return crypto.createHmac('sha256', IMG_SIGN_KEY).update(`${id}.${exp}.${uid}`).digest('base64url').slice(0, 32);
}
// 所有出图入口统一走这里：地址含图片ID+过期时间+用户签名，原文件名不再暴露。
// repair_updated_at 仅作为缓存版本号，保证修复保存后浏览器不会继续展示旧图。
function imageUrl(img, req, ttl = IMG_URL_TTL) {
  const uid = req?.user?.id ?? 0;
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const v = img?.repair_updated_at ? String(img.repair_updated_at).replace(/\D/g, '') : '';
  return `/api/img/${img.id}?exp=${exp}&u=${uid}&s=${imgSig(img.id, exp, uid)}${v ? `&v=${v}` : ''}`;
}

// --- 反爬行为风控：速率 / 长窗口 / 机器节律 / 枚举扫描 → 临时封禁 + 审计 ---
const riskState = new Map(); // key -> { hits:[], charHits:Map, blockedUntil }
function riskCheck(kind, ident, req, res, meta = {}) {
  const now = Date.now();
  const key = `${kind}:${ident}`;
  let st = riskState.get(key);
  if (!st) { st = { hits: [], charHits: new Map(), blockedUntil: 0 }; riskState.set(key, st); }
  const remain = st.blockedUntil - now;
  if (remain > 0) {
    res.setHeader('Retry-After', String(Math.ceil(remain / 1000)));
    return bad(res, `访问过于频繁，已临时限制，请 ${Math.max(1, Math.ceil(remain / 60000))} 分钟后再试`, 429), false;
  }
  st.hits.push(now);
  const win10 = now - 10 * 60_000;
  while (st.hits.length && st.hits[0] < win10) st.hits.shift();
  if (meta.charId) {
    st.charHits.set(Number(meta.charId), now);
    for (const [k, t] of st.charHits) if (t < win10) st.charHits.delete(k);
  }
  const in60 = st.hits.reduce((n, t) => (t > now - 60_000 ? n + 1 : n), 0);
  let reason = '';
  if (kind === 'img' && in60 > IMG_BURST) reason = `60 秒内取图 ${in60} 次（上限 ${IMG_BURST}）`;
  if (!reason && st.hits.length > IMG_BURST_LONG) reason = `10 分钟内请求 ${st.hits.length} 次（上限 ${IMG_BURST_LONG}）`;
  if (!reason && st.charHits.size > CHAR_ENUM_MAX) reason = `10 分钟内翻了 ${st.charHits.size} 个字（上限 ${CHAR_ENUM_MAX}，疑似枚举）`;
  if (!reason && kind === 'api' && st.hits.length >= 60) {
    // 仅对翻字接口生效：人类操作间隔是秒级以上，脚本会以毫秒级等间隔连发。
    // 图片接口天然并发（一个页面同时加载几十张图），不能用节律判据，否则误伤正常浏览。
    const recent = st.hits.slice(-40);
    const gaps = [];
    for (let i = 1; i < recent.length; i++) gaps.push(recent[i] - recent[i - 1]);
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length);
    if (sd < 20) reason = `请求间隔近乎恒定（sd=${sd.toFixed(1)}ms，疑似脚本）`;
  }
  if (!reason) return true;
  st.blockedUntil = now + RISK_BAN_MS;
  st.hits.length = 0;
  st.charHits.clear();
  audit(req, 'risk.auto_ban', key, { reason, kind });
  console.warn('[risk] banned', key, reason);
  res.setHeader('Retry-After', String(Math.ceil(RISK_BAN_MS / 1000)));
  bad(res, '访问过于频繁，已临时限制 10 分钟', 429);
  return false;
}
function riskGuard(kind) {
  return (req, res, next) => {
    const ident = req.user?.id ? `${req.user.role || 'user'}:${req.user.id}` : `ip:${clientIp(req)}`;
    const meta = req.params?.id ? { charId: req.params.id } : {};
    if (riskCheck(kind, ident, req, res, meta)) next();
  };
}

app.get('/api/img/:id', (req, res) => {
  res.removeHeader('Access-Control-Allow-Origin');
  const id = Number.parseInt(req.params.id, 10);
  const exp = Number.parseInt(req.query.exp, 10);
  const uid = Number.parseInt(req.query.u, 10);
  const sig = String(req.query.s || '');
  if (!Number.isFinite(id) || id <= 0 || !Number.isFinite(exp) || !Number.isFinite(uid) || !sig) {
    return bad(res, '无效的图片地址', 403);
  }
  if (exp + 60 < Math.floor(Date.now() / 1000)) return bad(res, '图片链接已过期，请刷新页面', 403);
  const expected = imgSig(id, exp, uid);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return bad(res, '无效的图片地址', 403);
  if (!imgSessionFor(req, uid)) return bad(res, '登录状态已失效，请重新登录后查看', 403);
  if (!riskCheck('img', `user:${uid}`, req, res)) return;
  if (!riskCheck('img', `ip:${clientIp(req)}`, req, res)) return;
  const row = db.prepare('SELECT file_name, repair_file_name, repair_vector_name FROM images WHERE id=?').get(id);
  if (!row) return bad(res, '图片不存在', 404);
  // 出图优先级：矢量 SVG > 修复 PNG（兼容旧数据）> 基础库原图。
  // 矢量/修复版存于可写 REPAIR_DIR，不能交给 nginx /_img/ 只读目录，直接由 node 发送。
  const serving = selectServingFile(row, {
    vector: resolveVectorFile,
    repair: resolveRepairFile,
    original: resolveImgFile,
  });
  const abs = serving?.path;
  if (!abs) return bad(res, '图片不存在', 404);
  const isOriginal = abs && row.file_name && abs === resolveImgFile(row.file_name);
  res.setHeader('Content-Type', serving.mime || IMG_MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=300, no-transform');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('X-Robots-Tag', 'noimageindex, noarchive');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (IMG_ACCEL && isOriginal) {
    res.setHeader('X-Accel-Redirect', IMG_ACCEL_PREFIX + encodeURIComponent(path.basename(String(row.file_name))));
    return res.end();
  }
  return res.sendFile(abs);
});

// 定期清理过期图片会话与闲置风控状态，避免内存堆积
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of imgSessions) if (v.exp < now) imgSessions.delete(k);
    for (const [k, v] of riskState) {
      const idle = (!v.hits.length || v.hits[v.hits.length - 1] < now - 30 * 60_000) && v.blockedUntil < now;
      if (idle) riskState.delete(k);
    }
  }, 5 * 60_000).unref();
}

if (fs.existsSync(IMG_DIR)) {
  console.log('[img] protected route ready, dir =', IMG_DIR, '| accel =', IMG_ACCEL ? 'on' : 'off');
} else {
  console.warn('[img] IMG_DIR missing:', IMG_DIR);
}
// 签图密钥应与 JWT 密钥分离：JWT 泄露时可单独轮换图片签名，反之亦然
if (!process.env.IMG_SIGN_KEY) {
  console.warn('[img] IMG_SIGN_KEY 未配置，正在复用 JWT_SECRET 作为图片签名密钥；生产环境建议配置独立随机串（openssl rand -base64 48）');
}


function revokeUserImgSessions(userId) {
  for (const [sid, sess] of imgSessions) {
    if (sess?.uid === userId) imgSessions.delete(sid);
  }
}

function rotateUserSession(userId) {
  const sid = newSessionId();
  db.prepare("UPDATE users SET current_session_id=?, session_updated_at=datetime('now') WHERE id=?").run(sid, userId);
  revokeUserImgSessions(userId);
  return sid;
}

// --- health/meta ---
// CSP report-only sink (no auth; body is browser-generated). Keep short + non-sensitive.
const cspReportBuckets = new Map();
app.post('/api/security/csp-report', (req, res) => {
  try {
    const ip = clientIp(req);
    const now = Date.now();
    const b = cspReportBuckets.get(ip) || { n: 0, resetAt: now + 60_000 };
    if (now > b.resetAt) { b.n = 0; b.resetAt = now + 60_000; }
    b.n += 1; cspReportBuckets.set(ip, b);
    if (b.n <= 20) {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const report = body['csp-report'] || body;
      const violated = cleanStr(report?.['violated-directive'] || report?.violatedDirective || report?.effectiveDirective || '', 120);
      const blocked = cleanStr(report?.['blocked-uri'] || report?.blockedURL || report?.blockedURI || '', 300);
      const doc = cleanStr(report?.['document-uri'] || report?.documentURL || '', 300);
      console.warn('[csp-report]', JSON.stringify({ ip, violated, blocked, doc: doc.slice(0, 200) }));
    }
  } catch {}
  res.status(204).end();
});

app.get('/api/health', (_req, res) => {
  let dbOk = true;
  try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
  res.status(dbOk ? 200 : 503).json({ ok: dbOk, status: dbOk ? 'ok' : 'degraded', now: new Date().toISOString() });
});
app.get('/api/ready', (_req, res) => {
  const checks = { db: false, backupDir: false };
  try { db.prepare('SELECT 1').get(); checks.db = true; } catch {}
  try {
    const d = process.env.BACKUP_DIR || path.resolve(process.cwd(), 'backups');
    if (fs.existsSync(d)) { fs.accessSync(d, fs.constants.W_OK); checks.backupDir = true; }
  } catch { checks.backupDir = false; }
  const okReady = checks.db; // backup dir is best-effort (managed by timer)
  res.status(okReady ? 200 : 503).json({ ok: okReady, status: okReady ? 'ready' : 'not_ready', checks, now: new Date().toISOString() });
});
app.get('/api/meta', (_req, res) => {
  const chars = db.prepare('SELECT COUNT(*) c FROM characters WHERE enabled=1').get().c;
  const images = db.prepare('SELECT COUNT(*) c FROM images WHERE enabled=1').get().c;
  const users = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  const announcementEnabled = getConfig('announcement_enabled', '0') === '1';
  const announcement = announcementEnabled ? cleanStr(getConfig('announcement', ''), 500) : '';
  ok(res, { chars, images, users, userTypes: USER_TYPES, ageGroups: ['≤12 少儿','13-17 青少年','18-25 青年','26-40 青壮年','41-59 中年','≥60 老年'], announcement, announcementEnabled });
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
  const info = db.prepare(`INSERT INTO users(name,nickname,password_hash,age,age_group,user_type,study_years,level,activated,activated_at,activated_by,activation_note)
    VALUES (?,?,?,?,?,?,?,?,0,'','','')`).run(name, nickname, hashPassword(password), ageNum, age_group, user_type, study_years, level);
  const sid = rotateUserSession(info.lastInsertRowid);
  const user = getUserById(info.lastInsertRowid);
  const token = signToken({ id: user.id, nickname: user.nickname, role: 'user', sid });
  issueImgSession(req, res, { id: user.id, role: 'user' });
  audit({ user: { id: user.id, role: 'user', nickname: user.nickname } }, 'user.register', `user:${user.id}`, { nickname, activated: false });
  ok(res, { token, user });
});

app.post('/api/auth/login', rateLimit({ windowMs: 10 * 60_000, max: 60, key: 'login' }), async (req, res) => {
  const nickname = cleanStr(req.body?.nickname, 30);
  const password = String(req.body?.password ?? '');
  if (!nickname || !password) return bad(res, '请输入昵称和密码');
  const row = db.prepare(`SELECT id,password_hash,disabled,COALESCE(activated,0) as activated FROM users WHERE nickname=?`).get(nickname);
  if (!row || !verifyPassword(password, row.password_hash)) return bad(res, '昵称或密码错误');
  if (row.disabled) return bad(res, '该账号已被停用，请联系管理员', 403);
  db.prepare("UPDATE users SET last_login_at=datetime('now') WHERE id=?").run(row.id);
  const sid = rotateUserSession(row.id); // 单点登录：最后登录有效
  const user = getUserById(row.id);
  const token = signToken({ id: user.id, nickname: user.nickname, role: 'user', sid });
  issueImgSession(req, res, { id: user.id, role: 'user' });
  const ip = clientIp(req);
  const geo = await lookupGeo(ip);
  insertLoginLog({ actor_role: 'user', user_id: user.id, username: user.nickname, ip, reported_ip: '', country: geo?.country, region: geo?.region, city: geo?.city, lat: geo?.lat, lon: geo?.lon, user_agent: req.headers['user-agent'] || '', event: 'login' });
  audit(req, 'user.login', `user:${user.id}`, { ip, country: geo?.country, region: geo?.region, city: geo?.city, activated: !!row.activated });
  ok(res, { token, user });
});

app.get('/api/auth/me', authRequired, (req, res) => {
  const user = getUserById(req.user.id);
  if (!user) return bad(res, '用户不存在', 404);
  issueImgSession(req, res, { id: user.id, role: 'user' });
  ok(res, { user });
});

function revokeImgSessionsForUser(userId, role) {
  const uid = Number(userId);
  for (const [sid, sess] of imgSessions.entries()) {
    if (sess?.uid === uid && sess?.role === role) imgSessions.delete(sid);
  }
}

app.post('/api/auth/change-password', authRequired, (req, res) => {
  const oldPassword = String(req.body?.oldPassword ?? '');
  const newPassword = String(req.body?.newPassword ?? '');
  if (!oldPassword || !newPassword) return bad(res, '请填写旧密码和新密码');
  if (newPassword.length < 6 || newPassword.length > 72) return bad(res, '新密码长度需为 6-72 位');
  const row = db.prepare('SELECT id, password_hash FROM users WHERE id=?').get(req.user.id);
  if (!row || !verifyPassword(oldPassword, row.password_hash)) return bad(res, '旧密码错误');
  const nextSid = newSessionId();
  db.prepare("UPDATE users SET password_hash=?, current_session_id=?, session_updated_at=datetime('now') WHERE id=?").run(hashPassword(newPassword), nextSid, req.user.id);
  revokeImgSessionsForUser(req.user.id, 'user');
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

app.get('/api/task/next', authRequired, riskGuard('api'), (req, res) => {
  const progress = getOverallProgress(req.user.id);
  const charRow = progress.nextCharId
    ? db.prepare('SELECT id,char FROM characters WHERE id=?').get(progress.nextCharId)
    : null;
  if (!charRow) return ok(res, { done: true, progress, char: null, images: [], selectedIds: [] });
  const images = db.prepare(`SELECT id,char,style,author,dynasty,source_title,file_name,rel_path,repair_updated_at FROM images WHERE char_id=? AND enabled=1 ORDER BY CASE style WHEN '行' THEN 1 WHEN '行书' THEN 1 WHEN '楷' THEN 2 WHEN '楷书' THEN 2 WHEN '隶' THEN 3 WHEN '隶书' THEN 3 WHEN '篆' THEN 4 WHEN '篆书' THEN 4 WHEN '草' THEN 5 WHEN '草书' THEN 5 ELSE 99 END, style, dynasty, author, id`).all(charRow.id)
    .map(img => ({ ...img, url: imageUrl(img, req) }));
  const selectedIds = db.prepare('SELECT image_id FROM selections WHERE user_id=? AND char_id=? ORDER BY id').all(req.user.id, charRow.id).map(r=>r.image_id);
  ok(res, { done: false, progress, char: { ...charRow, meta: charInfo(charRow.char), ...charVariants(charRow.char) }, images, selectedIds });
});

app.get('/api/task/char/:id', authRequired, riskGuard('api'), (req, res) => {
  const charRow = db.prepare('SELECT id,char FROM characters WHERE id=? AND enabled=1').get(Number(req.params.id));
  if (!charRow) return bad(res, '字不存在', 404);
  const images = db.prepare(`SELECT id,char,style,author,dynasty,source_title,file_name,rel_path,repair_updated_at FROM images WHERE char_id=? AND enabled=1 ORDER BY CASE style WHEN '行' THEN 1 WHEN '行书' THEN 1 WHEN '楷' THEN 2 WHEN '楷书' THEN 2 WHEN '隶' THEN 3 WHEN '隶书' THEN 3 WHEN '篆' THEN 4 WHEN '篆书' THEN 4 WHEN '草' THEN 5 WHEN '草书' THEN 5 ELSE 99 END, style, dynasty, author, id`).all(charRow.id)
    .map(img => ({ ...img, url: imageUrl(img, req) }));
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

// --- user repair library (read-only) ---
// 仅供普通登录用户按汉字检索“修复库”图片（已生成矢量修复版的条目），用于桌面端预览/选取。
// 不暴露管理字段与管理操作；图片仍通过签名 /api/img 链路出图（修复版优先）。
app.get('/api/repair-library', authRequired, requireActivatedUser, riskGuard('api'), (req, res) => {
  const char = cleanStr(req.query.char, 10);
  const style = cleanStr(req.query.style, 20);
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 24, 1, 100);
  if (!char) return bad(res, '请提供要查询的汉字（char）');

  const charRow = db.prepare('SELECT id,char,enabled FROM characters WHERE char=?').get(char);
  if (!charRow || !charRow.enabled) {
    issueImgSession(req, res, { id: req.user.id, role: 'user' });
    return ok(res, { char: charRow ? { id: charRow.id, char: charRow.char } : { char }, items: [], total: 0, page, pageSize, styles: [] });
  }

  const styleRows = db.prepare(`
    SELECT DISTINCT i.style
    FROM images i
    WHERE i.char_id=? AND i.enabled=1 AND i.repair_vector_name<>''
      AND i.style IS NOT NULL AND i.style<>''
    ORDER BY CASE
      WHEN i.style='行书' OR i.style='行' THEN 1
      WHEN i.style='楷书' OR i.style='楷' THEN 2
      WHEN i.style='隶书' OR i.style='隶' THEN 3
      WHEN i.style='篆书' OR i.style='篆' THEN 4
      WHEN i.style='草书' OR i.style='草' THEN 5
      ELSE 99 END, i.style
  `).all(charRow.id).map(r => r.style);

  const where = ["i.char_id=?", "i.enabled=1", "i.repair_vector_name<>''"];
  const args = [charRow.id];
  if (style) { where.push('i.style=?'); args.push(style); }
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM images i WHERE ${whereSql}`).get(...args).c;
  const rows = db.prepare(`
    SELECT i.id, i.char_id, i.char, i.style, i.author, i.dynasty, i.source_title, i.repair_updated_at, i.repair_vector_name
    FROM images i
    WHERE ${whereSql}
    ORDER BY CASE
      WHEN i.style='行书' OR i.style='行' THEN 1
      WHEN i.style='楷书' OR i.style='楷' THEN 2
      WHEN i.style='隶书' OR i.style='隶' THEN 3
      WHEN i.style='篆书' OR i.style='篆' THEN 4
      WHEN i.style='草书' OR i.style='草' THEN 5
      ELSE 99 END, i.style, i.dynasty, i.author, i.id
    LIMIT ? OFFSET ?
  `).all(...args, pageSize, (page - 1) * pageSize);

  // 确保桌面端首次进入即可拿到图片会话 cookie（即使未显式调用 /api/img-session）
  issueImgSession(req, res, { id: req.user.id, role: 'user' });
  const selectedImageIds = db.prepare('SELECT image_id FROM selections WHERE user_id=? AND char_id=? ORDER BY id').all(req.user.id, charRow.id).map(r => r.image_id);
  const selectedSet = new Set(selectedImageIds);
  const items = rows.map(r => ({
    id: r.id,
    char_id: r.char_id,
    char: r.char,
    style: r.style,
    author: r.author,
    dynasty: r.dynasty,
    source_title: r.source_title,
    hasVector: !!r.repair_vector_name,
    repairedAt: r.repair_updated_at || '',
    inGoodLibrary: selectedSet.has(r.id),
    url: imageUrl({ id: r.id, repair_updated_at: r.repair_updated_at }, req),
    fileUrl: `/api/repair-library/${r.id}/file`,
  }));

  ok(res, {
    char: { id: charRow.id, char: charRow.char, ...charInfo(charRow.char), ...charVariants(charRow.char) },
    items, total, page, pageSize, styles: styleRows, selectedImageIds,
  });
});

// 普通用户图片会话自愈：桌面端可凭 Bearer token 补发图片会话 cookie（与管理员 /api/admin/img-session 对称）。
// 同时提供 /api/auth/img-session（CORS 正常）与 /api/img-session（兼容旧路径；该前缀会跳过 CORS）。
function handleUserImgSession(req, res) {
  issueImgSession(req, res, { id: req.user.id, role: 'user' });
  ok(res, { ok: true, user: { id: req.user.id } });
}
app.post('/api/auth/img-session', authRequired, requireActivatedUser, rateLimit({ windowMs: 60_000, max: 60, key: 'user-img-session' }), handleUserImgSession);
app.post('/api/img-session', authRequired, requireActivatedUser, rateLimit({ windowMs: 60_000, max: 60, key: 'user-img-session' }), handleUserImgSession);

// 退出登录：清理图片会话 cookie，并轮换/失效服务端会话（单点登录 token 立即失效）。
app.post('/api/auth/logout', authRequired, (req, res) => {
  clearImgSessionCookie(req, res);
  if (req.user?.role === 'user') {
    db.prepare("UPDATE users SET current_session_id='', session_updated_at=datetime('now') WHERE id=?").run(req.user.id);
    revokeUserImgSessions(req.user.id);
  } else if (req.user?.role === 'admin') {
    revokeImgSessionsForUser(req.user.id, 'admin');
  }
  ok(res, { ok: true });
});

// 普通用户按图片ID获取“修复库”图片文件（Bearer 鉴权，不依赖图片会话 cookie）。
// 便于桌面端直接预览/调取，避免跨域 cookie 限制；仅允许已修复矢量图。
app.get('/api/repair-library/:id/file', authRequired, requireActivatedUser, rateLimit({ windowMs: 60_000, max: 240, key: 'repair-file' }), (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,char,enabled,file_name,repair_file_name,repair_vector_name FROM images WHERE id=?').get(id);
  if (!row || !row.enabled) return bad(res, '图片不存在', 404);
  if (!row.repair_vector_name) return bad(res, '该图片不在修复库中', 404);
  const serving = selectServingFile(row, {
    vector: resolveVectorFile,
    repair: resolveRepairFile,
    original: resolveImgFile,
  });
  const abs = serving?.path;
  if (!abs) return bad(res, '图片文件不存在', 404);
  res.setHeader('Content-Type', serving.mime || IMG_MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=300, no-transform');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('X-Robots-Tag', 'noimageindex, noarchive');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.sendFile(abs);
});

async function upsertClientPresence(req, event) {
  const body = req.body || {};
  const clientId = cleanClientId(body.client_id || body.clientId || body.device_id || body.deviceId);
  const appName = cleanStr(body.app_name || body.appName || body.software_name || body.softwareName || body.name, 80);
  const appVersion = cleanStr(body.app_version || body.appVersion || body.software_version || body.softwareVersion || body.version, 40);
  const platform = cleanStr(body.platform || body.os || body.device || '', 40);
  const reportedIp = cleanStr(body.public_ip || body.publicIp || body.external_ip || body.externalIp || body.ip || '', 80);
  const detail = body.detail && typeof body.detail === 'object' ? JSON.stringify(body.detail).slice(0, 1000) : cleanStr(body.detail, 1000);
  const status = event === 'offline' ? 'offline' : 'online';
  if (!clientId) return { error: '请提供 client_id（客户端唯一标识）' };
  if (event === 'online' && (!appName || !appVersion)) return { error: '上线时请提供 app_name（软件名称）和 app_version（版本号）' };

  markStaleClientsOffline();
  const ip = clientIp(req);
  const ua = cleanStr(req.headers['user-agent'] || '', 300);
  const nowExpr = "datetime('now')";
  const existing = db.prepare('SELECT id,status,online_at,offline_at,app_name,app_version,platform,reported_ip,detail,country,region,city,lat,lon,geo_updated_at FROM client_presence WHERE user_id=? AND client_id=?').get(req.user.id, clientId);
  const finalName = appName || existing?.app_name || '';
  const finalVersion = appVersion || existing?.app_version || '';
  const finalPlatform = platform || existing?.platform || '';
  const finalReportedIp = reportedIp || existing?.reported_ip || '';
  const finalDetail = detail || existing?.detail || '';

  // Geo: resolve best-effort. Reuse cached/existing geo if IP unchanged and geo exists.
  let geo = null;
  const geoIp = normalizeIp(finalReportedIp) && !isPrivateIp(finalReportedIp) ? normalizeIp(finalReportedIp) : normalizeIp(ip);
  const ipChanged = !existing || normalizeIp(existing.reported_ip || existing.ip || '') !== geoIp;
  if (existing && existing.lat != null && existing.lon != null && !ipChanged) {
    geo = { country: existing.country || '', region: existing.region || '', city: existing.city || '', lat: existing.lat, lon: existing.lon };
  } else {
    geo = await lookupGeo(geoIp);
    if (!geo && existing && existing.lat != null && existing.lon != null) {
      geo = { country: existing.country || '', region: existing.region || '', city: existing.city || '', lat: existing.lat, lon: existing.lon };
    }
  }
  const gCountry = geo?.country || '';
  const gRegion = geo?.region || '';
  const gCity = geo?.city || '';
  const gLat = Number.isFinite(Number(geo?.lat)) ? Number(geo.lat) : null;
  const gLon = Number.isFinite(Number(geo?.lon)) ? Number(geo.lon) : null;

  const prevStatus = existing?.status || null;
  let transition = event;
  if (existing) {
    if (status === 'offline') {
      // 重复 offline 幂等：保留首次 offline_at；不重复记离线日志。
      db.prepare(`
        UPDATE client_presence
        SET app_name=?, app_version=?, platform=?, status='offline', ip=?, reported_ip=?, user_agent=?, detail=?, country=?, region=?, city=?, lat=?, lon=?, geo_updated_at=CASE WHEN ? IS NOT NULL THEN ${nowExpr} ELSE geo_updated_at END, offline_at=COALESCE(offline_at, ${nowExpr}), last_seen_at=${nowExpr}, updated_at=${nowExpr}
        WHERE id=?
      `).run(finalName, finalVersion, finalPlatform, ip, finalReportedIp, ua, finalDetail, gCountry, gRegion, gCity, gLat, gLon, gLat, existing.id);
      if (prevStatus === 'offline') transition = 'offline_repeat';
    } else {
      // 真正上线重置本次会话起点；心跳保留原 online_at。
      // 心跳把 stale/offline 行“复活”时视为新上线：重置 online_at 并记 client_online。
      const revive = event === 'heartbeat' && prevStatus !== 'online';
      const onlineAtExpr = (event === 'online' || revive || !existing.online_at) ? nowExpr : 'online_at';
      if (revive) transition = 'online';
      db.prepare(`
        UPDATE client_presence
        SET app_name=?, app_version=?, platform=?, status='online', ip=?, reported_ip=?, user_agent=?, detail=?, country=?, region=?, city=?, lat=?, lon=?, geo_updated_at=CASE WHEN ? IS NOT NULL THEN ${nowExpr} ELSE geo_updated_at END, online_at=${onlineAtExpr}, offline_at=NULL, last_seen_at=${nowExpr}, updated_at=${nowExpr}
        WHERE id=?
      `).run(finalName, finalVersion, finalPlatform, ip, finalReportedIp, ua, finalDetail, gCountry, gRegion, gCity, gLat, gLon, gLat, existing.id);
    }
  } else {
    db.prepare(`
      INSERT INTO client_presence(user_id,client_id,app_name,app_version,platform,status,ip,reported_ip,user_agent,detail,country,region,city,lat,lon,geo_updated_at,online_at,offline_at,last_seen_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, ${gLat != null ? nowExpr : "''"}, ${status === 'offline' ? 'NULL' : nowExpr}, ${status === 'offline' ? nowExpr : 'NULL'}, ${nowExpr}, ${nowExpr}, ${nowExpr})
    `).run(req.user.id, clientId, finalName, finalVersion, finalPlatform, status, ip, finalReportedIp, ua, finalDetail, gCountry, gRegion, gCity, gLat, gLon);
    transition = status === 'offline' ? 'offline' : 'online';
  }

  const row = db.prepare(`
    SELECT id,user_id,client_id,app_name,app_version,platform,status,ip,reported_ip,country,region,city,lat,lon,user_agent,online_at,offline_at,last_seen_at,updated_at
    FROM client_presence WHERE user_id=? AND client_id=?
  `).get(req.user.id, clientId);

  // 避免心跳刷屏审计日志：仅 online/offline 或状态转换（如 heartbeat 复活）记录。
  const shouldAudit = event !== 'heartbeat' || transition === 'online';
  if (shouldAudit) {
    audit(req, transition === 'offline' || transition === 'offline_repeat' ? 'client.offline' : 'client.online', `client:${clientId}`, {
      client_id: clientId,
      app_name: finalName,
      app_version: finalVersion,
      platform: finalPlatform,
      ip,
      reported_ip: finalReportedIp,
      country: gCountry, region: gRegion, city: gCity,
      event,
      transition,
    });
  }

  // 登录日志：上线/下线记录；心跳仅更新 presence，不刷屏。
  // heartbeat 复活离线/stale 会话时按 online 记一次（新会话）。
  const shouldLogOnline = transition === 'online' && (event === 'online' || (event === 'heartbeat' && prevStatus !== 'online') || !existing);
  const shouldLogOffline = transition === 'offline' && prevStatus !== 'offline';
  if (shouldLogOnline || shouldLogOffline) {
    const u = db.prepare('SELECT nickname,name FROM users WHERE id=?').get(req.user.id);
    const durationMs = (shouldLogOffline && existing?.online_at)
      ? Math.max(0, Date.now() - Date.parse(String(existing.online_at).replace(' ', 'T') + 'Z'))
      : null;
    insertLoginLog({
      actor_role: 'user',
      user_id: req.user.id,
      username: (u?.nickname || u?.name || ''),
      client_id: clientId,
      app_name: finalName,
      app_version: finalVersion,
      platform: finalPlatform,
      ip,
      reported_ip: finalReportedIp,
      country: gCountry, region: gRegion, city: gCity, lat: gLat, lon: gLon,
      user_agent: ua,
      event: shouldLogOffline ? 'client_offline' : 'client_online',
      duration_ms: durationMs,
    });
  }
  return { ok: true, event, presence: row };
}

// --- desktop client presence (上线/心跳/离线) ---
app.post('/api/client/online', authRequired, rateLimit({ windowMs: 60_000, max: 120, key: 'client-online' }), async (req, res) => {
  const r = await upsertClientPresence(req, 'online');
  if (r.error) return bad(res, r.error);
  ok(res, r);
});

app.post('/api/client/heartbeat', authRequired, rateLimit({ windowMs: 60_000, max: 240, key: 'client-heartbeat' }), async (req, res) => {
  const r = await upsertClientPresence(req, 'heartbeat');
  if (r.error) return bad(res, r.error);
  ok(res, r);
});

app.post('/api/client/offline', authRequired, rateLimit({ windowMs: 60_000, max: 120, key: 'client-offline' }), async (req, res) => {
  const r = await upsertClientPresence(req, 'offline');
  if (r.error) return bad(res, r.error);
  ok(res, r);
});

// 查询当前用户自己的客户端在线状态（桌面端调试/展示可用）
app.get('/api/client/presence', authRequired, (req, res) => {
  markStaleClientsOffline();
  const rows = db.prepare(`
    SELECT id,client_id,app_name,app_version,platform,status,ip,reported_ip,country,region,city,lat,lon,online_at,offline_at,last_seen_at,updated_at
    FROM client_presence WHERE user_id=? ORDER BY last_seen_at DESC LIMIT 50
  `).all(req.user.id);
  ok(res, { items: rows });
});

// 用户“好字入库”（专用触发）：可一次入库多张修复库图片。
// 与现有 selections/好字库模型一致（按 image_id 记录），采用“增量入库”（不删除该字已有选中）。
// 会同步更新 progress（selected_count/status），与现有好字库统计口径兼容。
app.post('/api/good-library', authRequired, requireActivatedUser, rateLimit({ windowMs: 60_000, max: 60, key: 'good-library' }), (req, res) => {
  const rawIds = Array.isArray(req.body?.imageIds) ? req.body.imageIds : [];
  const ids = [...new Set(rawIds.map(n => asInt(n, 0, 1)))].filter(n => n > 0);
  if (ids.length === 0) return bad(res, '请提供要入库的图片 imageIds');
  if (ids.length > 100) return bad(res, '单次入库图片数量不能超过 100');

  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT id, char_id, char, style, repair_vector_name, enabled
    FROM images
    WHERE id IN (${placeholders})
  `).all(...ids);
  if (rows.length !== ids.length) return bad(res, '包含无效图片');
  const badRow = rows.find(r => !r.enabled);
  if (badRow) return bad(res, '包含已下架图片');
  const notRepaired = rows.find(r => !r.repair_vector_name);
  if (notRepaired) return bad(res, '仅支持将修复库图片入库好字库');
  const charIds = [...new Set(rows.map(r => r.char_id))];
  if (charIds.length !== 1) return bad(res, '一次只能入库同一个字的图片');
  const charId = charIds[0];
  const charRow = db.prepare('SELECT id,char,enabled FROM characters WHERE id=?').get(charId);
  if (!charRow || !charRow.enabled) return bad(res, '字不存在');

  const dur = asInt(req.body?.durationMs, 0, 0, 60 * 60 * 1000);
  const client = cleanStr(req.headers['x-client'] || req.body?.client || '', 40);

  let inserted = 0;
  let selectedCount = 0;
  db.exec('BEGIN');
  try {
    const ins = db.prepare('INSERT OR IGNORE INTO selections(user_id,image_id,char_id,char,duration_ms,client) VALUES (?,?,?,?,?,?)');
    for (const imgId of ids) {
      const info = ins.run(req.user.id, imgId, charId, charRow.char, dur, client);
      if (info && Number(info.changes) > 0) inserted += 1;
    }
    selectedCount = db.prepare('SELECT COUNT(*) c FROM selections WHERE user_id=? AND char_id=?').get(req.user.id, charId).c;
    db.prepare(`INSERT INTO progress(user_id,char_id,status,selected_count,skip_reason,updated_at) VALUES (?,?,?,?,?,datetime('now'))
      ON CONFLICT(user_id,char_id) DO UPDATE SET status=excluded.status, selected_count=excluded.selected_count, skip_reason='', updated_at=datetime('now')`)
      .run(req.user.id, charId, selectedCount > 0 ? 'done' : 'pending', selectedCount, '');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }

  audit(req, 'user.good_library_add', `char:${charRow.char}`, { charId, imageIds: ids, inserted, selectedCount });
  ok(res, { ok: true, char: { id: charRow.id, char: charRow.char }, requested: ids.length, inserted, selectedCount, imageIds: ids });
});

// 用户查看自己的好字库（按图片粒度，与 selections 一致），支持按字/书体筛选。
app.get('/api/good-library', authRequired, requireActivatedUser, (req, res) => {
  const char = cleanStr(req.query.char, 10);
  const style = cleanStr(req.query.style, 20);
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 24, 1, 100);
  const where = ['s.user_id=?', 'i.enabled=1'];
  const args = [req.user.id];
  if (char) { where.push('s.char=?'); args.push(char); }
  if (style) { where.push('i.style=?'); args.push(style); }
  const whereSql = where.join(' AND ');
  const join = 'FROM selections s JOIN images i ON i.id=s.image_id';
  const total = db.prepare(`SELECT COUNT(*) c ${join} WHERE ${whereSql}`).get(...args).c;
  const rows = db.prepare(`
    SELECT s.id, s.image_id, s.char_id, s.char, i.style, i.author, i.dynasty, i.source_title,
      i.repair_updated_at, i.repair_vector_name, s.created_at
    ${join} WHERE ${whereSql}
    ORDER BY s.created_at DESC, s.id DESC
    LIMIT ? OFFSET ?
  `).all(...args, pageSize, (page - 1) * pageSize);
  issueImgSession(req, res, { id: req.user.id, role: 'user' });
  const items = rows.map(r => ({
    id: r.id,
    image_id: r.image_id,
    char_id: r.char_id,
    char: r.char,
    style: r.style,
    author: r.author,
    dynasty: r.dynasty,
    source_title: r.source_title,
    hasVector: !!r.repair_vector_name,
    repairedAt: r.repair_updated_at || '',
    created_at: r.created_at,
    url: imageUrl({ id: r.image_id, repair_updated_at: r.repair_updated_at }, req),
    fileUrl: `/api/repair-library/${r.image_id}/file`,
  }));
  ok(res, { items, total, page, pageSize });
});

// --- admin ---
app.post('/api/admin/login', rateLimit({ windowMs: 10 * 60_000, max: 30, key: 'admin-login' }), async (req, res) => {
  const username = cleanStr(req.body?.username, 50);
  const password = String(req.body?.password ?? '');
  const row = db.prepare('SELECT * FROM admins WHERE username=?').get(username);
  if (!row || !verifyPassword(password, row.password_hash)) return bad(res, '管理员账号或密码错误');
  const token = signToken({ id: row.id, username: row.username, role: 'admin' }, '7d');
  issueImgSession(req, res, { id: row.id, role: 'admin' });
  const ip = clientIp(req);
  const geo = await lookupGeo(ip);
  audit({ user: { id: row.id, role: 'admin', username: row.username } }, 'admin.login', `admin:${row.id}`, { ip, country: geo?.country, region: geo?.region, city: geo?.city });
  insertLoginLog({ actor_role: 'admin', user_id: row.id, username: row.username, ip, reported_ip: '', country: geo?.country, region: geo?.region, city: geo?.city, lat: geo?.lat, lon: geo?.lon, user_agent: req.headers['user-agent'] || '', event: 'login' });
  ok(res, { token, admin: { username: row.username, role: row.role } });
});

// 管理员图片会话自愈：服务重启后内存会话表会清空，已登录后台可凭 Bearer token 补发 cookie，
// 否则旧 cookie 仍在浏览器里但服务端已不认，所有签名缩略图都会 403。
app.post('/api/admin/img-session', adminRequired, rateLimit({ windowMs: 60_000, max: 60, key: 'admin-img-session' }), (req, res) => {
  issueImgSession(req, res, { id: req.user.id, role: 'admin' });
  ok(res, { ok: true });
});

// 管理端登出：撤销图片会话 cookie（管理员 JWT 不纳入单点登录，仅本地清除）。
app.post('/api/admin/logout', adminRequired, (req, res) => {
  clearImgSessionCookie(req, res);
  revokeImgSessionsForUser(req.user.id, 'admin');
  audit(req, 'admin.logout', `admin:${req.user.id}`);
  ok(res, { ok: true });
});

app.post('/api/admin/change-password', adminRequired, (req, res) => {
  const oldPassword = String(req.body?.oldPassword ?? '');
  const newPassword = String(req.body?.newPassword ?? '');
  if (!oldPassword || !newPassword) return bad(res, '请填写旧密码和新密码');
  if (newPassword.length < 6 || newPassword.length > 72) return bad(res, '新密码长度需为 6-72 位');
  const row = db.prepare('SELECT * FROM admins WHERE id=?').get(req.user.id);
  if (!row || !verifyPassword(oldPassword, row.password_hash)) return bad(res, '旧密码错误');
  db.prepare('UPDATE admins SET password_hash=? WHERE id=?').run(hashPassword(newPassword), req.user.id);
  revokeImgSessionsForUser(req.user.id, 'admin');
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

// --- 图片修复（单字粒度）---
// 原图只读保存，修复结果另存为独立 PNG；前端以 sign URL 展示，可随时还原。
app.get('/api/admin/images', adminRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 24, 1, 60);
  const q = cleanStr(req.query.q, 60);
  const char = cleanStr(req.query.char, 10);
  const style = cleanStr(req.query.style, 20);
  const state = cleanStr(req.query.state, 10);
  const where = []; const args = [];
  if (state === 'removed') {
    where.push('i.enabled=0');
  } else {
    where.push('i.enabled=1');
    if (state === 'repaired') where.push("i.repair_vector_name<>''");
    else if (state === 'pending') where.push("(i.repair_vector_name IS NULL OR i.repair_vector_name='')");
  }
  if (q) {
    where.push('(i.char LIKE ? OR i.author LIKE ? OR i.dynasty LIKE ? OR i.source_title LIKE ? OR i.file_name LIKE ?)');
    const like = `%${q}%`; args.push(like, like, like, like, like);
  }
  if (char) { where.push('i.char=?'); args.push(char); }
  if (style) { where.push('i.style=?'); args.push(style); }
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM images i WHERE ${whereSql}`).get(...args).c;
  const rows = db.prepare(`
    SELECT i.id, i.char, i.style, i.author, i.dynasty, i.source_title, i.file_name, i.enabled,
      i.repair_file_name, i.repair_updated_at, i.repair_count,
      i.repair_scale, i.repair_width, i.repair_height, i.repair_vector_name
    FROM images i WHERE ${whereSql}
    ORDER BY i.char, i.id LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
  const items = rows.map(r => ({
    ...r,
    repaired: !!r.repair_vector_name,
    hasVector: !!r.repair_vector_name,
    removed: !r.enabled,
    url: imageUrl(r, req),
  }));
  ok(res, { items, total, page, pageSize });
});

// 好字库：用户选字的策展视图，不复制图片；url 自动优先修复图、无修复回退原图。
app.get('/api/admin/good-library', adminRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 24, 1, 60);
  const char = cleanStr(req.query.char, 10);
  const style = cleanStr(req.query.style, 20);
  const userId = asInt(req.query.userId, 0, 0);
  const where = ['i.enabled=1'];
  const args = [];
  if (char) { where.push('s.char=?'); args.push(char); }
  if (style) { where.push('i.style=?'); args.push(style); }
  if (userId) { where.push('s.user_id=?'); args.push(userId); }
  const whereSql = where.join(' AND ');
  const join = 'FROM selections s JOIN images i ON i.id=s.image_id JOIN users u ON u.id=s.user_id';
  const total = db.prepare(`SELECT COUNT(*) c ${join} WHERE ${whereSql}`).get(...args).c;
  const rows = db.prepare(`
    SELECT s.id, s.user_id, u.nickname, u.name, s.char, i.style, i.author, s.image_id,
      i.repair_file_name, i.repair_updated_at, i.repair_scale, i.repair_vector_name, s.created_at
    ${join} WHERE ${whereSql}
    ORDER BY s.created_at DESC, s.id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
  const items = rows.map(r => ({
    id: r.id,
    user_id: r.user_id,
    user_label: r.nickname || r.name || `用户${r.user_id}`,
    char: r.char,
    style: r.style,
    author: r.author,
    image_id: r.image_id,
    repaired: !!r.repair_vector_name,
    hasVector: !!r.repair_vector_name,
    scale: r.repair_vector_name ? (r.repair_scale || 1) : 1,
    created_at: r.created_at,
    url: imageUrl({ id: r.image_id, repair_updated_at: r.repair_updated_at }, req),
    fileUrl: `/api/repair-library/${r.image_id}/file`,
  }));
  ok(res, { items, total, page, pageSize });
});

// 原图/当前修复图：编辑器用 Bearer 拉取 blob，避免依赖可枚举的静态目录
app.get('/api/admin/images/:id/file', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,file_name,repair_file_name FROM images WHERE id=?').get(id);
  if (!row) return bad(res, '图片不存在', 404);
  const variant = cleanStr(req.query.variant, 10) === 'original' ? 'original' : 'current';
  const abs = variant === 'original'
    ? resolveImgFile(row.file_name)
    : (resolveRepairFile(row.repair_file_name) || resolveImgFile(row.file_name));
  if (!abs) return bad(res, '图片不存在', 404);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', IMG_MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.sendFile(abs);
});

// 矢量修复：与 PNG 分开保存（PNG 走原始二进制 body，矢量走 SVG 文本 body）。
// 仅保存白名单 SVG，且 viewBox 必须与本次 PNG 尺寸一致；失败只影响矢量，不影响 PNG 主链路。
app.get('/api/admin/images/:id/vector', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,repair_vector_name FROM images WHERE id=?').get(id);
  if (!row) return bad(res, '图片不存在', 404);
  const abs = resolveVectorFile(row.repair_vector_name);
  if (!abs) return bad(res, '暂无矢量图，请先生成曲线并保存', 404);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline');
  // 即使校验被绕过，浏览器内联打开时也不允许脚本/外链执行。
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'none'");
  return res.sendFile(abs);
});

app.post('/api/admin/images/:id/vector', adminRequired, rateLimit({ windowMs: 10 * 60_000, max: 120, key: 'admin-vector' }),
  express.raw({ type: ['image/svg+xml', 'text/plain', 'application/xml', 'application/octet-stream'], limit: '2mb' }), (req, res) => {
    const id = asInt(req.params.id, 0, 1);
    const row = db.prepare('SELECT id,char,repair_file_name,repair_width,repair_height,repair_vector_name FROM images WHERE id=?').get(id);
    if (!row) return bad(res, '图片不存在', 404);
    const width = asInt(req.headers['x-repair-width'] ?? req.query.width, 0, 1);
    const height = asInt(req.headers['x-repair-height'] ?? req.query.height, 0, 1);
    const text = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : (typeof req.body === 'string' ? req.body : '');
    const check = validateRepairVector({ text, width, height });
    if (!check.ok) return bad(res, check.error);
    const fileName = `repair-vector-${id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.svg`;
    const abs = path.join(REPAIR_DIR, fileName);
    const tmp = `${abs}.tmp`;
    try {
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, abs);
      // repair_updated_at 作为 imageUrl 的缓存版本号，必须随矢量更新一起推进。
      db.prepare("UPDATE images SET repair_vector_name=?, repair_updated_at=datetime('now') WHERE id=?").run(fileName, id);
      if (row.repair_vector_name && row.repair_vector_name !== fileName) {
        const old = path.join(REPAIR_DIR, path.basename(row.repair_vector_name));
        try { if (fs.existsSync(old)) fs.unlinkSync(old); } catch (e) { console.warn('[vector] 清理旧文件失败', old, e.message); }
      }
    } catch (e) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
      try { if (fs.existsSync(abs)) fs.unlinkSync(abs); } catch { /* ignore */ }
      console.error('[vector] save failed', e);
      return bad(res, '保存矢量图失败', 500);
    }
    audit(req, 'admin.image_vector', `image:${id}`, {
      char: row.char, bytes: check.info.bytes, paths: check.info.pathCount,
      width, height,
    });
    const fresh = db.prepare('SELECT repair_updated_at FROM images WHERE id=?').get(id);
    ok(res, { ok: true, vectorUrl: `/api/admin/images/${id}/vector`, url: imageUrl({ id, repair_updated_at: fresh?.repair_updated_at }, req), repairedAt: fresh?.repair_updated_at || '', pathCount: check.info.pathCount });
  });

// 矢量单一轨制下停用 PNG 修复写入（前端不再调用）；保留端点以避免旧客户端误用时写入不可见数据。
app.post('/api/admin/images/:id/repair', adminRequired, rateLimit({ windowMs: 10 * 60_000, max: 120, key: 'admin-repair' }),
  express.raw({ type: ['image/png', 'application/octet-stream'], limit: '64mb' }), (req, res) => {
    return bad(res, '修复已切换为矢量模式，请在客户端保存矢量图（SVG）', 410);
    const id = asInt(req.params.id, 0, 1);
    const rawScale = req.headers['x-repair-scale'] ?? req.query.scale;
    const scale = rawScale == null || rawScale === '' ? 1 : Number(rawScale);
    const row = db.prepare('SELECT id,char,file_name,repair_file_name,repair_count FROM images WHERE id=?').get(id);
    if (!row) return bad(res, '图片不存在', 404);
    const png = parsePngInfo(req.body);
    if (!png) return bad(res, '修复结果必须是有效的 PNG 图片（不超过 8192×8192 / 1600 万像素）');
    if (png.bitDepth !== 8 || (png.colorType !== 6 && png.colorType !== 2)) return bad(res, '仅支持 8 位 RGB/RGBA PNG');
    const origAbs = resolveImgFile(row.file_name);
    if (!origAbs) return bad(res, '原始图片不存在', 404);
    const orig = readImageSize(origAbs);
    if (!orig) return bad(res, '原始图片格式异常或不受支持（需 PNG/JPG），无法校验', 500);
    const check = validateRepairUpload({ original: orig, png, scale });
    if (!check.ok) return bad(res, check.error);
    const fileName = `repair-${id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.png`;
    const abs = path.join(REPAIR_DIR, fileName);
    const tmp = `${abs}.tmp`;
    try {
      fs.writeFileSync(tmp, req.body);
      fs.renameSync(tmp, abs);
      db.prepare("UPDATE images SET repair_file_name=?, repair_updated_at=datetime('now'), repair_count=repair_count+1, repair_scale=?, repair_width=?, repair_height=? WHERE id=?")
        .run(fileName, scale, png.width, png.height, id);
      if (row.repair_file_name && row.repair_file_name !== fileName) {
        const old = path.join(REPAIR_DIR, path.basename(row.repair_file_name));
        try { if (fs.existsSync(old)) fs.unlinkSync(old); } catch (e) { console.warn('[repair] 清理旧修复文件失败', old, e.message); }
      }
    } catch (e) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
      try { if (fs.existsSync(abs)) fs.unlinkSync(abs); } catch { /* ignore */ }
      console.error('[repair] save failed', e);
      return bad(res, '保存修复图片失败', 500);
    }
    const fresh = db.prepare('SELECT repair_updated_at,repair_count FROM images WHERE id=?').get(id);
    audit(req, 'admin.image_repair', `image:${id}`, {
      char: row.char, file_name: row.file_name, bytes: req.body.length,
      width: png.width, height: png.height, scale,
      repair_count: fresh?.repair_count || 0,
    });
    ok(res, {
      ok: true,
      url: imageUrl({ id, repair_updated_at: fresh?.repair_updated_at }, req),
      repairedAt: fresh?.repair_updated_at || '',
      repairCount: fresh?.repair_count || 0,
    });
  });

app.delete('/api/admin/images/:id/repair', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,char,file_name,repair_file_name,repair_vector_name FROM images WHERE id=?').get(id);
  if (!row) return bad(res, '图片不存在', 404);
  if (row.repair_file_name) {
    const abs = path.join(REPAIR_DIR, path.basename(row.repair_file_name));
    try { if (fs.existsSync(abs)) fs.unlinkSync(abs); } catch (e) { console.warn('[repair] 删除修复文件失败', abs, e.message); }
  }
  if (row.repair_vector_name) {
    const abs = path.join(REPAIR_DIR, path.basename(row.repair_vector_name));
    try { if (fs.existsSync(abs)) fs.unlinkSync(abs); } catch (e) { console.warn('[vector] 删除矢量文件失败', abs, e.message); }
  }
  db.prepare("UPDATE images SET repair_file_name='', repair_updated_at='', repair_count=0, repair_scale=1, repair_width=0, repair_height=0, repair_vector_name='' WHERE id=?").run(id);
  audit(req, 'admin.image_restore', `image:${id}`, { char: row.char, file_name: row.file_name, previous: row.repair_file_name });
  ok(res, { ok: true });
});

// 图片删除：软删除（enabled=0）。选字端与修复列表立即不再出现，
// 已有选票/统计/审计保持完整，原图与修复文件均保留，可随时恢复。
app.delete('/api/admin/images/:id', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,char,file_name,enabled FROM images WHERE id=?').get(id);
  if (!row) return bad(res, '图片不存在', 404);
  if (!row.enabled) return ok(res, { ok: true, enabled: 0, already: true });
  db.prepare('UPDATE images SET enabled=0 WHERE id=?').run(id);
  audit(req, 'admin.image_delete', `image:${id}`, { char: row.char, file_name: row.file_name });
  ok(res, { ok: true, enabled: 0 });
});

app.post('/api/admin/images/:id/enable', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,char,file_name,enabled FROM images WHERE id=?').get(id);
  if (!row) return bad(res, '图片不存在', 404);
  if (row.enabled) return ok(res, { ok: true, enabled: 1, already: true });
  db.prepare('UPDATE images SET enabled=1 WHERE id=?').run(id);
  audit(req, 'admin.image_enable', `image:${id}`, { char: row.char, file_name: row.file_name });
  ok(res, { ok: true, enabled: 1 });
});


// 管理端查看客户端上报状态（上线/心跳/离线）
app.get('/api/admin/client-presence', adminRequired, (req, res) => {
  markStaleClientsOffline();
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 50, 1, 200);
  const status = normalizePresenceStatus(req.query.status);
  const q = cleanStr(req.query.q, 100);
  const where = [];
  const args = [];
  if (status) { where.push('p.status=?'); args.push(status === 'heartbeat' ? 'online' : status); }
  if (q) {
    where.push('(u.nickname LIKE ? OR u.name LIKE ? OR p.client_id LIKE ? OR p.app_name LIKE ? OR p.app_version LIKE ? OR p.ip LIKE ? OR p.reported_ip LIKE ?)');
    const like = `%${q}%`;
    args.push(like, like, like, like, like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const join = 'FROM client_presence p LEFT JOIN users u ON u.id=p.user_id';
  const total = db.prepare(`SELECT COUNT(*) c ${join} ${whereSql}`).get(...args).c;
  const items = db.prepare(`
    SELECT p.id,p.user_id,u.nickname,u.name,p.client_id,p.app_name,p.app_version,p.platform,p.status,p.ip,p.reported_ip,p.country,p.region,p.city,p.lat,p.lon,p.user_agent,p.online_at,p.offline_at,p.last_seen_at,p.updated_at
    ${join} ${whereSql}
    ORDER BY p.last_seen_at DESC, p.id DESC
    LIMIT ? OFFSET ?
  `).all(...args, pageSize, (page - 1) * pageSize);
  ok(res, { items, total, page, pageSize });
});

// 客户端地图点位（全部/在线）

app.get('/api/admin/config', adminRequired, (_req, res) => {
  ok(res, {
    announcement_enabled: getConfig('announcement_enabled', '0') === '1',
    announcement: getConfig('announcement', ''),
    min_client_version_notice: getConfig('min_client_version_notice', ''),
  });
});
app.post('/api/admin/config', adminRequired, (req, res) => {
  const body = req.body || {};
  if ('announcement_enabled' in body) setConfig('announcement_enabled', body.announcement_enabled ? '1' : '0');
  if ('announcement' in body) setConfig('announcement', cleanStr(body.announcement, 500));
  if ('min_client_version_notice' in body) setConfig('min_client_version_notice', cleanStr(body.min_client_version_notice, 200));
  audit(req, 'admin.update_config', 'system_config', { keys: Object.keys(body || {}).filter(k => CONFIG_KEYS.has(k)) });
  ok(res, { ok: true });
});
app.get('/api/admin/client-map', adminRequired, (req, res) => {
  markStaleClientsOffline();
  const mode = cleanStr(req.query.mode, 10).toLowerCase() === 'online' ? 'online' : 'all';
  const where = mode === 'online' ? "WHERE p.status='online'" : '';
  const rows = db.prepare(`
    SELECT p.id,p.user_id,u.nickname,p.client_id,p.app_name,p.app_version,p.platform,p.status,p.ip,p.reported_ip,p.country,p.region,p.city,p.lat,p.lon,p.last_seen_at
    FROM client_presence p LEFT JOIN users u ON u.id=p.user_id
    ${where}
    ORDER BY p.last_seen_at DESC
    LIMIT 1000
  `).all();
  const points = [];
  for (const r of rows) {
    if (r.lat == null || r.lon == null || r.lat === '' || r.lon === '') continue;
    const lat = Number(r.lat); const lon = Number(r.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    points.push({
      id: r.id,
      user_id: r.user_id,
      nickname: r.nickname || '',
      client_id: r.client_id,
      app_name: r.app_name,
      app_version: r.app_version,
      platform: r.platform,
      status: r.status,
      ip: r.reported_ip || r.ip || '',
      location: [r.country, r.region, r.city].filter(Boolean).join(' '),
      lat, lon,
      last_seen_at: r.last_seen_at,
    });
  }
  ok(res, { mode, total: rows.length, mapped: points.length, points });
});

app.get('/api/admin/overview', adminRequired, (_req, res) => {
  markStaleClientsOffline();
  const users = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  const pendingUsers = db.prepare('SELECT COUNT(*) c FROM users WHERE COALESCE(activated,0)=0').get().c;
  const chars = db.prepare('SELECT COUNT(*) c FROM characters WHERE enabled=1').get().c;
  const images = db.prepare('SELECT COUNT(*) c FROM images WHERE enabled=1').get().c;
  const selections = db.prepare('SELECT COUNT(*) c FROM selections').get().c;
  const activeUsers7d = db.prepare("SELECT COUNT(DISTINCT user_id) c FROM selections WHERE created_at >= datetime('now','-7 days')").get().c;
  // 三个字库计数：基础=全部原图，修复=已有最新修复结果，好字=用户选字（去重到图片）
  const repairedImages = db.prepare("SELECT COUNT(*) c FROM images WHERE enabled=1 AND repair_vector_name<>''").get().c;
  const goodImages = db.prepare('SELECT COUNT(DISTINCT s.image_id) c FROM selections s JOIN images i ON i.id=s.image_id WHERE i.enabled=1').get().c;
  const done = db.prepare("SELECT COUNT(*) c FROM progress WHERE status IN ('done','skipped_none')").get().c;
  const skippedNone = db.prepare("SELECT COUNT(*) c FROM progress WHERE status = 'skipped_none'").get().c;
  const pickedDone = db.prepare("SELECT COUNT(*) c FROM progress WHERE status = 'done'").get().c;
  const byType = db.prepare(`SELECT user_type, COUNT(*) c FROM users GROUP BY user_type ORDER BY c DESC`).all();
  const byAge = db.prepare(`SELECT age_group, COUNT(*) c FROM users GROUP BY age_group ORDER BY age_group`).all();
  const clientsTotal = db.prepare("SELECT COUNT(*) c FROM client_presence").get().c;
  const clientsOnline = db.prepare("SELECT COUNT(*) c FROM client_presence WHERE status='online'").get().c;
  // 在线率分母取近 7 天活跃设备，避免历史设备堆积导致在线率被稀释。
  const activeSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  const clientsActive = db.prepare("SELECT COUNT(*) c FROM client_presence WHERE status='online' OR last_seen_at >= ?").get(activeSince).c;
  ok(res, { users, pendingUsers, chars, images, selections, activeUsers7d, repairedImages, goodImages, doneProgress: done, pickedDone, skippedNone, byType, byAge, clientsTotal, clientsActive, clientsOnline });
});

app.get('/api/admin/users', adminRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 50, 1, 200);
  const q = cleanStr(req.query.q, 60);
  const userType = cleanStr(req.query.user_type, 30);
  const status = cleanStr(req.query.status, 10);
  const activation = cleanStr(req.query.activation, 20);
  const where = ['1=1']; const args = [];
  if (q) { where.push('(u.nickname LIKE ? OR u.name LIKE ? OR u.user_type LIKE ? OR u.age_group LIKE ?)'); const like = `%${q}%`; args.push(like, like, like, like); }
  if (userType) { where.push('u.user_type=?'); args.push(userType); }
  if (status === 'on') where.push('COALESCE(u.disabled,0)=0');
  if (status === 'off') where.push('COALESCE(u.disabled,0)=1');
  if (activation === 'pending') where.push('COALESCE(u.activated,0)=0');
  if (activation === 'activated') where.push('COALESCE(u.activated,0)=1');
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM users u WHERE ${whereSql}`).get(...args).c;
  const items = db.prepare(`
    SELECT u.id,u.name,u.nickname,u.age,u.age_group,u.user_type,u.study_years,u.level,u.created_at,u.last_login_at,u.disabled,
      COALESCE(u.activated,0) as activated, COALESCE(u.activated_at,'') as activated_at, COALESCE(u.activated_by,'') as activated_by,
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
  db.prepare("UPDATE users SET password_hash=?, current_session_id='', session_updated_at=datetime('now') WHERE id=?").run(hashPassword(newPassword), id);
  revokeUserImgSessions(id);
  audit(req, 'admin.reset_user_password', `user:${id}`, { nickname: row.nickname });
  ok(res, { ok: true });
});

app.post('/api/admin/users/:id/toggle-disabled', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,nickname,disabled FROM users WHERE id=?').get(id);
  if (!row) return bad(res, '用户不存在', 404);
  const disabled = row.disabled ? 0 : 1;
  db.prepare('UPDATE users SET disabled=? WHERE id=?').run(disabled, id);
  if (disabled) {
    // 停用时同时失效当前会话，确保立即下线。
    db.prepare("UPDATE users SET current_session_id='', session_updated_at=datetime('now') WHERE id=?").run(id);
    revokeUserImgSessions(id);
  }
  audit(req, disabled ? 'admin.disable_user' : 'admin.enable_user', `user:${id}`, { nickname: row.nickname });
  ok(res, { ok: true, disabled: !!disabled });
});

app.post('/api/admin/users/:id/activate', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare(`SELECT id,nickname,COALESCE(activated,0) as activated FROM users WHERE id=?`).get(id);
  if (!row) return bad(res, '用户不存在', 404);
  if (row.activated) return ok(res, { ok: true, activated: true, already: true });
  const note = cleanStr(req.body?.note, 200);
  const adminName = cleanStr(req.user?.username || req.user?.nickname || `admin:${req.user?.id || ''}`, 80);
  db.prepare(`UPDATE users SET activated=1, activated_at=datetime('now'), activated_by=?, activation_note=? WHERE id=?`).run(adminName, note, id);
  audit(req, 'admin.activate_user', `user:${id}`, { nickname: row.nickname, before: { activated: 0 }, after: { activated: 1 }, note });
  ok(res, { ok: true, activated: true });
});

app.delete('/api/admin/users/:id', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT id,nickname FROM users WHERE id=?').get(id);
  if (!row) return bad(res, '用户不存在', 404);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM selections WHERE user_id=?').run(id);
    db.prepare('DELETE FROM progress WHERE user_id=?').run(id);
    db.prepare('DELETE FROM client_presence WHERE user_id=?').run(id);
    db.prepare('DELETE FROM client_feedback WHERE user_id=?').run(id);
    db.prepare('DELETE FROM users WHERE id=?').run(id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  revokeUserImgSessions(id);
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
    SELECT s.id, s.user_id, s.created_at, s.duration_ms, u.nickname, u.name, u.age_group, u.user_type, s.char, i.id AS image_id, i.style, i.author, i.dynasty, i.source_title, i.file_name, i.repair_updated_at
    FROM selections s
    JOIN users u ON u.id=s.user_id
    JOIN images i ON i.id=s.image_id
    WHERE ${whereSql}
    ORDER BY s.id DESC LIMIT ? OFFSET ?`;
  // 缩略图必须用服务端签名 URL：/images/ 静态目录已下线（403），前端不能再按 file_name 拼路径
  const items = db.prepare(sql).all(...args, pageSize, (page - 1) * pageSize)
    .map(r => ({ ...r, url: imageUrl({ id: r.image_id, repair_updated_at: r.repair_updated_at }, req) }));
  ok(res, { items, total, page, pageSize });
});

app.get('/api/admin/stats', adminRequired, (req, res) => {
  const topImages = db.prepare(`
    SELECT i.id, i.char, i.style, i.author, i.dynasty, i.source_title, i.file_name, i.repair_updated_at, COUNT(*) votes
    FROM selections s JOIN images i ON i.id=s.image_id
    GROUP BY i.id ORDER BY votes DESC, i.char LIMIT 100`).all().map(r => ({ ...r, url: imageUrl(r, req) }));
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


app.get('/api/admin/quality', adminRequired, (req, res) => {
  const days = asInt(req.query.days, 30, 1, 180);
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 19).replace('T', ' ');
  const base = db.prepare(`
    SELECT u.id, u.nickname, u.name, u.user_type, u.age_group,
      COALESCE(s.picks,0) AS picks,
      COALESCE(s.chars,0) AS chars,
      COALESCE(s.fast_picks,0) AS fast_picks,
      COALESCE(s.avg_duration_ms,0) AS avg_duration_ms,
      COALESCE(p.skipped_chars,0) AS skipped_chars
    FROM users u
    LEFT JOIN (
      SELECT user_id,
        COUNT(*) AS picks,
        COUNT(DISTINCT char_id) AS chars,
        SUM(CASE WHEN COALESCE(duration_ms,0) > 0 AND duration_ms < 800 THEN 1 ELSE 0 END) AS fast_picks,
        AVG(COALESCE(duration_ms,0)) AS avg_duration_ms
      FROM selections
      WHERE created_at >= ?
      GROUP BY user_id
    ) s ON s.user_id = u.id
    LEFT JOIN (
      SELECT user_id, SUM(CASE WHEN status='skipped_none' THEN 1 ELSE 0 END) AS skipped_chars
      FROM progress
      GROUP BY user_id
    ) p ON p.user_id = u.id
  `).all(since);

  const scored = base.map(u => {
    const picks = Number(u.picks || 0);
    const fastRate = picks ? Number(u.fast_picks || 0) / picks : 0;
    const avgMs = Math.round(Number(u.avg_duration_ms || 0));
    const skipped = Number(u.skipped_chars || 0);
    const chars = Number(u.chars || 0);
    const flags = [];
    if (picks >= 20 && fastRate >= 0.5) flags.push('fast_many');
    if (picks >= 30 && avgMs > 0 && avgMs < 1200) flags.push('very_fast_avg');
    if (skipped >= 30 && picks === 0) flags.push('skip_only');
    if (picks >= 50 && chars <= 3) flags.push('concentrated_chars');
    const riskScore = (flags.includes('fast_many') ? 40 : 0)
      + (flags.includes('very_fast_avg') ? 25 : 0)
      + (flags.includes('skip_only') ? 25 : 0)
      + (flags.includes('concentrated_chars') ? 20 : 0);
    return { ...u, picks, chars, fast_picks: Number(u.fast_picks || 0), avg_duration_ms: avgMs, skipped_chars: skipped, fast_rate: Number((fastRate * 100).toFixed(1)), flags, risk_score: riskScore };
  }).filter(u => u.risk_score > 0 || u.picks > 0);

  scored.sort((a, b) => b.risk_score - a.risk_score || b.picks - a.picks || a.id - b.id);
  const suspicious = scored.filter(u => u.risk_score >= 40).slice(0, 50);

  const totals = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE COALESCE(activated,0)=0) AS pending_users,
      (SELECT COUNT(*) FROM selections WHERE created_at >= ?) AS picks_window,
      (SELECT COUNT(DISTINCT user_id) FROM selections WHERE created_at >= ?) AS active_users_window
  `).get(since, since);

  const coverage = db.prepare(`
    SELECT c.id, c.char,
      (SELECT COUNT(DISTINCT s.user_id) FROM selections s WHERE s.char_id=c.id) AS user_count,
      (SELECT COUNT(*) FROM selections s WHERE s.char_id=c.id) AS pick_count
    FROM characters c WHERE c.enabled=1
    ORDER BY user_count ASC, pick_count ASC, c.id ASC
    LIMIT 20
  `).all();

  ok(res, { windowDays: days, since, totals, suspicious, lowCoverageChars: coverage });
});
// --- analytics dashboard (read-only aggregate) ---
const DAY_MS = 24 * 60 * 60 * 1000;
function dayKeyOf(ms) { return new Date(ms).toISOString().slice(0, 10); }
function addDaysKey(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return dayKeyOf(Date.UTC(y, m - 1, d) + n * DAY_MS);
}
function dayRange(endKey, days) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) out.push(addDaysKey(endKey, -i));
  return out;
}
const pct = (a, b) => (b ? Math.round((a * 1000) / b) / 10 : 0);
const r1 = (v) => Math.round(v * 10) / 10;

app.get('/api/admin/analytics', adminRequired, (_req, res) => {
  const todayKey = dayKeyOf(Date.now());
  const count = (sql, ...args) => db.prepare(sql).get(...args).c;

  const kpi = {
    users: count('SELECT COUNT(*) c FROM users'),
    activeUsers: count('SELECT COUNT(DISTINCT user_id) c FROM selections'),
    chars: count('SELECT COUNT(*) c FROM characters WHERE enabled=1'),
    coveredChars: count('SELECT COUNT(DISTINCT char_id) c FROM selections'),
    images: count('SELECT COUNT(*) c FROM images WHERE enabled=1'),
    pickedImages: count('SELECT COUNT(DISTINCT image_id) c FROM selections'),
    selections: count('SELECT COUNT(*) c FROM selections'),
    doneChars: count("SELECT COUNT(*) c FROM progress WHERE status='done'"),
    skipped: count("SELECT COUNT(*) c FROM progress WHERE status='skipped_none'"),
  };
  kpi.coverageRate = pct(kpi.coveredChars, kpi.chars);
  kpi.avgPicksPerUser = kpi.activeUsers ? r1(kpi.selections / kpi.activeUsers) : 0;
  kpi.avgImagesPerChar = kpi.chars ? r1(kpi.images / kpi.chars) : 0;

  // daily selections trend (last 30 days, zero-filled)
  const trendRows = db.prepare(`
    SELECT substr(created_at,1,10) d, COUNT(*) c, COUNT(DISTINCT user_id) u
    FROM selections
    WHERE substr(created_at,1,10) >= ?
    GROUP BY d`).all(addDaysKey(todayKey, -29));
  const trendMap = new Map(trendRows.map(r => [r.d, r]));
  const trend = dayRange(todayKey, 30).map(d => ({
    date: d,
    selections: trendMap.get(d)?.c || 0,
    users: trendMap.get(d)?.u || 0,
  }));

  // DAU (last 14 days)
  const dauRows = db.prepare(`
    SELECT substr(created_at,1,10) d, COUNT(DISTINCT user_id) u
    FROM selections
    WHERE substr(created_at,1,10) >= ?
    GROUP BY d`).all(addDaysKey(todayKey, -13));
  const dauMap = new Map(dauRows.map(r => [r.d, r.u]));
  const dau = dayRange(todayKey, 14).map(d => ({ date: d, users: dauMap.get(d) || 0 }));

  // retention by first-active day
  const firstRows = db.prepare(`
    SELECT user_id, MIN(substr(created_at,1,10)) d FROM selections GROUP BY user_id`).all();
  const activeRows = db.prepare(`
    SELECT DISTINCT user_id, substr(created_at,1,10) d FROM selections`).all();
  const activeMap = new Map();
  for (const r of activeRows) {
    if (!activeMap.has(r.user_id)) activeMap.set(r.user_id, new Set());
    activeMap.get(r.user_id).add(r.d);
  }
  const firstMap = new Map(firstRows.map(r => [r.user_id, r.d]));
  const cohortMap = new Map();
  let d1Eligible = 0, d1Retained = 0, d7Eligible = 0, d7Retained = 0;
  for (const [uid, first] of firstMap) {
    if (!cohortMap.has(first)) cohortMap.set(first, { size: 0, d1: 0, d7: 0 });
    const c = cohortMap.get(first);
    c.size++;
    const days = activeMap.get(uid);
    const firstMs = Date.parse(first + 'T00:00:00Z');
    const ageDays = Math.floor((Date.parse(todayKey + 'T00:00:00Z') - firstMs) / DAY_MS);
    if (ageDays >= 1) {
      d1Eligible++;
      if (days.has(addDaysKey(first, 1))) { c.d1++; d1Retained++; }
    }
    if (ageDays >= 7) {
      d7Eligible++;
      if (days.has(addDaysKey(first, 7))) { c.d7++; d7Retained++; }
    }
  }
  const retention = {
    cohorts: [...cohortMap.entries()]
      .filter(([d]) => d >= addDaysKey(todayKey, -13))
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, c]) => ({ date, size: c.size, d1: pct(c.d1, c.size), d7: pct(c.d7, c.size) })),
    d1Rate: pct(d1Retained, d1Eligible),
    d7Rate: pct(d7Retained, d7Eligible),
    d1Users: d1Retained,
    d7Users: d7Retained,
    cohortUsers: firstMap.size,
  };

  // user profile
  const profile = {
    byUserType: db.prepare('SELECT user_type name, COUNT(*) count FROM users GROUP BY user_type ORDER BY count DESC').all(),
    byAgeGroup: db.prepare(`SELECT age_group name, COUNT(*) count FROM users GROUP BY age_group
      ORDER BY CASE age_group WHEN '≤12 少儿' THEN 1 WHEN '13-17 青少年' THEN 2 WHEN '18-25 青年' THEN 3
        WHEN '26-40 青壮年' THEN 4 WHEN '41-59 中年' THEN 5 ELSE 6 END`).all(),
    byStudyYears: db.prepare(`SELECT COALESCE(NULLIF(study_years,''),'未填写') name, COUNT(*) count
      FROM users GROUP BY COALESCE(NULLIF(study_years,''),'未填写') ORDER BY count DESC LIMIT 10`).all(),
    byLevel: db.prepare(`SELECT COALESCE(NULLIF(level,''),'未填写') name, COUNT(*) count
      FROM users GROUP BY COALESCE(NULLIF(level,''),'未填写') ORDER BY count DESC LIMIT 10`).all(),
    disabled: count('SELECT COUNT(*) c FROM users WHERE COALESCE(disabled,0)=1'),
    avgAge: r1(db.prepare('SELECT AVG(age) v FROM users').get().v || 0),
  };

  const byStyle = db.prepare(`
    SELECT i.style style,
      (SELECT COUNT(*) FROM images x WHERE x.enabled=1 AND x.style=i.style) images,
      COUNT(s.id) votes
    FROM images i LEFT JOIN selections s ON s.image_id=i.id
    WHERE i.enabled=1
    GROUP BY i.style
    ORDER BY votes DESC, images DESC`).all();
  const byDynasty = db.prepare(`
    SELECT i.dynasty dynasty, COUNT(*) votes
    FROM selections s JOIN images i ON i.id=s.image_id
    GROUP BY i.dynasty ORDER BY votes DESC LIMIT 20`).all();
  const byTypeStyle = db.prepare(`
    SELECT u.user_type, i.style, COUNT(*) votes
    FROM selections s JOIN users u ON u.id=s.user_id JOIN images i ON i.id=s.image_id
    GROUP BY u.user_type, i.style ORDER BY u.user_type, votes DESC`).all();
  const byAgeStyle = db.prepare(`
    SELECT u.age_group, i.style, COUNT(*) votes
    FROM selections s JOIN users u ON u.id=s.user_id JOIN images i ON i.id=s.image_id
    GROUP BY u.age_group, i.style ORDER BY u.age_group, votes DESC`).all();

  // consistency / controversy per char
  const charAgg = db.prepare(`
    SELECT char_id charId, char, COUNT(*) votes, COUNT(DISTINCT user_id) users
    FROM selections GROUP BY char_id, char`).all();
  const imgAgg = db.prepare(`
    SELECT s.char_id charId, s.image_id imageId, COUNT(*) votes,
      MAX(i.file_name) file_name, MAX(i.style) style, MAX(i.author) author, MAX(i.dynasty) dynasty
    FROM selections s JOIN images i ON i.id=s.image_id
    GROUP BY s.char_id, s.image_id`).all();
  const imgByChar = new Map();
  for (const r of imgAgg) {
    if (!imgByChar.has(r.charId)) imgByChar.set(r.charId, []);
    imgByChar.get(r.charId).push(r);
  }
  // 一致性需要多位用户的判断，单人选择不具共识含义
  const charStats = charAgg.filter(c => c.votes >= 2 && c.users >= 2).map(c => {
    const imgs = (imgByChar.get(c.charId) || []).slice().sort((a, b) => b.votes - a.votes);
    const top = imgs[0] || null;
    const topShare = top ? top.votes / c.votes : 0;
    let entropy = 0;
    if (imgs.length > 1) {
      for (const im of imgs) { const p = im.votes / c.votes; entropy -= p * Math.log(p); }
      entropy /= Math.log(imgs.length);
    }
    return {
      char: c.char, users: c.users, votes: c.votes, imageCount: imgs.length,
      topShare: r1(topShare * 100), dispersion: r1((1 - topShare) * 100), entropy: r1(entropy * 100),
      topImage: top ? { file_name: top.file_name, style: top.style, author: top.author, dynasty: top.dynasty, votes: top.votes } : null,
    };
  });
  const consistency = {
    minUsers: 2,
    avgTopShare: charStats.length ? r1(charStats.reduce((s, x) => s + x.topShare, 0) / charStats.length) : 0,
    chars: charStats.length,
    controversial: charStats.slice().sort((a, b) => a.topShare - b.topShare || b.votes - a.votes).slice(0, 8),
    consistent: charStats.slice().sort((a, b) => b.topShare - a.topShare || b.votes - a.votes).slice(0, 8),
  };

  // duration quality
  const durs = db.prepare('SELECT duration_ms v FROM selections WHERE duration_ms > 0 ORDER BY duration_ms').all().map(r => r.v);
  const durBuckets = [
    { label: '<1s', min: 0, max: 1000 },
    { label: '1-3s', min: 1000, max: 3000 },
    { label: '3-10s', min: 3000, max: 10000 },
    { label: '10-30s', min: 10000, max: 30000 },
    { label: '30-60s', min: 30000, max: 60000 },
    { label: '>60s', min: 60000, max: Infinity },
  ];
  const duration = {
    avgMs: durs.length ? Math.round(durs.reduce((s, v) => s + v, 0) / durs.length) : 0,
    medianMs: durs.length ? durs[Math.floor(durs.length / 2)] : 0,
    buckets: durBuckets.map(b => ({ label: b.label, count: durs.filter(v => v >= b.min && v < b.max).length })),
    fastCount: count('SELECT COUNT(*) c FROM selections WHERE duration_ms > 0 AND duration_ms < 800'),
    missing: count('SELECT COUNT(*) c FROM selections WHERE duration_ms = 0'),
    total: count('SELECT COUNT(*) c FROM selections'),
  };

  const skipReasons = db.prepare(`
    SELECT COALESCE(NULLIF(skip_reason,''), '未填写原因') reason, COUNT(*) c
    FROM progress WHERE status='skipped_none' GROUP BY reason ORDER BY c DESC LIMIT 20`).all();

  const coverage = {
    total: kpi.chars,
    covered: kpi.coveredChars,
    rate: pct(kpi.coveredChars, kpi.chars),
    topChars: db.prepare(`
      SELECT char, COUNT(*) votes, COUNT(DISTINCT user_id) users
      FROM selections GROUP BY char_id, char ORDER BY users DESC, votes DESC LIMIT 10`).all(),
  };

  // image hot/cold long tail
  const imgVotes = db.prepare('SELECT image_id, COUNT(*) c FROM selections GROUP BY image_id').all().map(r => r.c).sort((a, b) => b - a);
  const votedImages = imgVotes.length;
  const totalImgVotes = imgVotes.reduce((s, v) => s + v, 0);
  const topNShare = (n) => {
    if (!votedImages || !totalImgVotes) return 0;
    const take = Math.max(1, Math.ceil(votedImages * n));
    return pct(imgVotes.slice(0, take).reduce((s, v) => s + v, 0), totalImgVotes);
  };
  const tailHist = [
    { label: '1 票', test: v => v === 1 },
    { label: '2 票', test: v => v === 2 },
    { label: '3-5 票', test: v => v >= 3 && v <= 5 },
    { label: '6-10 票', test: v => v >= 6 && v <= 10 },
    { label: '>10 票', test: v => v > 10 },
  ];
  const longTail = {
    votedImages,
    zeroVoteImages: Math.max(0, kpi.images - votedImages),
    top1Share: topNShare(0.01),
    top10Share: topNShare(0.1),
    histogram: tailHist.map(b => ({ label: b.label, count: imgVotes.filter(b.test).length })),
  };

  // data quality gaps
  const perCharImages = db.prepare(`
    SELECT c.id, COUNT(i.id) c FROM characters c
    LEFT JOIN images i ON i.char_id=c.id AND i.enabled=1
    WHERE c.enabled=1 GROUP BY c.id`).all().map(r => r.c);
  const quality = {
    charsWithoutImages: perCharImages.filter(v => v === 0).length,
    charsWithLt2Images: perCharImages.filter(v => v > 0 && v < 2).length,
    minImagesPerChar: perCharImages.length ? Math.min(...perCharImages) : 0,
    maxImagesPerChar: perCharImages.length ? Math.max(...perCharImages) : 0,
    avgImagesPerChar: perCharImages.length ? r1(perCharImages.reduce((s, v) => s + v, 0) / perCharImages.length) : 0,
    missingStyle: count("SELECT COUNT(*) c FROM images WHERE enabled=1 AND (style IS NULL OR style='')"),
    missingDynasty: count("SELECT COUNT(*) c FROM images WHERE enabled=1 AND (dynasty IS NULL OR dynasty='')"),
    missingAuthor: count("SELECT COUNT(*) c FROM images WHERE enabled=1 AND (author IS NULL OR author='')"),
    missingSource: count("SELECT COUNT(*) c FROM images WHERE enabled=1 AND (source_title IS NULL OR source_title='')"),
    missingDuration: count('SELECT COUNT(*) c FROM selections WHERE duration_ms = 0'),
    skippedNoReason: count("SELECT COUNT(*) c FROM progress WHERE status='skipped_none' AND (skip_reason IS NULL OR skip_reason='')"),
    doneWithoutSelection: count(`SELECT COUNT(*) c FROM progress p WHERE p.status='done' AND p.selected_count > 0
      AND NOT EXISTS (SELECT 1 FROM selections s WHERE s.user_id=p.user_id AND s.char_id=p.char_id)`),
  };

  ok(res, {
    generatedAt: new Date().toISOString(),
    kpi, trend, dau, retention, profile,
    styleDist: byStyle, dynastyDist: byDynasty, typeStyle: byTypeStyle, ageStyle: byAgeStyle,
    consistency, duration, skipReasons, coverage, longTail, quality,
  });
});

const EXPORT_DIR = process.env.EXPORT_DIR || path.resolve(process.cwd(), 'data/exports');
fs.mkdirSync(EXPORT_DIR, { recursive: true });

function buildSelectionsExport(input = {}, { defaultPageSize = 0 } = {}) {
  const mode = cleanStr(input.mode, 20) || 'masked'; // masked | full
  const { char, style, user_type, age_group } = input;
  const q = cleanStr(input.q, 60);
  const userId = input.user_id ? asInt(input.user_id, 0, 1) : 0;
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
  const filters = { char: cleanStr(char,10)||'', style: cleanStr(style,20)||'', user_type: cleanStr(user_type,30)||'', age_group: cleanStr(age_group,30)||'', q, user_id: userId || 0 };
  return { mode, filters, whereSql, args };
}

function renderSelectionsCsv({ mode, whereSql, args }) {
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
  const safeCell = (v) => {
    const s = String(v ?? '');
    return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  };
  const esc = v => '"' + safeCell(v).replace(/"/g, '""') + '"';
  const line = (r) => isFull
    ? [r.id,r.created_at,r.duration_ms,r.user_id,r.name,r.nickname,r.age,r.age_group,r.user_type,r.char,r.style,r.author,r.dynasty,r.source_title,r.file_name]
    : [r.id,r.created_at,r.duration_ms,r.user_id,mask(r.nickname),r.age_group,r.user_type,r.char,r.style,r.author,r.dynasty,r.source_title,r.file_name];
  const csv = [header.join(','), ...rows.map(r => line(r).map(esc).join(','))].join('\n');
  return { csv, rowCount: rows.length, isFull };
}

app.get('/api/admin/export.csv', adminRequired, (req, res) => {
  const spec = buildSelectionsExport(req.query);
  const { csv, rowCount } = renderSelectionsCsv(spec);
  audit(req, 'admin.export_csv', 'selections', { mode: spec.mode, filters: spec.filters, rows: rowCount });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="selections-${spec.mode}.csv"`);
  res.send('\uFEFF' + csv);
});

function runExportJob(id) {
  const job = db.prepare('SELECT * FROM export_jobs WHERE id=?').get(id);
  if (!job || job.status !== 'pending') return;
  db.prepare("UPDATE export_jobs SET status='running', started_at=datetime('now') WHERE id=?").run(id);
  setImmediate(() => {
    try {
      const params = JSON.parse(job.params_json || '{}');
      const spec = buildSelectionsExport(params);
      const { csv, rowCount } = renderSelectionsCsv(spec);
      const fileName = `selections-${spec.mode}-${id}-${Date.now()}.csv`;
      const filePath = path.join(EXPORT_DIR, fileName);
      fs.writeFileSync(filePath, '\uFEFF' + csv, 'utf8');
      db.prepare("UPDATE export_jobs SET status='done', file_name=?, file_path=?, row_count=?, finished_at=datetime('now'), error='' WHERE id=?")
        .run(fileName, filePath, rowCount, id);
    } catch (e) {
      db.prepare("UPDATE export_jobs SET status='failed', error=?, finished_at=datetime('now') WHERE id=?")
        .run(String(e?.message || e).slice(0, 500), id);
    }
  });
}

app.post('/api/admin/export-jobs', adminRequired, (req, res) => {
  const kind = cleanStr(req.body?.kind, 40) || 'selections_csv';
  if (kind !== 'selections_csv') return bad(res, '不支持的导出类型');
  const spec = buildSelectionsExport(req.body || {});
  const createdBy = cleanStr(req.user?.username || req.user?.nickname || `admin:${req.user?.id||''}`, 80);
  const info = db.prepare(`INSERT INTO export_jobs(kind,params_json,status,created_by,created_at) VALUES (?,?, 'pending', ?, datetime('now'))`)
    .run(kind, JSON.stringify({ ...spec.filters, mode: spec.mode }), createdBy);
  const job = db.prepare('SELECT id,kind,status,row_count,file_name,error,created_by,created_at,started_at,finished_at FROM export_jobs WHERE id=?').get(info.lastInsertRowid);
  audit(req, 'admin.export_job_create', `export_job:${job.id}`, { kind, mode: spec.mode, filters: spec.filters });
  runExportJob(job.id);
  ok(res, { ok: true, job });
});

app.get('/api/admin/export-jobs', adminRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 20, 1, 100);
  const total = db.prepare('SELECT COUNT(*) c FROM export_jobs').get().c;
  const items = db.prepare(`SELECT id,kind,status,row_count,file_name,error,created_by,created_at,started_at,finished_at FROM export_jobs ORDER BY id DESC LIMIT ? OFFSET ?`).all(pageSize, (page-1)*pageSize);
  ok(res, { items, total, page, pageSize });
});

app.get('/api/admin/export-jobs/:id/download', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const job = db.prepare('SELECT * FROM export_jobs WHERE id=?').get(id);
  if (!job) return bad(res, '导出任务不存在', 404);
  if (job.status !== 'done' || !job.file_path) return bad(res, '导出任务尚未完成', 409);
  const abs = path.resolve(job.file_path);
  const base = path.resolve(EXPORT_DIR) + path.sep;
  if (!abs.startsWith(base)) return bad(res, '文件路径非法', 400);
  if (!fs.existsSync(abs)) return bad(res, '导出文件不存在', 404);
  audit(req, 'admin.export_job_download', `export_job:${id}`, { file_name: job.file_name, row_count: job.row_count });
  res.download(abs, job.file_name || `export-${id}.csv`);
});


function normalizePlatform(v) {
  const p = cleanStr(v, 30).toLowerCase();
  if (!p) return 'all';
  if (['all','win32','windows','darwin','macos','linux','android','ios','web'].includes(p)) return p;
  return p.replace(/[^a-z0-9._-]/g,'').slice(0,30) || 'all';
}
function cmpVersion(a,b){ return cmpVersionSemver(a,b); }
function rolloutBucket(seed) {
  const s = String(seed || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 100;
}
function pickLatestRelease(appName, platform, currentVersion='', rolloutKey=''){
  const plats=[normalizePlatform(platform),'all'].filter((v,i,a)=>a.indexOf(v)===i);
  const rows = db.prepare(`SELECT * FROM client_releases WHERE enabled=1 AND app_name=? AND platform IN (${plats.map(()=>'?').join(',')}) ORDER BY id DESC`).all(cleanStr(appName,80), ...plats);
  if (!rows.length) return null;
  const stableOnly = !isPrerelease(currentVersion);
  const candidates = rows.filter((r) => !stableOnly || !isPrerelease(r.version));
  let pool = candidates.length ? candidates : rows;
  const bucket = rolloutBucket(rolloutKey || 'anon');
  const gated = pool.filter((r) => {
    const pct = Math.max(0, Math.min(100, Number(r.rollout_percent ?? 100)));
    if (pct >= 100) return true;
    if (pct <= 0) return false;
    // force-update/min-supported releases are never rollout-hidden; they are safety signals.
    if (Number(r.force_update) === 1 || cleanStr(r.min_supported, 40)) return true;
    return bucket < pct;
  });
  if (gated.length) pool = gated;
  else {
    // no rollout-eligible release; keep only safety releases (force/min_supported) if any, else no update.
    const safety = pool.filter((r) => Number(r.force_update) === 1 || cleanStr(r.min_supported, 40));
    if (!safety.length) return null;
    pool = safety;
  }
  pool.sort((x,y)=> cmpVersion(x.version,y.version) || String(x.created_at||'').localeCompare(String(y.created_at||'')) || (x.id-y.id));
  return pool[pool.length - 1] || null;
}

// --- client version update (desktop/client) ---
app.get('/api/client/version/latest', authRequired, (req, res) => {
  const appName = cleanStr(req.query.app_name || req.query.appName || 'XuanziDesktop', 80);
  const platform = normalizePlatform(req.query.platform || req.query.os || 'all');
  const current = cleanStr(req.query.current || req.query.version || req.query.app_version || '', 40);
  const clientId = cleanClientId(req.query.client_id || req.query.clientId || '') || `user:${req.user.id}`;
  const latest = pickLatestRelease(appName, platform, current, clientId);
  if (!latest) return ok(res, { ok:true, updateAvailable:false, current, latest:null, forceUpdate:false });
  const updateAvailable = current ? cmpVersion(latest.version, current) > 0 : true;
  const minSupported = cleanStr(latest.min_supported, 40);
  const belowMin = !!(minSupported && current && cmpVersion(current, minSupported) < 0);
  const forceUpdate = !!latest.force_update || belowMin;
  ok(res, {
    ok:true,
    updateAvailable,
    forceUpdate,
    current,
    latest: {
      id: latest.id,
      app_name: latest.app_name,
      platform: latest.platform,
      version: latest.version,
      download_url: latest.download_url,
      sha256: latest.sha256,
      notes: latest.notes,
      force_update: !!latest.force_update,
      min_supported: minSupported,
      rollout_percent: Math.max(0, Math.min(100, Number(latest.rollout_percent ?? 100))),
      channel: cleanStr(latest.channel, 20) || 'stable',
      created_at: latest.created_at,
    }
  });
});

// --- client feedback (desktop/client) ---
app.post('/api/client/feedback', authRequired, rateLimit({ windowMs: 60_000, max: 20, key: 'client-feedback' }), (req, res) => {
  const body = req.body || {};
  const content = cleanStr(body.content || body.message || body.detailText || '', 4000);
  if (!content) return bad(res, '请填写反馈内容');
  const title = cleanStr(body.title || '', 120);
  const type = cleanStr(body.type || 'feedback', 30) || 'feedback';
  const contact = cleanStr(body.contact || '', 120);
  const clientId = cleanClientId(body.client_id || body.clientId || '');
  const appName = cleanStr(body.app_name || body.appName || '', 80);
  const appVersion = cleanStr(body.app_version || body.appVersion || body.version || '', 40);
  const platform = cleanStr(body.platform || '', 40);
  const info = db.prepare(`
    INSERT INTO client_feedback(user_id,client_id,app_name,app_version,platform,type,title,content,contact,status,admin_note,admin_reply,replied_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,'open','','','',datetime('now'),datetime('now'))
  `).run(req.user.id, clientId, appName, appVersion, platform, type, title, content, contact);
  const row = db.prepare('SELECT id,client_id,app_name,app_version,platform,type,title,content,contact,status,admin_reply,replied_at,created_at,updated_at FROM client_feedback WHERE id=?').get(info.lastInsertRowid);
  audit(req, 'client.feedback', `feedback:${info.lastInsertRowid}`, { app_name: appName, app_version: appVersion, type });
  ok(res, { ok:true, item: row });
});

app.get('/api/client/feedback', authRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 20, 1, 100);
  const total = db.prepare('SELECT COUNT(*) c FROM client_feedback WHERE user_id=?').get(req.user.id).c;
  const items = db.prepare(`SELECT id,client_id,app_name,app_version,platform,type,title,content,contact,status,admin_reply,replied_at,created_at,updated_at FROM client_feedback WHERE user_id=? ORDER BY id DESC LIMIT ? OFFSET ?`).all(req.user.id, pageSize, (page-1)*pageSize);
  ok(res, { items, total, page, pageSize });
});
app.get('/api/admin/login-logs', adminRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 50, 1, 200);
  const q = cleanStr(req.query.q, 100);
  const role = cleanStr(req.query.role, 20);
  const where = ['1=1']; const args = [];
  if (q) {
    where.push('(username LIKE ? OR client_id LIKE ? OR app_name LIKE ? OR app_version LIKE ? OR ip LIKE ? OR reported_ip LIKE ? OR country LIKE ? OR region LIKE ? OR city LIKE ?)');
    const like = `%${q}%`; args.push(like, like, like, like, like, like, like, like, like);
  }
  if (role) { where.push('actor_role=?'); args.push(role); }
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM login_logs WHERE ${whereSql}`).get(...args).c;
  const whereSqlL = whereSql
    .replace(/\b(actor_role|user_id|username|client_id|app_name|app_version|platform|ip|reported_ip|country|region|city|lat|lon|user_agent|event|created_at)\b/g, 'l.$1');
  const items = db.prepare(`
    SELECT l.id,l.actor_role,l.user_id,l.username,l.client_id,l.app_name,l.app_version,l.platform,l.ip,l.reported_ip,l.country,l.region,l.city,l.lat,l.lon,l.user_agent,l.event,l.duration_ms,l.created_at,
      CASE WHEN l.actor_role='user' AND l.user_id IS NOT NULL THEN (SELECT COUNT(*) FROM login_logs x WHERE x.user_id=l.user_id AND x.actor_role='user' AND x.event='login') ELSE NULL END AS login_count
    FROM login_logs l WHERE ${whereSqlL}
    ORDER BY l.id DESC LIMIT ? OFFSET ?
  `).all(...args, pageSize, (page - 1) * pageSize);
  ok(res, { items, total, page, pageSize });
});


// --- client releases / version management ---
app.get('/api/admin/client-releases', adminRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 50, 1, 200);
  const q = cleanStr(req.query.q, 100);
  const appName = cleanStr(req.query.app_name || req.query.appName, 80);
  const platform = cleanStr(req.query.platform, 30);
  const where = ['1=1']; const args = [];
  if (q) { where.push('(app_name LIKE ? OR version LIKE ? OR notes LIKE ? OR download_url LIKE ?)'); const like=`%${q}%`; args.push(like,like,like,like); }
  if (appName) { where.push('app_name=?'); args.push(appName); }
  if (platform) { where.push('platform=?'); args.push(platform); }
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM client_releases WHERE ${whereSql}`).get(...args).c;
  const items = db.prepare(`SELECT * FROM client_releases WHERE ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page-1)*pageSize);
  ok(res, { items, total, page, pageSize });
});

app.post('/api/admin/client-releases', adminRequired, (req, res) => {
  const body = req.body || {};
  const appName = cleanStr(body.app_name || body.appName || 'XuanziDesktop', 80);
  const platform = normalizePlatform(body.platform || 'all');
  const version = cleanStr(body.version, 40);
  const downloadUrl = cleanStr(body.download_url || body.downloadUrl || body.url || '', 1000);
  const sha256 = cleanStr(body.sha256 || '', 128).toLowerCase();
  const notes = cleanStr(body.notes || body.note || '', 4000);
  const forceUpdate = body.force_update || body.forceUpdate ? 1 : 0;
  const enabled = body.enabled === false || body.enabled === 0 ? 0 : 1;
  if (!version) return bad(res, '请填写版本号');
  if (!normalizeVersion(version)) return bad(res, '版本号格式无效，请使用 SemVer（如 1.2.3 或 1.2.3-beta.1）');
  if (!downloadUrl) return bad(res, '请填写下载地址');
  let parsedUrl;
  try { parsedUrl = new URL(downloadUrl); } catch { return bad(res, '下载地址格式无效，请使用 https:// 开头的完整链接'); }
  if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) return bad(res, '下载地址仅支持不含账号密码的 https:// 链接');
  if (sha256 && !/^[a-f0-9]{64}$/.test(sha256)) return bad(res, 'SHA256 需为 64 位十六进制字符串');
  const safeDownloadUrl = parsedUrl.toString().slice(0, 1000);
  const minSupported = cleanStr(body.min_supported || body.minSupported || '', 40);
  const rolloutPercent = asInt(body.rollout_percent ?? body.rolloutPercent ?? 100, 100, 0, 100);
  const channel = cleanStr(body.channel || 'stable', 20) || 'stable';
  if (minSupported && !normalizeVersion(minSupported)) return bad(res, '最低支持版本格式无效');
  const adminName = cleanStr(req.user?.username || req.user?.nickname || `admin:${req.user?.id||''}`, 80);
  const info = db.prepare(`
    INSERT INTO client_releases(app_name,platform,version,download_url,sha256,notes,force_update,min_supported,rollout_percent,channel,enabled,created_by,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))
  `).run(appName, platform, version, safeDownloadUrl, sha256, notes, forceUpdate, minSupported, rolloutPercent, channel, enabled, adminName);
  const row = db.prepare('SELECT * FROM client_releases WHERE id=?').get(info.lastInsertRowid);
  audit(req, 'admin.client_release_create', `client_release:${row.id}`, { app_name: appName, platform, version, enabled, force_update: !!forceUpdate });
  ok(res, { ok:true, item: row });
});

app.post('/api/admin/client-releases/:id/toggle', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT * FROM client_releases WHERE id=?').get(id);
  if (!row) return bad(res, '版本记录不存在', 404);
  const enabled = row.enabled ? 0 : 1;
  db.prepare("UPDATE client_releases SET enabled=?, updated_at=datetime('now') WHERE id=?").run(enabled, id);
  audit(req, enabled ? 'admin.client_release_enable' : 'admin.client_release_disable', `client_release:${id}`, { app_name: row.app_name, version: row.version });
  ok(res, { ok:true, enabled: !!enabled });
});

// --- client feedback admin ---
app.get('/api/admin/client-feedback', adminRequired, (req, res) => {
  const page = asInt(req.query.page, 1, 1, 100000);
  const pageSize = asInt(req.query.pageSize, 50, 1, 200);
  const q = cleanStr(req.query.q, 100);
  const status = cleanStr(req.query.status, 20);
  const type = cleanStr(req.query.type, 30);
  const where = ['1=1']; const args = [];
  if (q) { where.push('(u.nickname LIKE ? OR u.name LIKE ? OR f.client_id LIKE ? OR f.app_name LIKE ? OR f.app_version LIKE ? OR f.title LIKE ? OR f.content LIKE ? OR f.contact LIKE ?)'); const like=`%${q}%`; args.push(like,like,like,like,like,like,like,like); }
  if (status) { where.push('f.status=?'); args.push(status); }
  if (type) { where.push('f.type=?'); args.push(type); }
  const whereSql = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) c FROM client_feedback f LEFT JOIN users u ON u.id=f.user_id WHERE ${whereSql}`).get(...args).c;
  const items = db.prepare(`
    SELECT f.*, u.nickname, u.name as user_name
    FROM client_feedback f LEFT JOIN users u ON u.id=f.user_id
    WHERE ${whereSql}
    ORDER BY f.id DESC LIMIT ? OFFSET ?
  `).all(...args, pageSize, (page-1)*pageSize);
  ok(res, { items, total, page, pageSize });
});

app.post('/api/admin/client-feedback/:id/status', adminRequired, (req, res) => {
  const id = asInt(req.params.id, 0, 1);
  const row = db.prepare('SELECT * FROM client_feedback WHERE id=?').get(id);
  if (!row) return bad(res, '反馈不存在', 404);
  const status = cleanStr(req.body?.status || 'open', 20);
  if (!['open','in_progress','need_info','resolved','closed'].includes(status)) return bad(res, '无效状态');
  const adminNote = cleanStr(req.body?.admin_note ?? req.body?.adminNote ?? row.admin_note, 1000);
  const adminReply = cleanStr(req.body?.admin_reply ?? req.body?.adminReply ?? row.admin_reply, 2000);
  const repliedAt = adminReply && adminReply !== (row.admin_reply || '') ? new Date().toISOString().slice(0,19).replace('T',' ') : (row.replied_at || '');
  db.prepare("UPDATE client_feedback SET status=?, admin_note=?, admin_reply=?, replied_at=?, updated_at=datetime('now') WHERE id=?").run(status, adminNote, adminReply, repliedAt, id);
  const fresh = db.prepare('SELECT * FROM client_feedback WHERE id=?').get(id);
  audit(req, 'admin.client_feedback_status', `feedback:${id}`, { before: row.status, after: status, replied: !!adminReply });
  ok(res, { ok:true, item: fresh });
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

// 本地地图瓦片（管理员总览地图使用；只读）
const MAP_TILES_DIR = process.env.MAP_TILES_DIR || '/data/pick-platform/map-tiles';
if (fs.existsSync(MAP_TILES_DIR)) {
  app.use('/map-tiles', express.static(MAP_TILES_DIR, {
    maxAge: '30d',
    immutable: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.png')) res.setHeader('Content-Type', 'image/png');
    }
  }));
  console.log('[map] serving tiles from', MAP_TILES_DIR);
}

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
    // /images/* 已下线，/map-tiles/* 与 /assets/* 是资源路径：保留 next() 让缺失资源返回 404
    //（而不是回落成 index.html 的 200，避免损坏瓦片被缓存成 HTML）
    if (['/api', '/images', '/map-tiles', '/assets'].some(p => req.path.startsWith(p))) return next();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.sendFile(path.join(WEB_DIST, 'index.html'));
  });
  console.log('[web] serving dist from', WEB_DIST);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
export function createServer() { return app; }
if (isDirectRun) {
  app.listen(PORT, () => {
    console.log(`pick-platform server listening on http://localhost:${PORT}`);
    console.log(`images: ${IMG_DIR}`);
  });
}
