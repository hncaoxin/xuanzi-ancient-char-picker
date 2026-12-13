# nginx 层端到端校验：用 nginx for Windows 起一个真实反代，验证 deploy/nginx.conf 的关键行为
#
# 覆盖：/images/ 403、/api/img 拒匿名、_img internal 不可外部访问、可疑/空 UA 403、
#       X-Accel-Redirect 真实出图（Node 零字节 + nginx 发文件）、noindex 头。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File docs\校验脚本-nginx端到端-2026-12-13.ps1
#   powershell -ExecutionPolicy Bypass -File docs\校验脚本-nginx端到端-2026-12-13.ps1 -KeepRunning
param(
  [string]$NginxExe = 'D:\TEMP\nginx\nginx.exe',
  [int]$NginxPort = 8088,
  [int]$ApiPort = 3001,
  [switch]$KeepRunning
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
$results = @()
function Check($name, $cond, $detail = '') {
  $script:results += [pscustomobject]@{ Name = $name; Ok = [bool]$cond; Detail = $detail }
  $tag = if ($cond) { 'PASS' } else { 'FAIL' }
  Write-Host ('{0}  {1}{2}' -f $tag, $name, $(if ($detail) { "  -> $detail" } else { '' }))
}

if (-not (Test-Path $NginxExe)) { Write-Host "FAIL 找不到 nginx: $NginxExe"; exit 1 }

$prefix = Join-Path $env:TEMP ('nginx-e2e-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $prefix, "$prefix\logs", "$prefix\temp" -Force | Out-Null
$repoFwd = $repo -replace '\\', '/'
$confFwd = "$repoFwd/deploy/nginx.conf"

# ---- 1. 生成适配本机的 nginx 配置（只改路径/端口/上游地址，其余指令原样保留）----
$conf = [System.IO.File]::ReadAllText($confFwd, [System.Text.UTF8Encoding]::new($false))
$conf = $conf -replace 'server\s+api:3000;', "server 127.0.0.1:$ApiPort;"
$conf = $conf -replace 'listen 80;', "listen $NginxPort;"
$conf = $conf -replace 'root /usr/share/nginx/html;', "root `"$repoFwd/web/dist`";"
$conf = $conf -replace 'alias /usr/share/nginx/html/images/;', "alias `"$repoFwd/images/`";"
if ($conf -notmatch 'mime\.types') {
  $mime = (Split-Path $NginxExe -Parent).Replace('\', '/')
  $conf = $conf -replace 'upstream pick_api', ("include `"$mime/conf/mime.types`";`n`nupstream pick_api")
}
$main = @"
worker_processes  1;
error_log  logs/error.log warn;
pid        logs/nginx.pid;
events { worker_connections  256; }
http {
    access_log  logs/access.log;
    client_body_temp_path temp/client_body;
    proxy_temp_path       temp/proxy;
    fastcgi_temp_path     temp/fastcgi;
    uwsgi_temp_path       temp/uwsgi;
    scgi_temp_path        temp/scgi;
$conf
}
"@
$mainConf = Join-Path $prefix 'nginx.conf'
[System.IO.File]::WriteAllText($mainConf, $main, [System.Text.UTF8Encoding]::new($false))

# ---- 2. 起 Node（IMG_ACCEL=1）与 nginx ----
$env:PORT = "$ApiPort"
$env:IMG_DIR = "$repo\images"
$env:IMG_ACCEL = '1'
$env:IMG_BURST = '600'
$env:IMG_SIGN_KEY = 'e2e-nginx-check-key'
$node = Start-Process -FilePath 'node' -ArgumentList 'src/index.js' -WorkingDirectory "$repo\server" -PassThru -NoNewWindow -RedirectStandardOutput "$prefix\logs\node.out" -RedirectStandardError "$prefix\logs\node.err"
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  try { $r = Invoke-WebRequest "http://127.0.0.1:$ApiPort/api/health" -UseBasicParsing -TimeoutSec 2 -UserAgent $UA; if ($r.StatusCode -eq 200) { $ready = $true; break } } catch { }
  Start-Sleep -Milliseconds 400
}
if (-not $ready) { Write-Host 'FAIL Node 未能启动'; Get-Content "$prefix\logs\node.err" -Tail 20; exit 1 }

$proc = Start-Process -FilePath $NginxExe -ArgumentList ("-p `"$($prefix -replace '\\', '/')`" -c `"$($mainConf -replace '\\', '/')`"") -PassThru -NoNewWindow -RedirectStandardOutput "$prefix\logs\ng.out" -RedirectStandardError "$prefix\logs\ng.err"
Start-Sleep -Milliseconds 1200
$base = "http://127.0.0.1:$NginxPort"
$api = "http://127.0.0.1:$ApiPort"

function Get-Status($url, $headers = @{}, $userAgent = $UA) {
  try {
    $p = @{ Uri = $url; UseBasicParsing = $true; TimeoutSec = 10; MaximumRedirection = 0 }
    if ($headers.Count) { $p.Headers = $headers }
    if ($userAgent) { $p.UserAgent = $userAgent } else { $p.UserAgent = '' }
    return (Invoke-WebRequest @p)
  } catch {
    return $_.Exception.Response
  }
}
function StatusOf($r) { if (-not $r) { return 0 } ; if ($r.StatusCode) { return [int]$r.StatusCode } ; if ($r.StatusCode.value__) { return [int]$r.StatusCode.value__ } ; return 0 }

try {
  # ---- 3. nginx 层断言 ----
  $r = Get-Status "$base/images/"
  Check '/images/ 被拒绝' ((StatusOf $r) -eq 403) "status=$(StatusOf $r)"

  $r = Get-Status "$base/images/%E4%B8%80-%E8%A1%8C-%E7%9A%87%E8%B1%A1-%E4%B8%89%E5%9B%BD%E5%90%B4-%E6%97%A0%E5%87%BA%E5%A4%84.png"
  Check '/images/<真实文件名> 被拒绝' ((StatusOf $r) -eq 403) "status=$(StatusOf $r)"

  $r = Get-Status "$base/api/img/1"
  Check '匿名 /api/img/1 被拒绝' ((StatusOf $r) -eq 403) "status=$(StatusOf $r)"

  $r = Get-Status "$base/api/img/1?exp=1&u=1&s=abc"
  Check '伪造签名被拒绝' ((StatusOf $r) -eq 403) "status=$(StatusOf $r)"

  $r = Get-Status "$base/_img/%E4%B8%80.png"
  Check '/_img/ internal 外部不可访问' ((StatusOf $r) -eq 404) "status=$(StatusOf $r)"

  $r = Get-Status "$base/robots.txt"
  Check '/robots.txt 可访问' ((StatusOf $r) -eq 200) "status=$(StatusOf $r)"

  $r = Get-Status "$base/api/health" @{} 'curl/8.0'
  Check '可疑 UA（curl）被拒绝' ((StatusOf $r) -eq 403) "status=$(StatusOf $r)"

  $r = Get-Status "$base/api/health" @{} 'python-requests/2.31.0'
  Check '可疑 UA（python-requests）被拒绝' ((StatusOf $r) -eq 403) "status=$(StatusOf $r)"

  $r = Get-Status "$base/api/health" @{} ''
  Check '空 UA 被拒绝' ((StatusOf $r) -eq 403) "status=$(StatusOf $r)"

  $r = Get-Status "$base/api/health"
  Check '浏览器 UA 正常放行' ((StatusOf $r) -eq 200) "status=$(StatusOf $r)"

  # ---- 4. X-Accel-Redirect 真实出图（经 nginx）----
  $nick = 'nge2e' + (Get-Random -Minimum 10000 -Maximum 99999)
  $meta = Invoke-RestMethod "$base/api/meta" -UserAgent $UA -TimeoutSec 10
  $body = @{ name = '反代实测'; nickname = $nick; password = 'test123456'; age = 30; user_type = $meta.userTypes[0] } | ConvertTo-Json
  # PS 5.1 默认按 ASCII 发送字符串正文，中文会变乱码 → 明确用 UTF-8 字节
  $reg = Invoke-WebRequest "$base/api/auth/register" -Method Post -ContentType 'application/json; charset=utf-8' -Body ([System.Text.Encoding]::UTF8.GetBytes($body)) -UserAgent $UA -UseBasicParsing -TimeoutSec 15 -SessionVariable sess
  $token = ($reg.Content | ConvertFrom-Json).token
  # PowerShell 会丢弃手工设置的 Cookie 头，用 WebSession 让注册下发的 pick_s 自动随后的请求带出
  $sessCookie = ($sess.Cookies.GetCookies($base) | Where-Object { $_.Name -eq 'pick_s' } | Select-Object -First 1)
  Check '注册经 nginx 反代成功且下发 cookie' ($token -and $sessCookie) $(if ($sessCookie) { 'pick_s=' + $sessCookie.Value.Substring(0, [Math]::Min(6, $sessCookie.Value.Length)) } else { 'no pick_s' })

  $task = Invoke-RestMethod "$base/api/task/next" -Headers @{ Authorization = "Bearer $token" } -WebSession $sess -UserAgent $UA -TimeoutSec 15
  $imgUrl = $task.images[0].url
  Check '接口返回签名 URL' ($imgUrl -match '^/api/img/\d+\?exp=\d+&u=\d+&s=') $imgUrl

  $img = Invoke-WebRequest ($base + $imgUrl) -WebSession $sess -UserAgent $UA -UseBasicParsing -TimeoutSec 15
  $bytes = $img.RawContentLength
  Check '经 nginx 正常取图（X-Accel-Redirect 生效）' ($img.StatusCode -eq 200 -and $bytes -gt 100) "status=$($img.StatusCode) bytes=$bytes type=$($img.Headers['Content-Type'])"
  Check '图片响应带 noimageindex' ("$($img.Headers['X-Robots-Tag'])" -match 'noimageindex') "$($img.Headers['X-Robots-Tag'])"
  Check '图片响应为私有短缓存' ("$($img.Headers['Cache-Control'])" -match 'private') "$($img.Headers['Cache-Control'])"

  $imgNoCookie = Get-Status ($base + $imgUrl)
  Check '无 cookie 经 nginx 取图被拒绝' ((StatusOf $imgNoCookie) -eq 403) "status=$(StatusOf $imgNoCookie)"
} finally {
  if (-not $KeepRunning) {
    if ($proc -and -not $proc.HasExited) { & $NginxExe -p ("`"$($prefix -replace '\\', '/')`"") -c ("`"$($mainConf -replace '\\', '/')`"") -s quit 2>$null; Start-Sleep -Milliseconds 500; try { $proc.Kill() } catch {} }
    if ($node -and -not $node.HasExited) { try { $node.Kill() } catch {} }
  } else {
    Write-Host ''
    Write-Host "nginx/Node 已保留运行：base=$base  node=$api  prefix=$prefix" -ForegroundColor Yellow
    Write-Host "停止： & '$NginxExe' -p `"$($prefix -replace '\\','/')`" -c `"$($mainConf -replace '\\','/')`" -s quit ; Stop-Process -Id $($node.Id)"
  }
}

$failed = $results | Where-Object { -not $_.Ok }
Write-Host ''
Write-Host ("合计 {0} 项，通过 {1} 项，失败 {2} 项" -f $results.Count, ($results.Count - $failed.Count), $failed.Count)
if ($failed.Count) { $failed | ForEach-Object { Write-Host ("- " + $_.Name + " " + $_.Detail) }; exit 1 }
exit 0
