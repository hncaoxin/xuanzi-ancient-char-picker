#!/usr/bin/env bash
set -u
APP=/opt/pick-platform

echo "== app tree =="
ls -la "$APP"
for d in server server/data server/src web web/dist images; do
  [ -e "$APP/$d" ] && { echo "-- $d --"; ls -la "$APP/$d" | head -20; }
done

echo "== sizes =="
du -sh "$APP/server/data" "$APP/web/dist" 2>/dev/null
echo -n "images files: "; find "$APP/images" -type f 2>/dev/null | wc -l
du -sh "$APP/images" 2>/dev/null

echo "== env keys =="
[ -f "$APP/server/.env" ] && sed 's/=.*/=***/' "$APP/server/.env"

echo "== db counts =="
cd "$APP/server" 2>/dev/null && node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("data/app.db");
for (const t of ["users","admins","characters","images","selections","progress","audit_logs"]) {
  try { console.log(t, db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c); } catch (e) { console.log(t, "ERR", e.message); }
}
try { console.log("progress_by_status", JSON.stringify(db.prepare("SELECT status, COUNT(*) c FROM progress GROUP BY status").all())); } catch {}
' 2>&1 | grep -v ExperimentalWarning

echo "== web index hash =="
[ -f "$APP/web/dist/index.html" ] && md5sum "$APP/web/dist/index.html"
[ -f "$APP/web/dist/index.html" ] && grep -oE 'assets/index-[A-Za-z0-9_-]+\.(js|css)' "$APP/web/dist/index.html" | sort -u

echo "== local http =="
for p in 3000 3001; do
  printf '127.0.0.1:%s -> ' "$p"
  curl -s -o /dev/null -w '%{http_code}\n' --max-time 5 "http://127.0.0.1:$p/" || echo FAIL
done
printf 'api 3001 /api/task/chars -> '
curl -s -o /dev/null -w '%{http_code}\n' --max-time 5 "http://127.0.0.1:3001/api/task/chars" || echo FAIL

echo "== nginx site =="
cat /etc/nginx/sites-available/pick-platform 2>/dev/null

echo "== service status =="
systemctl status pick-platform --no-pager -n 8 2>&1 | head -30

echo "== zip =="
ls -lh /opt/pick-platform.zip 2>/dev/null
unzip -l /opt/pick-platform.zip 2>/dev/null | head -15
