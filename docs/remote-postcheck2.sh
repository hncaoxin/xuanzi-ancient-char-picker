#!/usr/bin/env bash
# 部署后只读核查：服务状态 / 版本 / .env 生效键 / 产物 / 数据库基线 / 残留账号
set -u
APP=/opt/pick-platform
UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'

echo "===== 1. 版本与工作区 ====="
cd "$APP" || exit 1
git rev-parse HEAD
git log -1 --oneline
git status -sb | head -6

echo
echo "===== 2. 服务状态 ====="
systemctl is-active pick-platform
systemctl show -p ActiveEnterTimestamp --value pick-platform
echo "-- 启动日志（最近 12 行）--"
journalctl -u pick-platform -n 12 --no-pager | sed 's/^/  /'
echo "-- 告警检查（应无输出）--"
journalctl -u pick-platform --since '-15min' --no-pager | grep -iE 'IMG_SIGN_KEY|未配置|Error|EADDRINUSE' | grep -v 'ExperimentalWarning' | head -5

echo
echo "===== 3. .env 生效键（脱敏）====="
ENVF="$APP/server/.env"
ls -l "$ENVF"
grep -E '^(PORT|DB_PATH|IMG_DIR|IMG_ACCEL|IMG_URL_TTL|CORS_ORIGIN)=' "$ENVF"
awk -F= '/^IMG_SIGN_KEY=/{printf "IMG_SIGN_KEY=<len=%d>\n", length($2)}' "$ENVF"
awk -F= '/^JWT_SECRET=/{printf "JWT_SECRET=<len=%d>\n", length($2)}' "$ENVF"
echo "-- 是否残留明文密码键以外的敏感项（仅键名）--"
cut -d= -f1 "$ENVF" | grep -vE '^#|^$' | tr '\n' ' '; echo

echo
echo "===== 4. 前端产物 ====="
ls -la "$APP/web/dist/assets"
md5sum "$APP/web/dist/index.html"
sha256sum "$APP/web/dist/assets/"index-*.js "$APP/web/dist/assets/"index-*.css
grep -oE 'assets/index-[A-Za-z0-9_-]+\.(js|css)' "$APP/web/dist/index.html" | sort -u
echo -n "sw 版本: "; grep -oE 'pick-shell-v[0-9]+' "$APP/web/dist/sw.js" | head -1
echo "-- 旧 dist 备份目录 --"
ls -d "$APP"/web/dist-old-* 2>/dev/null | tail -3

echo
echo "===== 5. 数据库基线 ====="
cd "$APP/server" && node /tmp/dbcount.mjs 2>&1 | grep -v ExperimentalWarning
echo "-- 冒烟残留账号（应无输出）--"
node /tmp/dbleftover.mjs 2>&1 | grep -v ExperimentalWarning

echo
echo "===== 6. nginx 配置留存 ====="
ls -la /etc/nginx/conf.d/pick-guard.conf
nginx -t 2>&1
ls -d /root/nginx-backup-* 2>/dev/null | tail -3

echo "===== POSTCHECK_DONE ====="
