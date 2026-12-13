#!/usr/bin/env bash
set -uo pipefail
APP=/opt/pick-platform
cd "$APP" || exit 1
TS=$(date +%Y%m%d-%H%M%S)

echo "== BEFORE =="
git rev-parse --short HEAD
git status --porcelain | head -10 || true
echo "== DATA BEFORE =="
cd "$APP/server" && node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("data/app.db");
for (const t of ["users","admins","characters","images","selections","progress"]) {
  try { console.log(t, db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c); } catch (e) { console.log(t, "ERR", e.message); }
}
' 2>&1 | grep -v ExperimentalWarning
cd "$APP" || exit 1

echo "== BACKUP dist =="
cp -a "$APP/web/dist" "/tmp/web-dist-$TS" && echo "backup: /tmp/web-dist-$TS"

echo "== GIT PULL =="
git pull --ff-only origin master || { echo "PULL_FAILED"; exit 2; }
git log -1 --oneline

echo "== BUILD (to dist-new) =="
cd "$APP/web" || exit 3
rm -rf dist-new
npm run build -- --outDir dist-new --emptyOutDir > /tmp/build-$TS.log 2>&1
BUILD_RC=$?
tail -20 /tmp/build-$TS.log
if [ $BUILD_RC -ne 0 ]; then echo "BUILD_FAILED rc=$BUILD_RC (dist untouched)"; exit 4; fi

echo "== SWAP dist =="
mv "$APP/web/dist" "$APP/web/dist-old-$TS"
mv "$APP/web/dist-new" "$APP/web/dist"
echo "old dist: $APP/web/dist-old-$TS"

echo "== DIST CONTENT =="
ls -la "$APP/web/dist" "$APP/web/dist/assets"
NEWJS=$(grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' "$APP/web/dist/index.html" | head -1)
NEWCSS=$(grep -oE 'assets/index-[A-Za-z0-9_-]+\.css' "$APP/web/dist/index.html" | head -1)
echo "NEWJS=$NEWJS NEWCSS=$NEWCSS"

echo "== RESTART SERVICE =="
systemctl restart pick-platform
sleep 3
systemctl is-active pick-platform
systemctl status pick-platform --no-pager -n 6 2>&1 | tail -8

echo "== NGINX PROBES =="
curl -sk -o /dev/null -w 'root:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -o /dev/null -w 'api_unauth:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/api/task/chars
curl -sk -o /dev/null -w 'admin:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/admin/
curl -sk -o /dev/null -w "js:%{http_code} bytes:%{size_download}\n" --max-time 15 "https://127.0.0.1:3000/$NEWJS"
curl -sk -o /dev/null -w "css:%{http_code} bytes:%{size_download}\n" --max-time 15 "https://127.0.0.1:3000/$NEWCSS"
echo -n "html references new js: "
curl -sk --max-time 8 https://127.0.0.1:3000/ | grep -c "$NEWJS" || true
echo -n "bundle has new UI marker: "
curl -sk --max-time 20 "https://127.0.0.1:3000/$NEWJS" | grep -c '已撤销上一步' || true

echo "== LOGS =="
journalctl -u pick-platform -n 12 --no-pager 2>/dev/null | tail -12
echo "== DONE ts=$TS =="
