import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { db } from './db.js';

export const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
export const INSECURE_JWT_SECRET = !process.env.JWT_SECRET || process.env.JWT_SECRET === 'dev-local-secret-change-in-prod' || process.env.JWT_SECRET === 'change-me' || process.env.JWT_SECRET === 'dev-secret-change-me';

export function signToken(payload, expiresIn = '30d') {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

export function hashPassword(pw) { return bcrypt.hashSync(pw, 10); }
export function verifyPassword(pw, hash) { return bcrypt.compareSync(pw, hash); }

function getUserAuthRow(id) {
  return db.prepare(`SELECT id,name,nickname,disabled,
    COALESCE(activated,0) as activated, COALESCE(activated_at,'') as activated_at,
    COALESCE(current_session_id,'') as current_session_id
    FROM users WHERE id=?`).get(id);
}

export function newSessionId() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

export function authRequired(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: '未登录', code: 'UNAUTHORIZED' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).json({ error: '登录已失效，请重新登录', code: 'INVALID_TOKEN' });
  }
  // 单点登录（所有用户端）：普通用户 JWT 必须携带 sid 且与 DB 当前会话一致。
  if (req.user?.role === 'user') {
    const row = getUserAuthRow(req.user.id);
    if (!row) return res.status(401).json({ error: '用户不存在或登录已失效', code: 'INVALID_TOKEN' });
    if (row.disabled) return res.status(403).json({ error: '该账号已被停用，请联系管理员', code: 'ACCOUNT_DISABLED' });
    const sid = String(req.user.sid || '');
    if (!sid || !row.current_session_id || sid !== row.current_session_id) {
      return res.status(401).json({ error: '账号已在其他设备登录，请重新登录', code: 'SESSION_REPLACED' });
    }
    req.authUser = row;
  }
  next();
}

export function requireActivatedUser(req, res, next) {
  if (req.user?.role !== 'user') return next();
  const row = req.authUser || getUserAuthRow(req.user.id);
  if (!row) return res.status(401).json({ error: '用户不存在或登录已失效', code: 'INVALID_TOKEN' });
  if (row.disabled) return res.status(403).json({ error: '该账号已被停用，请联系管理员', code: 'ACCOUNT_DISABLED' });
  if (!row.activated) return res.status(403).json({ error: '账号未激活，请联系管理员开通', code: 'ACCOUNT_NOT_ACTIVATED' });
  req.authUser = row;
  next();
}

export function adminRequired(req, res, next) {
  return authRequired(req, res, () => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: '需要管理员权限', code: 'ADMIN_REQUIRED' });
    next();
  });
}

export function getUserById(id) {
  return db.prepare(`SELECT id,name,nickname,age,age_group,user_type,study_years,level,created_at,last_login_at,disabled,
    COALESCE(activated,0) as activated, COALESCE(activated_at,'') as activated_at
    FROM users WHERE id=?`).get(id);
}
