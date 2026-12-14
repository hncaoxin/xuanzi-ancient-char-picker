#!/usr/bin/env bash
# 阶段 B：生产 .env 增补 + 代码部署（git pull / 构建 / 原子切换 dist / 重启）
# 不触碰数据库 schema，不删除用户数据
set -uo pipefail
APP=/opt/pick-platform
TS=$(date +%Y%m%d-%H%M%S)
cd "$APP" || exit 1

echo "===== 1. before ====="
git rev-parse --short HEAD
git status -sb | head -5

echo "===== 2. 备份 ====="
cp -a "$APP/server/.env" "$APP/server/.env.bak-$TS" && echo "env backup: server/.env.bak-$TS"
cp -a "$APP/web/dist" "/tmp/web-dist-$TS" && echo "dist backup: /tmp/web-dist-$TS"

echo "===== 3. git pull ====="
git pull --ff-only origin master 2>&1 | tail -5
HEAD_SHORT=$(git rev-parse --short HEAD)
case "$HEAD_SHORT" in
  6835364*) echo "HEAD_OK $HEAD_SHORT" ;;
  *) echo "HEAD_UNEXPECTED $HEAD_SHORT (期望 6835364)"; git log -1 --oneline; exit 2 ;;
esac
git log -1 --oneline

echo "===== 4. server 依赖 ====="
ls -la server/package.json server/package-lock.json 2>/dev/null | head -3
echo "（本次无 package.json 变化，跳过 npm ci；如后续有变化需 npm ci --omit=dev）"

echo "===== 5. 前端构建到 dist-new ====="
cd "$APP/web" || exit 3
rm -rf dist-new
npm run build -- --outDir dist-new --emptyOutDir > /tmp/build-$TS.log 2>&1
BRC=$?
tail -12 /tmp/build-$TS.log
if [ "$BRC" -ne 0 ]; then echo "BUILD_FAILED rc=$BRC（线上 dist 未动）"; exit 4; fi

echo "===== 6. 原子切换 dist ====="
cd "$APP" || exit 5
mv web/dist "web/dist-old-$TS"
mv web/dist-new web/dist
NEWJS=$(grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' web/dist/index.html | head -1)
NEWCSS=$(grep -oE 'assets/index-[A-Za-z0-9_-]+\.css' web/dist/index.html | head -1)
echo "NEWJS=$NEWJS NEWCSS=$NEWCSS"
echo -n "sw 版本: "; grep -oE 'pick-shell-v[0-9]+' web/dist/sw.js | head -1
md5sum web/dist/index.html

echo "===== 7. .env 增补 ====="
set_kv() {
  local f=$1 k=$2 v=$3
  if grep -qE "^${k}=" "$f"; then
    sed -i -E "s|^${k}=.*|${k}=${v}|" "$f"
    echo "updated $k"
  else
    printf '%s=%s\n' "$k" "$v" >> "$f"
    echo "appended $k"
  fi
}
ENVF="$APP/server/.env"
SIGNKEY=$(node -e 'console.log(require("crypto").randomBytes(48).toString("base64url"))')
set_kv "$ENVF" IMG_ACCEL 1
set_kv "$ENVF" IMG_SIGN_KEY "$SIGNKEY"
echo "-- 生效键（脱敏）--"
grep -E '^(PORT|IMG_DIR|IMG_ACCEL|IMG_URL_TTL|CORS_ORIGIN)=' "$ENVF"
awk -F= '/^IMG_SIGN_KEY=/{printf "IMG_SIGN_KEY=<len=%d>\n", length($2)}' "$ENVF"

echo "===== 8. 重启服务 ====="
systemctl restart pick-platform
sleep 4
systemctl is-active pick-platform
journalctl -u pick-platform -n 14 --no-pager | tail -14

echo "===== 9. after 探测（浏览器 UA）====="
UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
curl -sk -A "$UA" -o /dev/null -w 'health:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/api/health
curl -sk -A "$UA" -o /dev/null -w 'root:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -A "$UA" -o /dev/null -w 'newjs:%{http_code} bytes:%{size_download}\n' --max-time 20 "https://127.0.0.1:3000/$NEWJS"
curl -sk -A "$UA" -o /dev/null -w 'admin:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/admin/
curl -sk -A "$UA" -o /dev/null -w 'anon_api_img1:%{http_code} (期望 403)\n' --max-time 8 https://127.0.0.1:3000/api/img/1
SAMPLE=$(grep '^SAMPLE=' /tmp/base.txt | cut -d= -f2-)
curl -sk -A "$UA" -o /dev/null -w 'old_img_direct:%{http_code} (阶段C前仍 200)\n' --max-time 10 "https://127.0.0.1:3000/images/$SAMPLE"

echo "===== 10. DB 计数 after ====="
cd "$APP/server" && node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("data/app.db");
for (const t of ["users","admins","characters","images","selections","progress","audit_logs"]) {
  try { console.log(t, db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c); } catch (e) { console.log(t, "ERR", e.message); }
}
' 2>&1 | grep -v ExperimentalWarning

echo "===== DEPLOY_DONE ts=$TS ====="
