#!/usr/bin/env bash
# 部署前基线（只读）：确认旧版图片直链可用、管理后台静态页状态、当前产物
set -u
APP=/opt/pick-platform
cd "$APP/server" || exit 1

echo "===== 旧版图片直链基线 ====="
node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("data/app.db");
const rows = db.prepare("SELECT id,char,file_name FROM images WHERE enabled=1 ORDER BY id LIMIT 3").all();
console.log(JSON.stringify(rows));
const one = db.prepare("SELECT file_name FROM images WHERE enabled=1 AND char_id=(SELECT char_id FROM images WHERE enabled=1 GROUP BY char_id HAVING COUNT(*)>1 LIMIT 1) LIMIT 1").get();
console.log("SAMPLE=" + encodeURIComponent(one.file_name));
' 2>/dev/null | tee /tmp/base.txt

SAMPLE=$(grep '^SAMPLE=' /tmp/base.txt | cut -d= -f2-)
echo "sample url: /images/$SAMPLE"
curl -sk -o /dev/null -w 'GET /images/<sample>: status=%{http_code} bytes=%{size_download} type=%{content_type}\n' --max-time 10 "https://127.0.0.1:3000/images/$SAMPLE"
curl -sk -D /tmp/img-hdr.txt -o /dev/null --max-time 10 "https://127.0.0.1:3000/images/$SAMPLE"
echo "-- 响应头（旧版直链）--"
grep -iE 'HTTP/|cache-control|x-robots|content-type|content-disposition|access-control' /tmp/img-hdr.txt | sed 's/\r//'

echo
echo "===== 旧版 /api/img/ 路由 ====="
curl -sk -o /dev/null -w '/api/img/1: %{http_code}\n' --max-time 8 https://127.0.0.1:3000/api/img/1

echo
echo "===== 管理后台静态页 ====="
ls -la /var/www/pick-admin/ 2>/dev/null
md5sum /var/www/pick-admin/admin.html 2>/dev/null
echo -n "title: "; grep -oE '<title>[^<]*</title>' /var/www/pick-admin/admin.html 2>/dev/null | head -1
echo -n "analytics 引用: "; grep -c 'analytics' /var/www/pick-admin/admin.html 2>/dev/null
echo -n "audits 引用: "; grep -c '/api/admin/audits' /var/www/pick-admin/admin.html 2>/dev/null

echo
echo "===== 当前前端产物 ====="
ls -la "$APP/web/dist/assets"
grep -oE 'assets/index-[A-Za-z0-9_-]+\.(js|css)' "$APP/web/dist/index.html" | sort -u
echo -n "sw.js 缓存版本: "; grep -oE "pick-shell-v[0-9]+" "$APP/web/dist/sw.js" | head -1
echo -n "sw.js 是否跳过图片缓存: "; grep -c "skip\|no-store\|/api/img" "$APP/web/dist/sw.js"

echo
echo "===== 是否有进程占用构建 ====="
ps -o pid,etime,cmd -C node --no-headers | head -5
echo "===== BASELINE_DONE ====="
