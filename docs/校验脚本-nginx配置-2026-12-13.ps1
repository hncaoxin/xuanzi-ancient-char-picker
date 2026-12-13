# 校验 deploy/nginx.conf 的语法（本机无 docker 时用 nginx for Windows 做真实 nginx -t）
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File docs\校验脚本-nginx配置-2026-12-13.ps1
#   powershell -ExecutionPolicy Bypass -File docs\校验脚本-nginx配置-2026-12-13.ps1 -NginxExe D:\TEMP\nginx\nginx.exe
#
# 说明：
#   deploy/nginx.conf 是 docker 的 conf.d 片段（只含 map / limit_req_zone / server），
#   直接交给 nginx -t 会报 "no events section"，所以这里生成一个临时主配置包裹它。
#   upstream 里的主机名 `api` 只在 docker 网络内可解析，校验时临时替换为 127.0.0.1，
#   只影响 upstream 解析，不影响其它指令的语法校验。
param(
  [string]$NginxExe = 'D:\TEMP\nginx\nginx.exe',
  [string]$Conf = ''
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (-not $Conf) { $Conf = Join-Path $repo 'deploy\nginx.conf' }

if (-not (Test-Path $NginxExe)) { Write-Host "FAIL  找不到 nginx 可执行文件: $NginxExe" -ForegroundColor Red; exit 1 }
if (-not (Test-Path $Conf)) { Write-Host "FAIL  找不到配置文件: $Conf" -ForegroundColor Red; exit 1 }

$prefix = Join-Path $env:TEMP ('nginx-check-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $prefix -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $prefix 'logs') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $prefix 'temp') -Force | Out-Null

# 1) 片段预处理：docker 内主机名 -> 本机回环（仅校验用）
#    必须显式按 UTF-8 读取：Windows PowerShell 默认按 ANSI/GBK 解码，会把中文注释里的尾字节
#    和后续换行合并成"吞行"，导致 nginx 报 "directive server has no opening {"。
$snippet = [System.IO.File]::ReadAllText((Resolve-Path $Conf), [System.Text.UTF8Encoding]::new($false)) `
  -replace 'server\s+api:3000;', 'server 127.0.0.1:3000;'
$snippetPath = Join-Path $prefix 'snippet.conf'
# 必须写无 BOM 的 UTF-8：nginx 会把 BOM 当成指令名的一部分（unknown directive "﻿worker_processes"）
[System.IO.File]::WriteAllText($snippetPath, $snippet, [System.Text.UTF8Encoding]::new($false))

# 2) 生成主配置，把片段放进 http 上下文
$mainConf = Join-Path $prefix 'nginx.conf'
$includePath = $snippetPath -replace '\\', '/'
$main = @"
worker_processes  1;
error_log  logs/error.log warn;
pid        logs/nginx.pid;
events { worker_connections  64; }
http {
    access_log  off;
    client_body_temp_path temp/client_body;
    proxy_temp_path       temp/proxy;
    fastcgi_temp_path     temp/fastcgi;
    uwsgi_temp_path       temp/uwsgi;
    scgi_temp_path        temp/scgi;
    include $includePath;
}
"@
[System.IO.File]::WriteAllText($mainConf, $main, [System.Text.UTF8Encoding]::new($false))

Write-Host "== nginx -t (prefix=$prefix) ==" -ForegroundColor Cyan
# 用 Start-Process 重定向输出：nginx 把 "syntax is ok" 写到 stderr，
# 直接调用会让 PowerShell 把 stderr 当错误记录（配合 ErrorActionPreference=Stop 会中断脚本）。
$outFile = Join-Path $prefix 'logs\stdout.txt'
$errFile = Join-Path $prefix 'logs\stderr.txt'
$proc = Start-Process -FilePath $NginxExe `
  -ArgumentList @('-t', '-p', ($prefix -replace '\\', '/'), '-c', ($mainConf -replace '\\', '/')) `
  -Wait -PassThru -NoNewWindow -RedirectStandardOutput $outFile -RedirectStandardError $errFile
foreach ($f in @($outFile, $errFile)) {
  if (Test-Path $f) { Get-Content $f | Where-Object { $_.Trim() } | ForEach-Object { Write-Host $_ } }
}
$code = $proc.ExitCode
Write-Host ''
if ($code -eq 0) {
  Write-Host 'PASS  deploy/nginx.conf 语法校验通过（syntax is ok / test is successful）' -ForegroundColor Green
} else {
  Write-Host "FAIL  nginx -t 退出码 $code，见上方错误" -ForegroundColor Red
  Get-ChildItem (Join-Path $prefix 'logs') -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "-- $($_.Name) --"; Get-Content $_.FullName -Tail 20 }
}
exit $code
