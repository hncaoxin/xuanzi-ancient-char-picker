import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/opt/pick-platform/server/data/app.db');
const rows = db.prepare("SELECT id, nickname, created_at FROM users WHERE nickname LIKE 'deploy_smoke%' OR name LIKE '部署冒烟%'").all();
const sel = db.prepare('SELECT COUNT(*) c FROM selections s JOIN users u ON u.id = s.user_id WHERE u.nickname LIKE ?').get('deploy_smoke%');
const prg = db.prepare('SELECT COUNT(*) c FROM progress p JOIN users u ON u.id = p.user_id WHERE u.nickname LIKE ?').get('deploy_smoke%');
console.log(JSON.stringify({ leftoverUsers: rows, leftoverSelections: sel.c, leftoverProgress: prg.c }));
