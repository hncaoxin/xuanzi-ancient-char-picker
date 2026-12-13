#!/usr/bin/env bash
set -u
APP=/opt/pick-platform
cd "$APP" || exit 1
echo "== diff HEAD..origin/master =="
git diff --stat HEAD origin/master
echo "== server files changed? =="
git diff --name-only HEAD origin/master | grep -E '^server/' || echo "no server changes"
echo "== web node_modules =="
[ -d web/node_modules ] && echo "web/node_modules EXISTS" || echo "web/node_modules MISSING"
[ -d server/node_modules ] && echo "server/node_modules EXISTS" || echo "server/node_modules MISSING"
echo "== web package scripts =="
node -e "const p=require('/opt/pick-platform/web/package.json'); console.log(JSON.stringify(p.scripts))"
echo "== env values (port/db/img/cors) =="
grep -E '^(PORT|DB_PATH|IMG_DIR|CORS_ORIGIN)=' "$APP/server/.env"
echo "== db counts =="
cd "$APP/server" && node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("data/app.db");
for (const t of ["users","admins","characters","images","selections","progress"]) {
  try { console.log(t, db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c); } catch (e) { console.log(t, "ERR", e.message); }
}
' 2>&1 | grep -v ExperimentalWarning
echo "== https probes =="
curl -sk -o /dev/null -w 'https3000_root:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -o /dev/null -w 'https3000_api:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/api/task/chars
curl -sk -o /dev/null -w 'https3000_admin:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/admin/
echo "== dist assets =="
ls -la "$APP/web/dist/assets"
