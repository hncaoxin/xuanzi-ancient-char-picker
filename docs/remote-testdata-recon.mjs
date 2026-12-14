import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/opt/pick-platform/server/data/app.db', { readOnly: true });
const all = (sql, ...p) => { try { return db.prepare(sql).all(...p); } catch (e) { return [{ ERR: e.message }]; } };

console.log('== journal mode / 页信息 ==');
console.log(JSON.stringify(all('PRAGMA journal_mode')), JSON.stringify(all('PRAGMA page_count')), JSON.stringify(all('PRAGMA freelist_count')));

console.log('\n== 表清单 ==');
console.log(all("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map(r => r.name).join(' '));

console.log('\n== audit_logs 结构 ==');
console.log((all("SELECT sql FROM sqlite_master WHERE name='audit_logs'")[0] || {}).sql);

console.log('\n== users 全量 ==');
console.log(JSON.stringify(all('SELECT id, name, nickname, age, age_group, user_type, study_years, level, created_at, last_login_at, disabled FROM users ORDER BY id'), null, 1));

console.log('\n== admins ==');
console.log(JSON.stringify(all('SELECT * FROM admins').map(r => ({ ...r, password_hash: '<masked>' }))));

console.log('\n== 每个用户的 selections / progress 计数 ==');
console.log(JSON.stringify(all(`SELECT u.id, u.nickname,
  (SELECT COUNT(*) FROM selections s WHERE s.user_id=u.id) sel,
  (SELECT COUNT(*) FROM progress p WHERE p.user_id=u.id) prg,
  (SELECT MIN(created_at) FROM selections s WHERE s.user_id=u.id) sel_from,
  (SELECT MAX(created_at) FROM selections s WHERE s.user_id=u.id) sel_to
FROM users u ORDER BY u.id`), null, 1));

console.log('\n== 与测试账号相关的 audit_logs（最近 20 条）==');
console.log(JSON.stringify(all('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 20'), null, 1));
