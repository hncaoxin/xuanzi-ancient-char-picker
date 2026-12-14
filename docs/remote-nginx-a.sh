#!/usr/bin/env bash
# nginx 阶段 A：安装 /_img/ internal + 安全头 + UA 拦截 + 图片接口限流
# 前提：/tmp/pick-platform.site.new、/tmp/pick-guard.conf.new 已上传
# 不触碰 /images/（旧版仍靠它出图），阶段 C 再封
set -u
TS=$(date +%Y%m%d-%H%M%S)
SITE=/etc/nginx/sites-available/pick-platform
GUARD=/etc/nginx/conf.d/pick-guard.conf
BAK=/root/nginx-backup-$TS
mkdir -p "$BAK"
cp -a "$SITE" "$BAK/pick-platform.site"
if [ -f "$GUARD" ]; then cp -a "$GUARD" "$BAK/pick-guard.conf"; fi
echo "backup=$BAK"

cp /tmp/pick-platform.site.new "$SITE"
cp /tmp/pick-guard.conf.new "$GUARD"

echo "== nginx -t =="
nginx -t 2>&1
RC=$?
if [ "$RC" -ne 0 ]; then
  echo "NGINX_TEST_FAILED rc=$RC -> rollback"
  cp -a "$BAK/pick-platform.site" "$SITE"
  if [ -f "$BAK/pick-guard.conf" ]; then cp -a "$BAK/pick-guard.conf" "$GUARD"; else rm -f "$GUARD"; fi
  nginx -t 2>&1
  exit 1
fi

systemctl reload nginx
sleep 1
echo "reload_ok"

UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
SAMPLE=$(grep '^SAMPLE=' /tmp/base.txt | cut -d= -f2-)
echo
echo "== 正常浏览器 UA 探测（应全 200/401/404）=="
curl -sk -A "$UA" -o /dev/null -w 'root:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -A "$UA" -o /dev/null -w 'admin:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/admin/
curl -sk -A "$UA" -o /dev/null -w 'api_task_chars:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/api/task/chars
curl -sk -A "$UA" -o /dev/null -w 'old_img_direct:%{http_code} bytes:%{size_download}\n' --max-time 10 "https://127.0.0.1:3000/images/$SAMPLE"
curl -sk -A "$UA" -o /dev/null -w 'img_internal:%{http_code} (期望 404)\n' --max-time 8 "https://127.0.0.1:3000/_img/$SAMPLE"

echo
echo "== UA 拦截（应全 403）=="
curl -sk -o /dev/null -w 'curl_ua:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -A '' -o /dev/null -w 'empty_ua:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -A 'python-requests/2.31' -o /dev/null -w 'python_ua:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -A 'Wget/1.21' -o /dev/null -w 'wget_ua:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/

echo
echo "== 安全头（首页）=="
curl -sk -A "$UA" -D - -o /dev/null --max-time 8 https://127.0.0.1:3000/ | grep -iE '^x-robots-tag|^x-content-type|^access-control' | sed 's/\r//'
echo "== 安全头（旧图直链）=="
curl -sk -A "$UA" -D - -o /dev/null --max-time 8 "https://127.0.0.1:3000/images/$SAMPLE" | grep -iE '^x-robots-tag|^cache-control' | sed 's/\r//'

echo
echo "== nginx 进程/错误日志 =="
tail -5 /var/log/nginx/error.log 2>/dev/null
echo "== NGINX_A_DONE =="
