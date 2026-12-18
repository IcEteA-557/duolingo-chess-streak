# 多邻国国际象棋 · 每日自动打卡

> 在 Windows 电脑上，用真实的 Google Chrome 每天自动和多邻国棋课里的奥斯卡（Oscar）下一局国际象棋，用这一局的 XP 保住每日连胜。
> 全程界面操作（真实鼠标按住拖拽落子）+ 拟人节奏，不调用落子接口、不把数据传到任何第三方；登录态和密码只留在本机。

> [!WARNING]
> **风险声明**
> - 自动化操作违反 Duolingo 服务条款，可能导致被风控、限制或封号；本项目只用于个人学习与自动化技术交流，使用后果自负。本项目与 Duolingo 没有任何关联，也未获其授权。
> - 默认策略是**一天最多一局、只打 bot（Oscar）、不碰真人 PvP、不并发多开**。请不要加量。
> - 多邻国服务端会对每步棋做评估，机器节奏本身可能被识别。本工具做了随机思考时间、限强引擎和少量故意走错，但**不能保证账号安全**。

功能一句话总结：**四个随机时间窗调度 + 真实 Chrome 下棋 + 自动补登录 + 只读体检 + 可选 PushPlus 通知**。

---

## 环境要求

- Windows 10 / 11（PowerShell 5.1 可用）
- Node.js ≥ 20（开发环境用 v24）
- 已安装 **Google Chrome**（脚本用 `channel: 'chrome'`，不需要 `npx playwright install`）
- 一个已注册的多邻国账号，已开通**国际象棋课程**（脚本会切到 `CHESS_CH`）
- 首次人工登录时需要你能在浏览器里登录多邻国

依赖只有 [Playwright](https://playwright.dev/)（`npm install` 即可）。

---

## 快速开始

```powershell
git clone https://github.com/<your-name>/duolingo-chess-streak.git
cd duolingo-chess-streak
npm install

# 1) 人工登录一次：弹出真实 Chrome，登录完成后脚本自动退出，登录态写入 profile/
node login.mjs

# 2) 试一下能不能进对局（只打印局面、不落子；会开一局，谨慎使用）
node chess-daily.mjs --dry

# 3) 正式下一局（今天已经跑过会直接退出；--force 忽略当天标记）
node chess-daily.mjs --force
```

> `profile/`、`state/`、`logs/` 都是运行时生成的，已被 `.gitignore` 忽略，**不要提交或外传**（`profile/` 里就是登录 cookie）。

---

## 自动补登录（可选）

登录态过期时，可以让脚本用账号密码自动补登录。密码用 **Windows DPAPI** 加密保存在本机，只有**当前 Windows 用户 + 这台机器**能解密：

```powershell
New-Item -ItemType Directory -Force -Path state | Out-Null

# 登录用的邮箱或用户名
'{"username":"你的多邻国邮箱或用户名"}' | Set-Content state\account.json -Encoding utf8

# 密码：用 DPAPI 加密后只保存密文
$s = ConvertTo-SecureString -String '你的密码' -AsPlainText -Force
ConvertFrom-SecureString $s | Set-Content state\credential.dat -Encoding ascii
```

之后手动测试一次：

```powershell
$env:DUO_USER = (Get-Content state\account.json -Raw | ConvertFrom-Json).username
$sec = ConvertTo-SecureString ((Get-Content state\credential.dat -Raw).Trim())
$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
$env:DUO_PW = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b)
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b)
node ensure-login.mjs --headed
```

`ensure-login.mjs` 的行为：

- 已经登录 → 退出码 0
- 登录态失效 → 用 `DUO_USER` / `DUO_PW` 自动登录：**先无头**；如果无头被 reCAPTCHA 拒绝，会自动换成**有窗口**模式重试一次（窗口只存在十几秒）
- `--headed` 可强制从一开始就有窗口
- 失败会写 `state/login-failed.json` 和 `logs/login-*.png`；遇到验证码/风控退出码 3，需要人工处理

> 实测：同一组正确凭据在无头 Chrome 里会被登录接口返回 401「用户名或密码错误」（请求带 reCAPTCHA Enterprise 的 signal），在有窗口的 Chrome 里可以成功。所以有窗口重试是必要的。

---

## 计划任务（四个随机时间窗）

Windows 计划任务的触发器本身不支持随机时间，所以采用两段式：

1. 主任务 `Duolingo-Chess-Daily` 在每天 **09:00 / 13:00 / 16:00 / 19:00** 四个触发点启动，只做一件事：执行 `pick-time.ps1`。
2. `pick-time.ps1` 判断今天是否已打卡、是否已有实例在跑；否则按“当前时刻落在哪个窗口”算出窗口结束时间，在剩余分钟里随机挑一个整分，注册**一次性任务** `Duolingo-Chess-RunAt`，到点执行 `run-daily.ps1 -NoDelay`。

实际开跑会落在四个窗口内：

| 窗口 | 触发器 |
| --- | --- |
| 09:00 – 12:00 | 09:00 |
| 13:00 – 15:00 | 13:00 |
| 16:00 – 18:00 | 16:00 |
| 19:00 – 21:00 | 19:00 |

`pick-time.ps1` 按“当前时刻”取窗口，所以机器休眠错过窗口、任务被 `StartWhenAvailable` 延迟补跑时，会自动落到窗口内（或立刻执行），不会把随机等待排到窗口外。

### 注册计划任务

把下面 `$root` 改成你的项目目录，在 PowerShell 里执行：

```powershell
$root = 'C:\path\to\duolingo-chess-streak'

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}\pick-time.ps1"' -f $root) `
    -WorkingDirectory $root
$triggers = 9, 13, 16, 19 | ForEach-Object { New-ScheduledTaskTrigger -Daily -At ('{0:00}:00' -f $_) }
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Hours 4) `
    -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId ("{0}\{1}" -f $env:USERDOMAIN, $env:USERNAME) `
    -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName 'Duolingo-Chess-Daily' -Action $action -Trigger $triggers `
    -Settings $settings -Principal $principal -Force
```

