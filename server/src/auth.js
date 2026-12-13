import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { db } from './db.js';

export const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
export const INSECURE_JWT_SECRET = !process.env.JWT_SECRET || process.env.JWT_SECRET === 'dev-local-secret-change-in-prod' || process.env.JWT_SECRET === 'change-me' || process.env.JWT_SECRET === 'dev-secret-change-me';

export function signToken(payload, expiresIn = '30d') {
  return jwt.sign(payload, JWT_SECRET, { expiresIn });
}

export function hashPassword(pw) { return bcrypt.hashSync(pw, 10); }
export function verifyPassword(pw, hash) { return bcrypt.compareSync(pw, hash); }

export function authRequired(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: '未登录' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: '登录已失效，请重新登录' });
  }
}

export function adminRequired(req, res, next) {
  return authRequired(req, res, () => {
    if (req.user?.role !== 'admin') return res.status(403).json({ error: '需要管理员权限' });
    next();
  });
}

export function getUserById(id) {
  return db.prepare('SELECT id,name,nickname,age,age_group,user_type,study_years,level,created_at FROM users WHERE id=?').get(id);
}
