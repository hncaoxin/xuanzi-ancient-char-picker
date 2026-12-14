#!/usr/bin/env bash
# nginx 阶段 C：封死历史静态图片目录 /images/
# 前提：/tmp/pick-platform.site.new 已更新为含 `location ^~ /images/ { return 403; }` 的版本
set -u
TS=$(date +%Y%m%d-%H%M%S)
SITE=/etc/nginx/sites-available/pick-platform
BAK=/root/nginx-backup-$TS
mkdir -p "$BAK"
cp -a "$SITE" "$BAK/pick-platform.site"
echo "backup=$BAK"

cp /tmp/pick-platform.site.new "$SITE"
echo "== nginx -t =="
nginx -t 2>&1
RC=$?
if [ "$RC" -ne 0 ]; then
  echo "NGINX_TEST_FAILED rc=$RC -> rollback"
  cp -a "$BAK/pick-platform.site" "$SITE"
  nginx -t 2>&1
  exit 1
fi
systemctl reload nginx
sleep 1
echo "reload_ok"

UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
SAMPLE=$(grep '^SAMPLE=' /tmp/base.txt | cut -d= -f2-)
echo
echo "== 探测 =="
curl -sk -A "$UA" -o /dev/null -w '/images/<file>:%{http_code} (期望 403)\n' --max-time 8 "https://127.0.0.1:3000/images/$SAMPLE"
curl -sk -A "$UA" -o /dev/null -w '/images/:%{http_code} (期望 403)\n' --max-time 8 "https://127.0.0.1:3000/images/"
curl -sk -A "$UA" -o /dev/null -w '/images/../server/.env:%{http_code} (目录遍历)\n' --max-time 8 "https://127.0.0.1:3000/images/../server/.env"
curl -sk -A "$UA" -o /dev/null -w 'root:%{http_code} (期望 200)\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -A "$UA" -o /dev/null -w 'admin:%{http_code} (期望 200)\n' --max-time 8 https://127.0.0.1:3000/admin/
curl -sk -A "$UA" -o /dev/null -w 'anon_api_img1:%{http_code} (期望 403)\n' --max-time 8 https://127.0.0.1:3000/api/img/1
echo "== NGINX_C_DONE =="
