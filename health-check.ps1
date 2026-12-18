#Requires -Version 5.1
# health-check.ps1 —— 多邻国打卡链路体检的 PowerShell 包装（给计划任务 / 外部自检调用）。
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File health-check.ps1              # 完整报告（人看）
#   powershell -ExecutionPolicy Bypass -File health-check.ps1 -Brief       # 短报告（推送用）
#   powershell -ExecutionPolicy Bypass -File health-check.ps1 -Weekly      # 带近 7 天汇总
#   powershell -ExecutionPolicy Bypass -File health-check.ps1 -NoBrowser   # 只查本机状态
#   powershell -ExecutionPolicy Bypass -File health-check.ps1 -Auto -Brief # 外部每小时自检调用：
#                                                                          #   整点只查本机；每天 12:40/18:40/21:40 后
#                                                                          #   第一次调用跑完整页面检查
#
# 退出码：0 正常 / 1 有警告 / 2 有告警 / 3 体检本身失败
[CmdletBinding()]
param(
    [switch]$Brief,
    [switch]$Weekly,
    [switch]$NoBrowser,
    [switch]$Auto
)

$ErrorActionPreference = 'Stop'
# 父子进程之间统一用 UTF-8，避免计划任务/GBK 控制台下中文乱码
try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch { }
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$node = "C:\Program Files\nodejs\node.exe"
if (-not (Test-Path -LiteralPath $node)) {
    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
}
if (-not $node) {
    Write-Output "【多邻国体检】❌ 找不到 node.exe，体检无法运行"
    exit 3
}

$useBrowser = -not $NoBrowser
$marker = $null
if ($Auto) {
    # 每天三个“完整模式”时间点；每个时间点当天只跑一次（用 marker 防止整点重复开浏览器）
    $slots = @(
        @{ Hour = 12; Minute = 40; Tag = 'noon' },
        @{ Hour = 18; Minute = 40; Tag = 'evening' },
        @{ Hour = 21; Minute = 40; Tag = 'late' }
    )
    $now = Get-Date
    $due = $null
    foreach ($s in $slots) {
        if ($now.Hour -gt $s.Hour -or ($now.Hour -eq $s.Hour -and $now.Minute -ge $s.Minute)) { $due = $s }
    }
    $useBrowser = $false
    if ($due) {
        $candidate = Join-Path $root ("state\health-full-" + $now.ToString('yyyy-MM-dd') + "-" + $due.Tag + ".marker")
        if (-not (Test-Path -LiteralPath $candidate)) {
            $useBrowser = $true
            $marker = $candidate
        }
    }
    if (-not $useBrowser) {
        # 整点没有完整检查任务时，只做本机检查
        $NoBrowser = $true
    }
}

$argsList = @((Join-Path $root 'health-check.mjs'))
if ($Brief) { $argsList += '--brief' }
if ($Weekly) { $argsList += '--weekly' }
if ($NoBrowser) { $argsList += '--no-browser' }

$out = & $node @argsList 2>&1
$code = $LASTEXITCODE
$out | ForEach-Object { $_ }

if ($marker -and $code -ne 3) {
    try { Set-Content -LiteralPath $marker -Value ((Get-Date).ToString('s')) -Encoding ascii } catch { }
}
exit $code
