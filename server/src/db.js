import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const DB_PATH = process.env.DB_PATH || path.resolve('data/app.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

export function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      nickname TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      age INTEGER NOT NULL,
      age_group TEXT NOT NULL,
      user_type TEXT NOT NULL,
      study_years TEXT DEFAULT '',
      level TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS characters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      char TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      char_id INTEGER NOT NULL,
      char TEXT NOT NULL,
      style TEXT NOT NULL,
      author TEXT NOT NULL,
      dynasty TEXT NOT NULL,
      source_title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY(char_id) REFERENCES characters(id)
    );
    CREATE INDEX IF NOT EXISTS idx_images_char ON images(char_id);
    CREATE INDEX IF NOT EXISTS idx_images_char_style ON images(char, style);

    CREATE TABLE IF NOT EXISTS selections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      image_id INTEGER NOT NULL,
      char_id INTEGER NOT NULL,
      char TEXT NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      client TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, image_id),
      FOREIGN KEY(user_id) REFERENCES users(id),
      FOREIGN KEY(image_id) REFERENCES images(id),
      FOREIGN KEY(char_id) REFERENCES characters(id)
    );
    CREATE INDEX IF NOT EXISTS idx_sel_user_char ON selections(user_id, char_id);

    CREATE TABLE IF NOT EXISTS progress (
      user_id INTEGER NOT NULL,
      char_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- pending | done | skipped_none
      selected_count INTEGER NOT NULL DEFAULT 0,
      skip_reason TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY(user_id, char_id),
      FOREIGN KEY(user_id) REFERENCES users(id),
      FOREIGN KEY(char_id) REFERENCES characters(id)
    );
    CREATE INDEX IF NOT EXISTS idx_progress_user_status ON progress(user_id, status);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_role TEXT NOT NULL,
      actor_id INTEGER,
      actor_name TEXT DEFAULT '',
      action TEXT NOT NULL,
      target TEXT DEFAULT '',
      meta TEXT DEFAULT '',
      actor_ip TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS client_presence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      client_id TEXT NOT NULL,
      app_name TEXT NOT NULL DEFAULT '',
      app_version TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'online',
      ip TEXT NOT NULL DEFAULT '',
      reported_ip TEXT NOT NULL DEFAULT '',
      user_agent TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      online_at TEXT,
      offline_at TEXT,
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, client_id),
      FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_client_presence_seen ON client_presence(last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_client_presence_user ON client_presence(user_id, last_seen_at DESC);

    CREATE TABLE IF NOT EXISTS login_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_role TEXT NOT NULL DEFAULT 'user',
      user_id INTEGER,
      username TEXT NOT NULL DEFAULT '',
      client_id TEXT NOT NULL DEFAULT '',
      app_name TEXT NOT NULL DEFAULT '',
      app_version TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      ip TEXT NOT NULL DEFAULT '',
      reported_ip TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT '',
      region TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      lat REAL,
      lon REAL,
      user_agent TEXT NOT NULL DEFAULT '',
      event TEXT NOT NULL DEFAULT 'login',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_login_logs_created ON login_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_login_logs_user ON login_logs(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS client_releases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      app_name TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT 'all',
      version TEXT NOT NULL,
      download_url TEXT NOT NULL DEFAULT '',
      sha256 TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      force_update INTEGER NOT NULL DEFAULT 0,
      min_supported TEXT NOT NULL DEFAULT '',
      rollout_percent INTEGER NOT NULL DEFAULT 100,
      channel TEXT NOT NULL DEFAULT 'stable',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_client_releases_lookup ON client_releases(app_name, platform, enabled, id DESC);

    CREATE TABLE IF NOT EXISTS client_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      client_id TEXT NOT NULL DEFAULT '',
      app_name TEXT NOT NULL DEFAULT '',
      app_version TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT 'feedback',
      title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      contact TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      admin_note TEXT NOT NULL DEFAULT '',
      admin_reply TEXT NOT NULL DEFAULT '',
      replied_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_client_feedback_created ON client_feedback(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_client_feedback_user ON client_feedback(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS system_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS export_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL DEFAULT 'selections_csv',
      params_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      file_name TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL DEFAULT '',
      row_count INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT NOT NULL DEFAULT '',
      finished_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_export_jobs_created ON export_jobs(created_at DESC);
  `);

  // lightweight migrations for existing DBs
  const ensureColumn = (table, col, defSql) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(r => r.name);
    if (!cols.includes(col)) { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${defSql}`); return true; }
    return false;
  };
  for (const [table, col, defSql] of [
    ['client_presence', 'country', "TEXT NOT NULL DEFAULT ''"],
    ['client_presence', 'region', "TEXT NOT NULL DEFAULT ''"],
    ['client_presence', 'city', "TEXT NOT NULL DEFAULT ''"],
    ['client_presence', 'lat', 'REAL'],
    ['client_presence', 'lon', 'REAL'],
    ['client_presence', 'geo_updated_at', "TEXT NOT NULL DEFAULT ''"],
    ['login_logs', 'duration_ms', 'INTEGER'],
  ]) ensureColumn(table, col, defSql);

  for (const [table, col, defSql] of [
    ['client_feedback', 'admin_reply', "TEXT NOT NULL DEFAULT ''"],
    ['client_feedback', 'replied_at', "TEXT NOT NULL DEFAULT ''"],
    ['client_releases', 'min_supported', "TEXT NOT NULL DEFAULT ''"],
    ['client_releases', 'rollout_percent', 'INTEGER NOT NULL DEFAULT 100'],
    ['client_releases', 'channel', "TEXT NOT NULL DEFAULT 'stable'"],
  ]) ensureColumn(table, col, defSql);

  for (const sql of [
    "ALTER TABLE selections ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE selections ADD COLUMN client TEXT DEFAULT ''",
    "ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE progress ADD COLUMN skip_reason TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE audit_logs ADD COLUMN actor_ip TEXT DEFAULT ''",
    // 图片修复版本：原图始终保持不变，修复结果另存为独立文件，可随时还原
    "ALTER TABLE images ADD COLUMN repair_file_name TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE images ADD COLUMN repair_updated_at TEXT DEFAULT ''",
    "ALTER TABLE images ADD COLUMN repair_count INTEGER NOT NULL DEFAULT 0",
    // 高清修复：记录保存时的倍数与输出尺寸，选字端按此展示；未放大/旧记录兼容为 1 / 0 / 0
    "ALTER TABLE images ADD COLUMN repair_scale INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE images ADD COLUMN repair_width INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE images ADD COLUMN repair_height INTEGER NOT NULL DEFAULT 0",
    // 矢量修复：与 PNG 同生命周期的可空引用，旧记录为空表示没有矢量，前端回退位图
    "ALTER TABLE images ADD COLUMN repair_vector_name TEXT NOT NULL DEFAULT ''",
  ]) {
    try { db.exec(sql); } catch { /* column/table may already exist */ }
  }

  // 手动激活（一期）：账号级 activated，默认待激活。按产品确认：存量用户也置为待激活（新增列默认0即满足）。
  for (const [col, defSql] of [
    ['activated', 'INTEGER NOT NULL DEFAULT 0'],
    ['activated_at', "TEXT NOT NULL DEFAULT ''"],
    ['activated_by', "TEXT NOT NULL DEFAULT ''"],
    ['activation_note', "TEXT NOT NULL DEFAULT ''"],
    // 单点登录：同账号仅最后登录有效（所有用户端）
    ['current_session_id', "TEXT NOT NULL DEFAULT ''"],
    ['session_updated_at', "TEXT NOT NULL DEFAULT ''"],
  ]) ensureColumn('users', col, defSql);
}

export function getAgeGroup(age) {
  const a = Number(age);
  if (a <= 12) return '≤12 少儿';
  if (a <= 17) return '13-17 青少年';
  if (a <= 25) return '18-25 青年';
  if (a <= 40) return '26-40 青壮年';
  if (a <= 59) return '41-59 中年';
  return '≥60 老年';
}

export const USER_TYPES = ['书法专业从业者','书法专业学生','业余书法爱好者','普通观众/无书法训练'];
