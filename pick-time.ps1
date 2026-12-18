# 多邻国打卡的“随机时间”调度器。
# 由 Windows 计划任务 Duolingo-Chess-Daily 的四个每日触发器（09:00 / 13:00 / 16:00 / 19:00）调用：
#   窗口：09:00–12:00 / 13:00–15:00 / 16:00–18:00 / 19:00–21:00
#   1. 今天已打卡 -> 直接退出
#   2. 已有实例在跑 -> 直接退出
#   3. 否则在本窗口剩余时间里挑一个随机整分，注册一次性任务 Duolingo-Chess-RunAt 去跑 run-daily.ps1 -NoDelay
# 窗口末尾按“当前时刻”判断：触发器被 StartWhenAvailable 延迟补跑、或某个窗口已经过去时，
# 会自动落到下一个窗口（或立刻执行），不会把随机等待排到窗口外。
param(
    [switch]$DryRun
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

# 当前时刻所在的打卡窗口的结束时间
function Get-WindowEnd([datetime]$now) {
    $d = $now.Date
    if ($now.Hour -lt 12) { return $d.AddHours(12) }   # 09:00–12:00
    if ($now.Hour -lt 15) { return $d.AddHours(15) }   # 13:00–15:00
    if ($now.Hour -lt 18) { return $d.AddHours(18) }   # 16:00–18:00
    return $d.AddHours(21)                              # 19:00–21:00
}

$today = Get-Date -Format 'yyyy-MM-dd'
$marker = Join-Path $stateDir 'last-run.json'
if (Test-Path $marker) {
    try {
        $m = Get-Content $marker -Raw | ConvertFrom-Json
        if ($m.date -eq $today) {
            Say "今天（$today）已经打过卡（$($m.result)），本次调度跳过"
            exit 0
        }
    } catch { }
}

# 已有实例在跑（例如上一个窗口安排的一次性任务还没结束）
$lockFile = Join-Path $stateDir 'run.lock'
if (Test-Path $lockFile) {
    $lockTxt = Get-Content $lockFile -Raw
    $lockPid = 0
    if ($lockTxt -match 'pid=(\d+)') { $lockPid = [int]$Matches[1] }
    $ageMin = ((Get-Date) - (Get-Item $lockFile).LastWriteTime).TotalMinutes
    if ($lockPid -gt 0 -and (Get-Process -Id $lockPid -ErrorAction SilentlyContinue) -and $ageMin -lt 90) {
        Say ("另一个打卡实例正在运行（pid $lockPid），本次调度跳过")
        exit 0
    }
}

$now = Get-Date
$windowEnd = Get-WindowEnd $now
$remaining = [int][Math]::Floor(($windowEnd - $now).TotalMinutes)
if ($remaining -lt 1) {
    $delay = 1
    $windowEnd = $now.AddMinutes(1)
} else {
    $delay = Get-Random -Minimum 1 -Maximum ($remaining + 1)
}
$runAt = (Get-Date).AddMinutes($delay)
$runAt = $runAt.AddSeconds(-$runAt.Second).AddMilliseconds(-$runAt.Millisecond)
$shotName = 'Duolingo-Chess-RunAt'
$runner = Join-Path $root 'run-daily.ps1'

if ($DryRun) {
    Say ("[DryRun] 当前 {0}，窗口结束 {1}，剩余 {2} 分钟，将随机在 {3} 执行" -f $now.ToString('HH:mm:ss'), $windowEnd.ToString('HH:mm'), $remaining, $runAt.ToString('HH:mm'))
    exit 0
}

try {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' `
        -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -NoDelay' -f $runner) `
        -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -Once -At $runAt
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable `
        -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
        -MultipleInstances IgnoreNew `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    $principal = New-ScheduledTaskPrincipal -UserId ("{0}\{1}" -f $env:USERDOMAIN, $env:USERNAME) `
        -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $shotName -Action $action -Trigger $trigger `
        -Settings $settings -Principal $principal -Force | Out-Null
    Say ("本次触发 {0}，窗口到 {1}，已安排 {2} 在 {3} 执行（延迟 {4} 分钟）" -f (Get-Date -Format 'HH:mm:ss'), $windowEnd.ToString('HH:mm'), $shotName, $runAt.ToString('HH:mm'), $delay)
    exit 0
} catch {
    Say "注册一次性任务失败：$($_.Exception.Message)"
    exit 1
}
