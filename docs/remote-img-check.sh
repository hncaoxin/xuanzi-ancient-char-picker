#!/usr/bin/env bash
set -u
F=/var/www/pick-admin/admin.html
echo "== md5 =="
md5sum "$F"
echo "== object-fit occurrences =="
grep -n "object-fit" "$F"
echo "== background-size =="
grep -n "background-size" "$F"
echo "== all <img> tags =="
grep -o "<img[^>]*>" "$F" | head -20
echo "== img-related css selectors =="
grep -nE "img\s*\{|img\{|[.-][a-z-]*\s+img" "$F" | head -30
