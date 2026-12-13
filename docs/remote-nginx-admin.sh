#!/usr/bin/env bash
set -u
echo "== nginx site =="
cat /etc/nginx/sites-available/pick-platform 2>/dev/null
echo "== enabled =="
ls -la /etc/nginx/sites-enabled/ 2>/dev/null
echo "== admin dir =="
ls -la /var/www/pick-admin/ 2>/dev/null
echo "== /admin vs /admin/ =="
curl -sk -o /dev/null -w 'no_slash:%{http_code} redirect:%{redirect_url}\n' --max-time 8 https://127.0.0.1:3000/admin
curl -sk -o /dev/null -w 'slash:%{http_code} type:%{content_type}\n' --max-time 8 https://127.0.0.1:3000/admin/
echo "== /admin body head =="
curl -sk --max-time 8 https://127.0.0.1:3000/admin | head -c 300; echo
echo "== /admin/ body markers =="
curl -sk --max-time 8 https://127.0.0.1:3000/admin/ | grep -oE '<title>[^<]*</title>|xuanzi_admin_token|id="app"' | head -5
