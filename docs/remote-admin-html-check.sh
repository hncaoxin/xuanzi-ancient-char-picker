#!/usr/bin/env bash
set -u
F=/var/www/pick-admin/admin.html
echo "== size/lines =="
wc -c "$F"; awk 'END{print NR" lines"}' "$F"
echo "== audit-related hits =="
grep -o "审计日志" "$F" | wc -l
grep -o "操作者" "$F" | wc -l
grep -o "actor_ip" "$F" | wc -l
grep -o "外网IP" "$F" | wc -l
echo "== IP mentions (context 40 chars) =="
grep -oE ".{30}IP.{30}" "$F" | head -20
echo "== audit table header candidates =="
grep -oE ".{60}审计.{120}" "$F" | head -10
echo "== audits api usage =="
grep -oE ".{40}/api/admin/audits.{80}" "$F" | head -5
echo "== column headers in audit view (grep 时间/动作/对象/详情) =="
grep -oE "<th[^>]*>[^<]{0,10}</th>" "$F" | head -40
