#!/usr/bin/env bash
# 上线冒烟：部署完成后在服务器上执行，逐条验证图片保护是否真的生效。
#
# 用法：
#   BASE_URL=http://127.0.0.1   bash deploy/verify.sh
#   BASE_URL=https://example.com bash deploy/verify.sh
#
# 说明：
#   - 只做只读断言，不创建账号、不写数据；带登录态的完整链路请用
#     docs/实测脚本-图片防下载-2026-12-13.mjs（需能直连 Node 与测试库）。
#   - 任意一条失败即退出码 1，便于接入发布流水线。
set -u

BASE_URL=${BASE_URL:-http://127.0.0.1}
UA=${UA:-"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}
pass=0
fail=0
failed=()

step() { printf '\n== %s ==\n' "$1"; }
ok() { # name cond [detail]
  if [ "$2" = "1" ]; then pass=$((pass + 1)); printf 'PASS  %s%s\n' "$1" "${3:+  -> $3}"
  else fail=$((fail + 1)); failed+=("$1 ${3:-}"); printf 'FAIL  %s%s\n' "$1" "${3:+  -> $3}"; fi
}
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 -A "$UA" "$@"; }
# 取某响应头的第一个值（无则空）
hdr() { curl -sI --max-time 10 -A "$UA" "$1" | tr -d '\r' | awk -v h="$2" 'BEGIN{IGNORECASE=1} index(tolower($0), tolower(h)":")==1 {sub(/^[^:]*: */,""); print; exit}'; }

step "目标 $BASE_URL"

# 1. 旧静态图片目录必须关闭
c=$(code "$BASE_URL/images/")
ok '旧目录 /images/ 已关闭' "$([ "$c" = 403 ] && echo 1 || echo 0)" "status=$c (期望 403)"

# 2. 图片接口拒绝匿名 / 伪造签名 / 内部路径直连
c=$(code "$BASE_URL/api/img/1")
ok '匿名访问 /api/img/1 被拒' "$([ "$c" = 403 ] && echo 1 || echo 0)" "status=$c (期望 403)"

c=$(code "$BASE_URL/api/img/1?exp=1&u=1&s=abc")
ok '伪造签名被拒' "$([ "$c" = 403 ] && echo 1 || echo 0)" "status=$c (期望 403)"

c=$(code "$BASE_URL/_img/anything.png")
ok '内部路径 /_img/ 外部不可达' "$([ "$c" = 404 ] && echo 1 || echo 0)" "status=$c (期望 404)"

# 3. 抓取器 UA 与空 UA 拦截
c=$(code -A 'curl/8.0' "$BASE_URL/")
ok 'UA=curl 被拒' "$([ "$c" = 403 ] && echo 1 || echo 0)" "status=$c (期望 403)"

c=$(code -A 'python-requests/2.31.0' "$BASE_URL/")
ok 'UA=python-requests 被拒' "$([ "$c" = 403 ] && echo 1 || echo 0)" "status=$c (期望 403)"

c=$(code -H 'User-Agent;' "$BASE_URL/")
ok '空 UA 被拒' "$([ "$c" = 403 ] && echo 1 || echo 0)" "status=$c (期望 403)"

# 4. 正常浏览器不受影响
c=$(code -A "$UA" "$BASE_URL/api/health")
ok '浏览器 UA 访问 /api/health' "$([ "$c" = 200 ] && echo 1 || echo 0)" "status=$c (期望 200)"

c=$(code -A "$UA" "$BASE_URL/robots.txt")
ok 'robots.txt 可访问' "$([ "$c" = 200 ] && echo 1 || echo 0)" "status=$c (期望 200)"

# 5. 禁止收录头
v=$(hdr "$BASE_URL/" 'X-Robots-Tag')
ok '全站 X-Robots-Tag: noimageindex' "$(printf '%s' "$v" | grep -qi 'noimageindex' && echo 1 || echo 0)" "${v:-缺失}"

v=$(hdr "$BASE_URL/" 'X-Content-Type-Options')
ok '全站 X-Content-Type-Options: nosniff' "$(printf '%s' "$v" | grep -qi 'nosniff' && echo 1 || echo 0)" "${v:-缺失}"

# 6. 图片接口不得带 CORS 通配（否则第三方站点可 canvas 取像素）
v=$(curl -sI --max-time 10 -A "$UA" "$BASE_URL/api/img/1?exp=1&u=1&s=abc" | tr -d '\r' | grep -i '^access-control-allow-origin' || true)
ok '图片接口无 Access-Control-Allow-Origin' "$([ -z "$v" ] && echo 1 || echo 0)" "${v:-none}"

# 7. 汇总
printf '\n合计 %d 项，通过 %d 项，失败 %d 项\n' $((pass + fail)) "$pass" "$fail"
if [ "$fail" -gt 0 ]; then
  printf '失败项：\n'
  for f in "${failed[@]}"; do printf -- '- %s\n' "$f"; done
  exit 1
fi
printf '冒烟通过。\n'
