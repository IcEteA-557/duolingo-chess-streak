[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Title,

    [Parameter(Mandatory = $true)]
    [string]$Content,

    [string[]]$Channels = @('wechat', 'qq'),

    [string]$TokenPath = '',

    [string]$LogPath = ''
)

# 多邻国打卡的独立通知脚本：走 PushPlus（微信 / QQ 双通道）。
# 不依赖微信客服消息通道：它受 24 小时互动窗口和条数限流影响，主动推送不可靠。

$ErrorActionPreference = 'Stop'

# 默认 token 文件：优先环境变量 PUSHPLUS_TOKEN_FILE，否则 %USERPROFILE%\.duolingo-chess\pushplus-token.txt
if ([string]::IsNullOrWhiteSpace($TokenPath)) {
    if ($env:PUSHPLUS_TOKEN_FILE) {
        $TokenPath = $env:PUSHPLUS_TOKEN_FILE
    } else {
        $TokenPath = Join-Path $env:USERPROFILE '.duolingo-chess\pushplus-token.txt'
    }
}

if ([string]::IsNullOrWhiteSpace($LogPath)) {
    $LogPath = Join-Path $PSScriptRoot 'logs\notify.log'
}
$logDir = Split-Path -Parent $LogPath
if (-not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}

function Write-NotifyLog {
    param([string]$Line)
    try {
        $stamp = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
        Add-Content -LiteralPath $LogPath -Value ("$stamp $Line") -Encoding utf8
    } catch { }
}

$apiUrl = 'https://www.pushplus.plus/send'

if (-not (Test-Path -LiteralPath $TokenPath)) {
    Write-NotifyLog "ERROR token missing: $TokenPath"
    Write-Error "PushPlus token 文件不存在：$TokenPath"
    exit 2
}
$token = (Get-Content -LiteralPath $TokenPath -Raw).Trim()
if ([string]::IsNullOrWhiteSpace($token)) {
    Write-NotifyLog 'ERROR token empty'
    Write-Error "PushPlus token 文件为空：$TokenPath"
    exit 2
}

# PushPlus 正文有长度上限，超长截断，保留末尾（日志尾部通常更有用）
$maxLen = 1800
if ($Content.Length -gt $maxLen) {
    $Content = '…' + $Content.Substring($Content.Length - $maxLen)
}

function Send-PushPlus {
    param([string]$Channel, [string]$Title, [string]$Body)
    $payload = @{
        token    = $token
        title    = $Title
        content  = $Body
        template = 'txt'
        channel  = $Channel
    } | ConvertTo-Json -Compress -Depth 4

    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
        $resp = Invoke-RestMethod -Uri $apiUrl -Method Post `
            -ContentType 'application/json; charset=utf-8' -Body $bytes -TimeoutSec 25
        $code = [int]$resp.code
        if ($code -eq 200) {
            Write-NotifyLog "OK channel=$Channel shortCode=$($resp.data) title=$Title"
            return $true
        }
        Write-NotifyLog "ERROR channel=$Channel code=$code msg=$($resp.msg)"
        return $false
    } catch {
        Write-NotifyLog "ERROR channel=$Channel exception=$($_.Exception.Message)"
        return $false
    }
}

$success = 0
foreach ($ch in $Channels) {
    if (Send-PushPlus -Channel $ch -Title $Title -Body $Content) { $success++ }
}

if ($success -eq 0) {
    "PUSH_FAIL channels=$($Channels -join ',')"
    exit 1
}
"PUSH_OK channels=$($Channels -join ',') success=$success/$($Channels.Count)"
exit 0
