#!/usr/bin/env bash
set -u
echo "== .tmp audit hits =="
grep -o "外网IP" /var/www/pick-admin/admin.html.tmp | wc -l
grep -o "actor_ip" /var/www/pick-admin/admin.html.tmp | wc -l
grep -oE ".{20}IP.{20}" /var/www/pick-admin/admin.html.tmp | head -5
echo "== admin.html audit fetch code =="
grep -oE "audits[^\"']{0,60}" /var/www/pick-admin/admin.html | head -10
echo "== admin.html audit table row template =="
grep -n "操作者" /var/www/pick-admin/admin.html | head -5
sed -n '/<th>操作者<\/th>/,+12p' /var/www/pick-admin/admin.html | head -25
echo "== any /tmp source? =="
ls -la /tmp/pick-admin* /root/pick-admin* 2>/dev/null || true