> 需要交互式登录（`LogonType Interactive`）：脚本要打开真实 Chrome 窗口、读当前用户的 DPAPI 凭据，所以**用户必须处于已登录桌面状态**。

### 查看 / 立刻跑 / 删除

```powershell
Get-ScheduledTaskInfo -TaskName Duolingo-Chess-Daily
Start-ScheduledTask -TaskName Duolingo-Chess-Daily          # 立刻触发一次调度（窗口内随机）
powershell -NoProfile -ExecutionPolicy Bypass -File .\run-daily.ps1 -NoDelay  # 立刻直接打卡（跳过随机延迟）
Unregister-ScheduledTask -TaskName Duolingo-Chess-Daily -Confirm:$false
Unregister-ScheduledTask -TaskName Duolingo-Chess-RunAt -ErrorAction SilentlyContinue
```

### run-daily.ps1 做了什么

1. 读取 `state/last-run.json`：今天已经打卡 → 直接退出 0
2. 用 `state/run.lock` 做互斥，避免并发操作同一个 Chrome profile
3. 读取 `state/account.json` 和 DPAPI 加密的 `state/credential.dat`，通过环境变量 `DUO_USER` / `DUO_PW` 交给 `ensure-login.mjs`
4. `ensure-login.mjs` 检查 / 补登录（失败退出 3）
5. `chess-daily.mjs --force` 下棋，失败按 3 / 6 分钟退避，最多重试 3 次
6. `chess-daily.mjs` 退出码 20（验证码/风控熔断）时不重试，当天停止

参数：`-NoDelay` 跳过随机延迟；`-DelayMaxMinutes` 默认 120；`-Retries` 默认 3。

---

## 体检（health-check，只读）

`health-check.mjs` 只读检查整条链路，不开对局、不登录、不改数据：

```powershell
node health-check.mjs              # 完整报告（会开一次无头 Chrome 查页面）
node health-check.mjs --brief      # 短报告，适合推送
node health-check.mjs --weekly     # 附带近 7 天汇总
node health-check.mjs --no-browser # 只查本机状态，不访问网络

powershell -NoProfile -ExecutionPolicy Bypass -File .\health-check.ps1 -Brief        # PowerShell 包装
powershell -NoProfile -ExecutionPolicy Bypass -File .\health-check.ps1 -Auto -Brief  # 供外部定时自检调用
```

