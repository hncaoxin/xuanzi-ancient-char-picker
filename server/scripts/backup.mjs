import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

const root = path.resolve(process.cwd());
const dbPath = path.resolve(process.env.DB_PATH || path.join(root, 'data', 'app.db'));
const outDir = path.resolve(process.env.BACKUP_DIR || path.join(root, 'backups'));
const keep = Math.max(1, Number(process.env.BACKUP_KEEP || 14));

if (!fs.existsSync(dbPath)) {
  console.error('[backup] DB not found:', dbPath);
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
const ts = new Date().toISOString().replace(/[:.]/g, '-');
const out = path.join(outDir, `app-${ts}.db`);
const tmp = `${out}.partial`;

let src;
try {
  src = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
  await backup(src, tmp);
} finally {
  try { src?.close(); } catch { /* ignore */ }
}

let snap;
try {
  snap = new DatabaseSync(tmp, { readOnly: true, timeout: 5000 });
  const row = snap.prepare('PRAGMA integrity_check').get();
  const ok = row && (row.integrity_check === 'ok' || Object.values(row)[0] === 'ok');
  if (!ok) throw new Error(`integrity_check failed: ${JSON.stringify(row)}`);
} finally {
  try { snap?.close(); } catch { /* ignore */ }
}

try { fs.chmodSync(tmp, 0o600); } catch { /* best effort */ }
fs.renameSync(tmp, out);
// node:sqlite may leave sidecar files for the temp snapshot name.
for (const sidecar of [`${tmp}-wal`, `${tmp}-shm`]) {
  try { if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar); } catch { /* ignore */ }
}

const files = fs.readdirSync(outDir).filter(f => /^app-.*\.db$/.test(f)).sort().reverse();
for (const f of files.slice(keep)) {
  try { fs.unlinkSync(path.join(outDir, f)); } catch { /* ignore */ }
}

console.log('[backup] ok ->', out);
