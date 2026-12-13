#!/usr/bin/env bash
set -u
APP=/opt/pick-platform
echo "== remote sha256 =="
cd "$APP/web/dist" || exit 1
sha256sum assets/index-3xCAXFVX.js assets/index-DTpKzo-U.css index.html
echo "== cleanup dist-old =="
rm -rf "$APP"/web/dist-old-* && echo "removed dist-old"
echo "== git status =="
cd "$APP" && git status -sb | head -5
echo "== service =="
systemctl is-active pick-platform
echo "== final probes =="
curl -sk -o /dev/null -w 'root:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/
curl -sk -o /dev/null -w 'api:%{http_code}\n' --max-time 8 https://127.0.0.1:3000/api/task/chars
