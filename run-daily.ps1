# 每日自动打卡包装脚本：补登录 -> 随机延迟 -> 下棋 -> 失败重试
# 每天 13:00 / 16:00 / 19:00 三个触发点，每次进来先看今天是否已完成：
#   已完成 -> 直接退出 0（后面的触发点不会重复下棋）
#   未完成 -> 随机等 0-120 分钟后尝试（同一天最多三轮）
#   powershell -NoProfile -ExecutionPolicy Bypass -File run-daily.ps1
# 测试时加 -NoDelay，跳过随机等待。
# 退出码：0 成功/今天已完成；20 熔断/风控；3 补登录失败（需要 DSH 接管或人工）；1 其它失败
param(
  [switch]$NoDelay,
  [int]$DelayMaxMinutes = 120,
  [int]$Retries = 3
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$stateDir = Join-Path $root 'state'
New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
$log = Join-Path $logDir 'scheduler.log'

function Say([string]$m) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
  $line | Tee-Object -FilePath $log -Append | Out-Null
  Write-Host $line
}

$node = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path $node)) { $node = (Get-Command node -ErrorAction SilentlyContinue).Source }
if (-not $node) { Say '找不到 node.exe，请确认 Node.js 已安装'; exit 2 }

$today = Get-Date -Format 'yyyy-MM-dd'
$marker = Join-Path $stateDir 'last-run.json'
if (Test-Path $marker) {
  try {
    $m = Get-Content $marker -Raw | ConvertFrom-Json
    if ($m.date -eq $today) { Say "今天（$today）已经打过卡（$($m.result)），跳过"; exit 0 }
  } catch {}
}

# ---- 互斥锁：避免两个触发点 / DSH 兜底同时操作同一个 Chrome profile ----
$lockFile = Join-Path $stateDir 'run.lock'
if (Test-Path $lockFile) {
  $lockTxt = Get-Content $lockFile -Raw
  $lockPid = 0
  if ($lockTxt -match 'pid=(\d+)') { $lockPid = [int]$Matches[1] }
  $ageMin = ((Get-Date) - (Get-Item $lockFile).LastWriteTime).TotalMinutes
  $alive = $false
  if ($lockPid -gt 0) { $alive = [bool](Get-Process -Id $lockPid -ErrorAction SilentlyContinue) }
  if ($alive -and $ageMin -lt 360) {
    Say ("另一个打卡实例正在运行（pid $lockPid，{0:N0} 分钟前开始），本次跳过" -f $ageMin)
    exit 0
  }
  Say '发现陈旧锁（进程已退出），清理后继续'
  Remove-Item $lockFile -Force -ErrorAction SilentlyContinue
}
Set-Content -Path $lockFile -Value ("{0} pid={1}" -f (Get-Date -Format 's'), $PID) -Encoding ascii

try {
  # ---- 凭据：Windows DPAPI 加密的密码，只有当前用户能解 ----
  $acctFile = Join-Path $stateDir 'account.json'
  if (Test-Path $acctFile) {
    try { $env:DUO_USER = (Get-Content $acctFile -Raw | ConvertFrom-Json).username } catch {}
  }
  $credFile = Join-Path $stateDir 'credential.dat'
  if (Test-Path $credFile) {
    try {
      $sec = ConvertTo-SecureString ((Get-Content $credFile -Raw).Trim())
      $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
      try { $env:DUO_PW = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
      finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    } catch {
      Say "凭据解密失败（换了 Windows 用户或文件损坏）：$($_.Exception.Message)"
    }
  } else {
    Say '没有 state\credential.dat，无法自动补登录'
  }

  if (-not $NoDelay) {
    $delay = Get-Random -Minimum 0 -Maximum ([Math]::Max(2, $DelayMaxMinutes))
    Say "随机等待 $delay 分钟后开始（让每天的时间点不固定）"
    Start-Sleep -Minutes $delay
  }

  # ---- 第一步：检查登录态，过期就补登录 ----
  Say '=== 检查登录态 ==='
  & $node .\ensure-login.mjs 2>&1 | Tee-Object -FilePath $log -Append | Out-Null
  $loginCode = $LASTEXITCODE
  Say "ensure-login.mjs 退出码：$loginCode"
  if ($loginCode -ne 0) {
    $why = switch ($loginCode) {
      3 { '登录时遇到验证码/风控' }
      2 { '用户名/密码登录失败' }
      default { '登录检查异常' }
    }
    Say "自动补登录失败（$why），本轮不打卡，等下一个时间点或 DSH 接管"
    exit 3
  }

  # ---- 第二步：下棋 ----
  for ($i = 1; $i -le $Retries; $i++) {
    Say "=== 第 $i/$Retries 次尝试 ==="
    & $node .\chess-daily.mjs --force 2>&1 | Tee-Object -FilePath $log -Append | Out-Null
    $code = $LASTEXITCODE
    Say "chess-daily.mjs 退出码：$code"
    switch ($code) {
      0  {
        Say '打卡成功'
        Remove-Item (Join-Path $stateDir 'login-failed.json') -ErrorAction SilentlyContinue
        exit 0
      }
      20 { Say '遇到验证码/风控熔断，今天不再重试（见 state\blocked.json 与 logs\blocked-*.png）'; exit 20 }
      2  { Say '下棋前发现掉登录（ensure-login 之后又失效了），先不重试'; exit 3 }
    }
    if ($i -lt $Retries) {
      $waitMin = 3 * $i
      Say "失败，${waitMin} 分钟后再试"
      Start-Sleep -Minutes $waitMin
    }
  }
  Say '全部尝试都失败，等下一个时间点再试'
  exit 1
} finally {
  Remove-Item $lockFile -Force -ErrorAction SilentlyContinue
}
