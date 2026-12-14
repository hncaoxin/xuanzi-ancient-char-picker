#!/usr/bin/env bash
# 生产部署前侦察（只读，不改任何东西）
# 用法：python docs/ssh-exec.py --script docs/remote-recon2.sh /tmp/recon2.sh
set -u
APP=/opt/pick-platform

echo "===== 1. git ====="
cd "$APP" 2>/dev/null || { echo "APP_MISSING $APP"; exit 1; }
git rev-parse --short HEAD
git log -1 --oneline
git status -sb | head -8
echo "-- origin/master --"
git rev-parse --short origin/master 2>/dev/null || echo "no origin/master"
echo "-- remote --"
git remote -v | head -2

echo "===== 2. 运行时版本 ====="
node -v 2>&1
npm -v 2>&1
nginx -v 2>&1
echo "-- disk --"
df -h /opt | tail -1
echo "-- service unit --"
systemctl cat pick-platform --no-pager 2>/dev/null | sed -n '1,40p'
echo "-- is-active --"
systemctl is-active pick-platform
systemctl show pick-platform -p ActiveEnterTimestamp --value

echo "===== 3. server/.env（键名 + 非敏感值）====="
ENV="$APP/server/.env"
if [ -f "$ENV" ]; then
  sed -E 's/#.*//' "$ENV" | grep -E '^[A-Za-z_][A-Za-z0-9_]*=' | while IFS='=' read -r k v; do
    case "$k" in
      PORT|IMG_ACCEL|IMG_DIR|IMG_URL_TTL|DB_PATH|CORS_ORIGIN|NODE_ENV|IMG_BURST|IMG_BURST_LONG|CHAR_ENUM_MAX)
        printf '%s=%s\n' "$k" "$v" ;;
      JWT_SECRET|IMG_SIGN_KEY|ADMIN_PASSWORD|SMTP_PASS|*KEY*|*SECRET*|*PASS*|*TOKEN*)
        printf '%s=<set len=%s>\n' "$k" "${#v}" ;;
      *) printf '%s=<set>\n' "$k" ;;
    esac
  done
else
  echo "ENV_MISSING"
fi
echo "-- env 文件权限 --"
ls -l "$ENV" 2>/dev/null

echo "===== 4. nginx 现状 ====="
echo "-- sites-enabled --"
ls -la /etc/nginx/sites-enabled/ 2>/dev/null
echo "-- 站点配置全文 --"
cat /etc/nginx/sites-available/pick-platform 2>/dev/null
echo "-- conf.d --"
ls -la /etc/nginx/conf.d/ 2>/dev/null
echo "-- 是否已有图片相关指令 --"
grep -rnE '_img|/images|X-Robots-Tag|X-Accel|limit_req|user_agent' /etc/nginx/ 2>/dev/null | head -20 || echo "none"
echo "-- nginx 测试 --"
nginx -t 2>&1

echo "===== 5. 应用目录 ====="
ls -la "$APP"
echo "-- web/dist --"
ls -la "$APP/web/dist" 2>/dev/null | head -10
grep -oE 'assets/index-[A-Za-z0-9_-]+\.(js|css)' "$APP/web/dist/index.html" 2>/dev/null | sort -u
md5sum "$APP/web/dist/index.html" 2>/dev/null
echo "-- node_modules --"
[ -d "$APP/web/node_modules" ] && echo "web/node_modules EXISTS" || echo "web/node_modules MISSING"
[ -d "$APP/server/node_modules" ] && echo "server/node_modules EXISTS" || echo "server/node_modules MISSING"
echo "-- images --"
ls -ld "$APP/images" 2>/dev/null
echo -n "images files: "; find "$APP/images" -type f 2>/dev/null | wc -l
echo "-- deploy 目录 --"
ls -la "$APP/deploy" 2>/dev/null

echo "===== 6. DB 计数基线 ====="
cd "$APP/server" 2>/dev/null && node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("data/app.db");
for (const t of ["users","admins","characters","images","selections","progress","audit_logs"]) {
  try { console.log(t, db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c); } catch (e) { console.log(t, "ERR", e.message); }
}
try { console.log("progress_by_status", JSON.stringify(db.prepare("SELECT status, COUNT(*) c FROM progress GROUP BY status").all())); } catch {}
' 2>&1 | grep -v ExperimentalWarning

echo "===== 7. 本机服务探测 ====="
for p in 3000 3001; do
  printf '127.0.0.1:%s -> ' "$p"
  curl -s -o /dev/null -w '%{http_code}\n' --max-time 5 "http://127.0.0.1:$p/" 2>/dev/null || echo FAIL
done
curl -sk -o /dev/null -w 'https3000_root:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -o /dev/null -w 'https3000_admin:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/admin/
curl -sk -o /dev/null -w 'https3000_images:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/images/
curl -sk -o /dev/null -w 'https3000_api_img1:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/api/img/1

echo "===== 8. 最近日志 ====="
journalctl -u pick-platform -n 15 --no-pager 2>/dev/null | tail -15

echo "===== RECON_DONE ====="