检查内容：登录态（jwt / 401）、账号或 uid 是否被换、验证码、账号受限提示、邮箱验证要求、当前课程、棋课入口是否还在、登录页是否改版、429 / Cloudflare / 维护页、本机时钟偏差、今日打卡与 XP 增量、熔断与补登录失败标记、陈旧锁、调度日志过期/报错、计划任务状态/触发器/上次退出码、关键文件缺失、PushPlus token 是否存在。

`-Auto` 模式：整点只查本机；在 12:40 / 18:40 / 21:40 之后当天第一次调用时跑完整页面检查，用 `state/health-full-YYYY-MM-DD-{noon,evening,late}.marker` 去重。打卡进行中（profile 被占用）会自动跳过页面检查并标为提示，不会抢 profile。

结果落盘：`state/health-latest.json`、`state/health-history.jsonl`。
退出码：`0` 正常 / `1` 有警告 / `2` 有告警 / `3` 体检本身失败。

---

## 通知（PushPlus，可选）

`notify.ps1` 通过 [PushPlus](https://www.pushplus.plus/) 发送微信 / QQ 通知：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\notify.ps1 `
    -Title "❌ 多邻国打卡失败" -Content "失败步骤 / 退出码 / 日志末尾…"
```

- token 文件默认在 `%USERPROFILE%\.duolingo-chess\pushplus-token.txt`，也可以用环境变量 `PUSHPLUS_TOKEN_FILE` 指定；`-TokenPath` 可直接传路径
- 默认双通道 `wechat,qq`，可用 `-Channels qq` 只发一个渠道
- 退出码：`0` 至少一个通道成功 / `1` 全部通道失败 / `2` token 文件缺失或为空
- 日志写入 `logs/notify.log`

`health-check.mjs` 会按同样的规则检查 token 文件是否存在；`run-daily.ps1` 本身不主动推送，失败由外部定时任务或你自己决定是否调用 `notify.ps1`。

---

## 每日流程

1. 用 `profile/` 里的登录态启动真实 Chrome（系统 Chrome，headful）
2. 把当前课程切到国际象棋：`PATCH /2017-06-30/users/{uid}?fields=currentCourseId`
3. 打开 `/learn`，关掉问卷/浮层，点 `[data-test="chess-match-button-oscar"]` → `[data-test="chess-match-play-button"]`（“挑战奥斯卡 +30 经验”）
4. 确认是 bot 局（`match.id` 以 `bot|` 开头且页面出现 Oscar/奥斯卡），否则立即停止、不落子
5. 每步：从 canvas fiber 读实时 FEN → 用 `js-chess-engine`（level 2、随机性 35 厘兵、7% 概率随机合法着）出着 → 随机“思考”约 2.6–18 秒（5% 秒下、7% 长考 20–45 秒）→ 鼠标拖拽落子 → 等服务器确认局面变化
6. 结束后点“继续”收尾，对比 XP 与连胜，写 `state/last-run.json` 和当天日志

---

## 目录结构

```
browser.mjs         Chrome 启动参数、jwt 读取、弹窗关闭、读取账号 / 切换课程
login.mjs           一次性人工登录（游客 JWT 不算登录，username 非空才算）
ensure-login.mjs    检查登录态；失效时用用户名+密码自动补登录（无头失败自动换有窗口）
discover.mjs        只读探针：截图 + 页面按钮/接口清单（改版后用来找新选择器）
chess-page.js       注入页面的棋盘几何 / 实时 FEN / 走子计划（window.__dq）
chess-daily.mjs     每日一局主程序
run-daily.ps1       打卡包装：当天标记 + 互斥锁 + 补登录 + 下棋重试
pick-time.ps1       随机时间调度：由四个触发器调用，注册一次性任务 Duolingo-Chess-RunAt
notify.ps1          PushPlus 通知（微信 / QQ 双通道）
health-check.mjs    只读体检（本机状态 + 页面检查）
health-check.ps1    体检的 PowerShell 包装（计划任务 / 外部自检调用）
duke/scripts/       内嵌的 js-chess-engine.js（MIT），供页面内走子引擎使用
```

运行时生成（已被 `.gitignore` 忽略）：

```
profile/            登录态（Chrome 配置目录，别提交、别外传）
state/              last-run.json / blocked.json / login-failed.json / run.lock
                    account.json（登录用账号）/ credential.dat（DPAPI 加密密码）
                    health-latest.json / health-history.jsonl / health-full-*.marker
logs/               每日日志、失败截图、scheduler.log、notify.log
```

---

## 退出码

`chess-daily.mjs`：

| 码 | 含义 |
| --- | --- |
| 0 | 完成（或今天已跑过 / `--dry` 正常结束） |
| 2 | 没有登录态，先 `node login.mjs` |
| 3 | 没找到进入对局的可疑入口（看 `logs/no-entry-*.png`，可用 `--entry` 指定选择器） |
| 4 | 没能进入对局（看 `logs/no-match-*.png`） |
| 5 | 对局不是 Oscar / bot（疑似真人匹配，已停止） |
| 6 | 下完但 XP 没涨（可能不计分，看日志） |
| 20 | 熔断（验证码 / 风控），删除 `state/blocked.json` 并人工确认后再跑 |

`run-daily.ps1`：0 成功 / 今天已完成；3 补登录失败；20 熔断；1 其他失败。
`ensure-login.mjs`：0 已登录或补登录成功；2 用户名/密码失败；3 遇到验证码/风控。
`health-check.mjs`：0 正常；1 有警告；2 有告警；3 体检本身失败。

---

## 排障与踩过的坑

1. **落子必须是拖拽**：`mouse.move(起点)` → `down` → `move(终点, {steps: 12})` → `up`。点两下只会留下涟漪，棋不动。
2. **实时 FEN 在 canvas 的 React fiber 里**：challenge props 的 `match.boardFen` / `moveHistory` 是滞后的，只有 canvas fiber 的 `current` 是实时的。
3. **游客也有 `jwt_token`**：判断是否真登录要看 `/2017-06-30/users/{uid}` 的 `username` 是否非空。
4. **首次进棋课有问卷弹窗**（“你的国际象棋水平怎么样？”），不关闭会挡住按钮；用 `dismissModals` 处理。
5. **验证码检测只认可见的框**：页面常驻不可见的 reCAPTCHA / hCaptcha iframe，按“存在即熔断”会天天误报。
6. **棋盘几何**：棋盘 = canvas 内缩 9.75% 左 / 10% 上，宽 80%；格宽 = `0.8 * W / 8`；点击坐标按 `innerWidth / 1568` 缩放。
7. **`scrollIntoView` 不要用 `inline: 'center'`**：会把页面横向滚走导致坐标变负；用 `inline: 'nearest'` 并先判断是否已在视口。
8. **bot 局识别**：`match.id` 形如 `bot|1796909970|xi65wphd`；真人 PvP 不是这个前缀。
9. **无头登录会被拒**：正确密码也可能返回 401 + reCAPTCHA signal；`ensure-login.mjs` 会自动换有窗口重试。
10. **改版了怎么办**：跑 `node discover.mjs` 看页面按钮 `data-test` 和接口，再更新 `chess-daily.mjs` / `chess-page.js` 里的选择器。
11. **换机器 / 换 Windows 用户**：`credential.dat` 解不开，需要重新 `node login.mjs` 登录，并重新生成 `state/credential.dat`。

被限制 / 无法自动登录时：人工跑 `node login.mjs` 登一次，删掉 `state/login-failed.json`，再继续。

---

## 安全与隐私

- 仓库里**不包含**任何登录态、cookie、账号、密码；运行时生成的数据都在 `profile/`、`state/`、`logs/`，已被 `.gitignore` 忽略
- `state/credential.dat` 是 Windows DPAPI 加密的密文，仅当前 Windows 用户 + 本机可解；但**仍建议不要拷到不可信的地方**
- 所有操作都在本机进行，不经过任何第三方服务器（可选 PushPlus 通知除外，只发送你提供的通知内容）
- 公开仓库前建议跑一次 `git status` / `git log --stat` 确认没有把 `profile/`、`state/`、`logs/` 提交进去

---

## 许可与第三方

- 本项目代码：MIT，见 [LICENSE](LICENSE)
- 内嵌 `duke/scripts/js-chess-engine.js`：来自 [js-chess-engine](https://github.com/josefjadrny/js-chess-engine)，MIT
- `chess-page.js` 的棋盘几何与思路参考了 [nulljosh/duke](https://github.com/nulljosh/duke)（Apache-2.0）
- 通知使用 [PushPlus](https://www.pushplus.plus/)

三方许可全文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

本项目与 Duolingo 无关联；Duolingo、多邻国、Oscar 等名称/形象归其权利人所有。
