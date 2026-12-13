#!/usr/bin/env bash
set -u
APP=/opt/pick-platform
cd "$APP" || exit 1

echo "== git remote =="
git remote -v
echo "== git status =="
git status -sb | head -20
echo "== git log (local) =="
git log -3 --oneline
echo "== branches =="
git branch -vv
echo "== fetch origin =="
git fetch origin 2>&1 | tail -3
echo "== origin/master =="
git log -1 --oneline origin/master 2>/dev/null || echo "NO origin/master"
echo "== behind/ahead vs origin/master =="
git rev-list --left-right --count HEAD...origin/master 2>/dev/null | awk '{print "ahead="$1" behind="$2}'

echo "== nginx site =="
cat /etc/nginx/sites-available/pick-platform 2>/dev/null
echo "== nginx enabled =="
ls -la /etc/nginx/sites-enabled/

echo "== env (masked) =="
sed 's/=.*/=***/' "$APP/server/.env" 2>/dev/null

echo "== service =="
systemctl is-active pick-platform 2>/dev/null
systemctl is-enabled pick-platform 2>/dev/null
echo "== listen ports =="
ss -ltnp 2>/dev/null | grep -E 'node|nginx' || echo "none"

echo "== images =="
find "$APP/images" -type f 2>/dev/null | wc -l
echo "== web/dist =="
ls -la "$APP/web/dist" 2>/dev/null | head -10
grep -oE 'assets/index-[A-Za-z0-9_-]+\.(js|css)' "$APP/web/dist/index.html" 2>/dev/null | sort -u

echo "== http probes =="
curl -s -o /dev/null -w 'node3000:%{http_code}\n' --max-time 5 http://127.0.0.1:3000/ 2>/dev/null
curl -s -o /dev/null -w 'nginx80:%{http_code}\n' --max-time 5 http://127.0.0.1/ 2>/dev/null
curl -s -o /dev/null -w 'api3000:%{http_code}\n' --max-time 5 http://127.0.0.1:3000/api/task/chars 2>/dev/null
