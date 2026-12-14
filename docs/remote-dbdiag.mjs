import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/opt/pick-platform/server/data/app.db');
const q = (sql, ...p) => { try { return db.prepare(sql).all(...p); } catch (e) { return [{ ERR: e.message }]; } };

console.log('== 表结构（selections/progress 是否有外键级联）==');
console.log(q("SELECT name, sql FROM sqlite_master WHERE type='table' AND name IN ('selections','progress','users')").map(r => r.name + ': ' + (r.sql || '').replace(/\s+/g, ' ')).join('\n'));

console.log('\n== 孤儿行（user_id 不存在的 selections/progress）==');
console.log(JSON.stringify({
  selOrphans: q('SELECT COUNT(*) c FROM selections WHERE user_id NOT IN (SELECT id FROM users)')[0].c,
  prgOrphans: q('SELECT COUNT(*) c FROM progress WHERE user_id NOT IN (SELECT id FROM users)')[0].c,
}));

console.log('\n== selections 按用户 ==');
console.log(JSON.stringify(q('SELECT user_id, COUNT(*) c, MIN(created_at) mn, MAX(created_at) mx FROM selections GROUP BY user_id')));

console.log('\n== progress 按用户 ==');
console.log(JSON.stringify(q('SELECT user_id, COUNT(*) c, MIN(updated_at) mn, MAX(updated_at) mx FROM progress GROUP BY user_id').length ? q('SELECT user_id, COUNT(*) c FROM progress GROUP BY user_id') : []));

console.log('\n== 最近 8 条 selections ==');
console.log(JSON.stringify(q('SELECT id, user_id, char_id, created_at FROM selections ORDER BY id DESC LIMIT 8')));

console.log('\n== users 全量（脱敏）==');
console.log(JSON.stringify(q('SELECT id, nickname, created_at FROM users ORDER BY id')));

console.log('\n== 最近 8 条 audit_logs ==');
console.log(JSON.stringify(q('SELECT id, action, actor, actor_ip, created_at FROM audit_logs ORDER BY id DESC LIMIT 8')));
