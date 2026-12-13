import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(process.cwd());
const dbPath = path.resolve(process.env.DB_PATH || path.join(root, 'data', 'app.db'));
const outDir = path.resolve(process.env.BACKUP_DIR || path.join(root, 'backups'));
const keep = Math.max(1, Number(process.env.BACKUP_KEEP || 14));

if (!fs.existsSync(dbPath)) {
  console.error('[backup] DB not found:', dbPath);
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });
const ts = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.join(outDir, `app-${ts}.db`);

// Prefer sqlite3 .backup when available; fallback to file copy (safe when WAL checkpointed/not busy).
const sqlite3 = process.platform === 'win32' ? 'sqlite3.exe' : 'sqlite3';
const r = spawnSync(sqlite3, [dbPath, `.backup '${out.replace(/'/g, "''")}'`], { stdio: 'pipe', encoding: 'utf-8' });
if (r.status !== 0 || !fs.existsSync(out)) {
  fs.copyFileSync(dbPath, out);
  console.log('[backup] copied', out);
} else {
  console.log('[backup] sqlite3 backup', out);
}

const files = fs.readdirSync(outDir)
  .filter(f => /^app-.*\.db$/.test(f))
  .map(f => ({ f, p: path.join(outDir, f), m: fs.statSync(path.join(outDir, f)).mtimeMs }))
  .sort((a,b) => b.m - a.m);
for (const old of files.slice(keep)) {
  fs.unlinkSync(old.p);
  console.log('[backup] pruned', old.f);
}
console.log('[backup] done. kept=', Math.min(files.length, keep));
