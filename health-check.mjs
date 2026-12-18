// health-check.mjs —— 多邻国打卡链路的只读体检。
//
// 用法：
//   node health-check.mjs                    # 完整体检 + 落盘 state\health-latest.json
//   node health-check.mjs --brief            # 只打印适合推送的短文本
//   node health-check.mjs --weekly           # 附带近 7 天汇总
//   node health-check.mjs --no-browser       # 跳过页面检查（只查本机状态）
//   node health-check.mjs --json <路径>      # 指定 JSON 输出路径
//
// 退出码：0 正常 / 1 有警告 / 2 有告警 / 3 体检本身失败
// 原则：只读。不登录、不下棋、不修任何东西；发现异常只记录。
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const STATE = path.join(ROOT, 'state');
const LOGS = path.join(ROOT, 'logs');
const PROFILE = process.env.DUO_PROFILE || path.join(ROOT, 'profile');
const HISTORY = path.join(STATE, 'health-history.jsonl');
const TASK_NAME = 'Duolingo-Chess-Daily';
const ACCOUNT = readJson(path.join(STATE, 'account.json')) || {};

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const has = (name) => argv.includes(name);

const NOW = new Date();
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hms = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const TODAY = ymd(NOW);
const JSON_OUT = path.resolve(arg('--json', path.join(STATE, 'health-latest.json')));

const checks = [];
const add = (id, level, title, detail = '') => checks.push({ id, level, title, detail });
const LEVEL = { ok: 0, info: 1, warn: 2, alert: 3, error: 4 };
const ICON = { ok: '✅', info: 'ℹ️', warn: '⚠️', alert: '❌', error: '💥' };

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}
function stat(p) {
  try { return fs.statSync(p); } catch { return null; }
}
function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// 判断是否已有 chrome 正用着我们的 profile（正在打卡时健康检查要跳过页面部分）
function profileInUse() {
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Select-Object -ExpandProperty CommandLine",
    ], { encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.toLowerCase().includes(PROFILE.toLowerCase());
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- 本机状态

function checkFiles() {
  const required = [
    ['profile', PROFILE, '登录态目录'],
    ['engine', path.join(ROOT, 'duke', 'scripts', 'js-chess-engine.js'), '象棋引擎'],
    ['run-daily', path.join(ROOT, 'run-daily.ps1'), '打卡包装脚本'],
    ['pick-time', path.join(ROOT, 'pick-time.ps1'), '随机时间调度脚本'],
    ['ensure-login', path.join(ROOT, 'ensure-login.mjs'), '自动补登录脚本'],
    ['chess-daily', path.join(ROOT, 'chess-daily.mjs'), '下棋主程序'],
  ];
  const missing = required.filter(([, p]) => !stat(p)).map(([, , label]) => label);
  if (missing.length) add('files', 'alert', '关键文件缺失', missing.join('、') + ' 不存在，打卡链路不完整');
  else add('files', 'ok', '关键文件齐全', 'profile、引擎、各脚本都在');

  const token = process.env.PUSHPLUS_TOKEN_FILE || path.join(process.env.USERPROFILE || '', '.duolingo-chess', 'pushplus-token.txt');
  add('notify-token', stat(token) ? 'ok' : 'warn', '推送 token', stat(token) ? 'PushPlus token 存在' : 'PushPlus token 文件不存在（可用 PUSHPLUS_TOKEN_FILE 指定），通知可能发不出去');
  add('notify-script', stat(path.join(ROOT, 'notify.ps1')) ? 'ok' : 'warn', '推送脚本', stat(path.join(ROOT, 'notify.ps1')) ? 'notify.ps1 存在' : 'notify.ps1 缺失');
}

function checkLastRun() {
  const lr = readJson(path.join(STATE, 'last-run.json'));
  if (!lr) {
    add('lastrun', 'warn', '没有任何打卡记录', 'state\\last-run.json 不存在');
    return;
  }
  if (lr.date !== TODAY) {
    const hour = NOW.getHours() + NOW.getMinutes() / 60;
    if (hour >= 21.5) add('lastrun', 'alert', '今天没有打卡', `最后一次是 ${lr.date}（${lr.result || '?'}），四个窗口都过了`);
    else if (hour >= 19) add('lastrun', 'warn', '今天还没打卡', `最后一次是 ${lr.date}，已到最后一个窗口`);
    else add('lastrun', 'info', '今天还没打卡', `最后一次是 ${lr.date}（${lr.result || '?'}），窗口还没走完`);
    return;
  }
  const gained = Number(lr.xpAfter || 0) - Number(lr.xpBefore || 0);
  if (lr.result === 'xp-gained' && gained >= 30) {
    add('lastrun', 'ok', '今日打卡完成', `${lr.result} · ${lr.moves || '?'} 手 · XP ${lr.xpBefore}→${lr.xpAfter}（+${gained}）`);
  } else {
    add('lastrun', 'warn', '今日打卡但经验未正常增长', `result=${lr.result} · XP ${lr.xpBefore}→${lr.xpAfter}（+${gained}）· ${lr.moves || '?'} 手`);
  }
}

function checkBlockedAndLogin() {
  const blocked = readJson(path.join(STATE, 'blocked.json'));
  if (blocked) add('blocked', 'alert', '有熔断记录', `验证码/风控熔断：${JSON.stringify(blocked).slice(0, 140)}；当天不会再自动跑`);
  else add('blocked', 'ok', '无熔断记录', '');

  const lf = readJson(path.join(STATE, 'login-failed.json'));
  if (lf && lf.date === TODAY) add('loginfailed', 'alert', '自动补登录失败', `今天 ${lf.at || ''} code=${lf.code}，需要人工登录一次`);
  else if (lf) add('loginfailed', 'info', '有历史登录失败记录', `发生在 ${lf.date}（非今天）`);
  else add('loginfailed', 'ok', '无登录失败记录', '');
}

function checkLock() {
  const lock = path.join(STATE, 'run.lock');
  const st = stat(lock);
  if (!st) { add('lock', 'ok', '无运行锁残留', ''); return; }
  const m = /pid=(\d+)/.exec(readText(lock));
  const pid = m ? Number(m[1]) : 0;
  const ageMin = (Date.now() - st.mtimeMs) / 60000;
  let alive = false;
  if (pid) { try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; } }
  if (alive && ageMin < 360) add('lock', 'info', '打卡正在进行', `pid=${pid}，已 ${ageMin.toFixed(0)} 分钟`);
  else add('lock', 'warn', '运行锁残留', `pid=${pid || '?'} 已不存在或超时（${ageMin.toFixed(0)} 分钟），下次运行会自动清理`);
}

function checkScheduler() {
  const log = path.join(LOGS, 'scheduler.log');
  const st = stat(log);
  if (!st) { add('scheduler', 'warn', '没有调度日志', 'logs\\scheduler.log 不存在'); return; }
  const ageH = (Date.now() - st.mtimeMs) / 3600000;
  if (ageH > 48) add('scheduler', 'alert', '调度日志长期没更新', `最后一条在 ${ageH.toFixed(0)} 小时前，计划任务可能没在跑`);
  else if (ageH > 26) add('scheduler', 'warn', '调度日志超过一天没更新', `最后一条在 ${ageH.toFixed(0)} 小时前`);
  else add('scheduler', 'ok', '调度日志在更新', `最后一条在 ${ageH.toFixed(1)} 小时前`);

  const lines = readText(log).split(/\r?\n/).filter(Boolean);
  const recent = lines.filter((l) => {
    const t = Date.parse(l.slice(1, 20).replace(' ', 'T'));
    return Number.isFinite(t) && Date.now() - t < 24 * 3600 * 1000;
  });
  const bad = recent.filter((l) => /失败|熔断|退出码：[1-9]|全部尝试都失败|都未能成功/.test(l));
  if (bad.length) add('scheduler-errors', 'warn', '最近 24 小时有失败记录', bad.slice(-3).join(' ｜ '));
  else add('scheduler-errors', 'ok', '最近 24 小时无失败记录', '');
}

function checkTodayLog() {
  const f = path.join(LOGS, `${TODAY}.log`);
  if (!stat(f)) { add('todaylog', 'info', '今天没有对局日志', '（今天还没打卡时属正常）'); return; }
  const txt = readText(f);
  if (/结束：本局|对局结束/.test(txt)) add('todaylog', 'ok', '今天有完整对局日志', '');
  else add('todaylog', 'warn', '今天对局日志不完整', '日志在，但没有“结束：本局”，可能中途失败');
}

// ---------------------------------------------------------------- 计划任务

function queryTask() {
  try {
    const ps = [
      `$ErrorActionPreference='Stop'`,
      `$t = Get-ScheduledTask -TaskName '${TASK_NAME}' -ErrorAction SilentlyContinue`,
      `if (-not $t) { @{ exists = $false } | ConvertTo-Json -Compress; exit 0 }`,
      `$i = Get-ScheduledTaskInfo -TaskName '${TASK_NAME}'`,
      `@{ exists = $true; state = "$($t.State)"; triggers = @($t.Triggers | ForEach-Object { $_.StartBoundary }); lastRun = "$($i.LastRunTime.ToString('s'))"; lastResult = $i.LastTaskResult; nextRun = "$($i.NextRunTime.ToString('s'))" } | ConvertTo-Json -Compress`,
    ].join('; ');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], {
      encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(out.trim());
  } catch (e) {
    return { exists: null, error: String(e.message || e).slice(0, 200) };
  }
}

function checkTask() {
  const t = queryTask();
  if (t.exists === null) { add('task', 'warn', '读不到计划任务', t.error || ''); return t; }
  if (!t.exists) { add('task', 'alert', '计划任务不存在', `${TASK_NAME} 被删或改名，不会自动触发`); return t; }

  if (t.state !== 'Ready') add('task', 'alert', '计划任务未启用', `状态=${t.state}（应为 Ready）`);
  else add('task', 'ok', '计划任务已启用', `状态=${t.state}`);

  const times = (t.triggers || []).map((s) => (String(s).match(/T(\d{2}:\d{2})/) || [])[1]).filter(Boolean);
  const expect = ['09:00', '13:00', '16:00', '19:00'];
  const missing = expect.filter((x) => !times.includes(x));
  if (missing.length) add('task-triggers', 'warn', '触发器不完整', `缺少 ${missing.join('、')}（实际 ${times.join('、') || '无'}）`);
  else add('task-triggers', 'ok', '触发器完整', times.join('、'));

  if (t.lastResult !== 0) add('task-result', 'warn', '计划任务上次退出码非 0', `LastResult=${t.lastResult}（0x${Number(t.lastResult).toString(16)}）· 上次 ${t.lastRun}`);
  else add('task-result', 'ok', '计划任务上次正常', `上次 ${t.lastRun}`);

  if (!t.nextRun || /^(0001|1999|1601)/.test(t.nextRun)) add('task-nextrun', 'warn', '没有下次运行时间', `nextRun=${t.nextRun}`);
  return t;
}

// ---------------------------------------------------------------- 页面检查

async function checkBrowser() {
  const result = { snapshot: null, skipped: false };
  if (profileInUse()) {
    add('browser', 'info', 'profile 正被占用', '有打卡进程正在用这个 profile，本轮跳过页面检查');
    result.skipped = true;
    return result;
  }
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(PROFILE, {
      channel: 'chrome',
      headless: true,
      viewport: { width: 1300, height: 900 },
      locale: 'zh-CN',
      args: ['--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled', '--window-size=1300,900'],
    });
  } catch (e) {
    const msg = String(e.message || e);
    if (profileInUse() || /ProcessSingleton|already in use|SingletonLock/i.test(msg)) {
      add('browser', 'info', 'profile 正被占用', '可能正好在打卡，跳过页面检查');
    } else {
      add('browser', 'warn', '浏览器启动失败', msg.slice(0, 180));
    }
    result.skipped = true;
    return result;
  }

  const page = ctx.pages()[0] || (await ctx.newPage());
  ctx.setDefaultTimeout(20000);
  const status429 = [];
  page.on('response', (r) => { if (r.status() === 429) status429.push(r.url()); });

  try {
    const resp = await page.goto('https://www.duolingo.com/learn', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(2500);
    const body = await page.evaluate(() => String(document.body?.innerText || '')).catch(() => '');

    if (status429.length) add('rate-limit', 'warn', '出现 429 限流', '多邻国在限流，可能触发了风控');
    if (/Just a moment|cf-chl|Checking your browser/i.test(body)) add('cloudflare', 'alert', '被安全网关拦截', '页面是 Cloudflare/人机验证页');
    if (/temporarily unavailable|维护|maintenance/i.test(body)) add('site-maintenance', 'warn', '可能遇到维护页', body.slice(0, 100).replace(/\s+/g, ' '));

    const cookies = await ctx.cookies('https://www.duolingo.com');
    const jwt = cookies.find((c) => c.name === 'jwt_token');
    let uid = null;
    if (jwt) {
      try {
        const p = JSON.parse(Buffer.from(jwt.value.split('.')[1], 'base64url').toString('utf8'));
        uid = p.user_id || p.sub;
      } catch {}
    }

    if (!uid) {
      add('login', 'alert', '本地没有 jwt', 'profile 里没有登录 cookie，需要人工登录');
    } else {
      const r = await page.evaluate(async (u) => {
        const res = await fetch(`/2017-06-30/users/${u}?fields=username,email,streak,totalXp,currentCourseId,has_password`);
        return { status: res.status, body: await res.json().catch(() => null) };
      }, uid).catch(() => ({ status: 0, body: null }));

      if (r.status !== 200 || !r.body || !r.body.username) {
        add('login', 'alert', '登录态失效', `用户接口返回 ${r.status}，没有 username，需要补登录`);
      } else {
        const b = r.body;
        result.snapshot = { uid: String(uid), username: b.username, email: b.email || '', streak: b.streak, xp: b.totalXp, courseId: b.currentCourseId };
        add('login', 'ok', '登录态正常', `${b.username} · 连胜 ${b.streak} · XP ${b.totalXp} · 课程 ${b.currentCourseId}`);
        if (ACCOUNT.handle && b.username !== ACCOUNT.handle) add('account-mismatch', 'alert', '登录的账号不对', `期望 ${ACCOUNT.handle}，实际 ${b.username}`);
        if (ACCOUNT.uid && String(uid) !== String(ACCOUNT.uid)) add('uid-mismatch', 'alert', '账号 uid 变了', `期望 ${ACCOUNT.uid}，实际 ${uid}`);
        if (b.currentCourseId && b.currentCourseId !== 'CHESS_CH') add('course', 'warn', '当前课程不是国际象棋', `currentCourseId=${b.currentCourseId}，打卡前会被切回`);
        else add('course', 'ok', '当前课程是国际象棋', 'CHESS_CH');
        if (typeof b.streak === 'number' && b.streak <= 0) add('streak-zero', 'alert', '连胜为 0', '可能被冻结或断签');
        if (ACCOUNT.username && b.email && String(b.email).toLowerCase() !== String(ACCOUNT.username).toLowerCase()) {
          add('email', 'info', '登录邮箱与记录不同', `接口=${b.email} · 记录=${ACCOUNT.username}`);
        }
        if (b.has_password === false) {
          add('password', 'warn', '账号没有密码', '自动补登录依赖密码，has_password=false 时掉线只能人工登录');
        }
      }
    }

    const jail = await page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 40 && r.height > 40 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.1;
      };
      const text = document.body.innerText || '';
      return {
        captcha: [...document.querySelectorAll('iframe[src*="hcaptcha"], iframe[src*="recaptcha"], iframe[src*="arkoselabs"]')].some(vis),
        restricted: /账号被(限制|停用|封禁)|已被停用|违反.{0,8}(条款|规则)|temporarily (suspended|disabled)|account (suspended|banned)/i.test(text),
        verify: /验证你的?(邮箱|手机)|确认你的?(邮箱|手机)|verify your email|confirm your email/i.test(text),
      };
    }).catch(() => ({ captcha: false, restricted: false, verify: false }));
    if (jail.captcha) add('captcha', 'alert', '页面出现验证码', '可能需要人工完成一次人机验证');
    if (jail.restricted) add('restricted', 'alert', '出现账号受限提示', '多邻国可能已对账号采取措施');
    if (jail.verify) add('verify', 'warn', '要求验证邮箱/手机', '去邮箱完成验证，否则找回密码/换设备会受阻');

    if (result.snapshot && result.snapshot.courseId === 'CHESS_CH') {
      let oscar = false;
      let play = false;
      try {
        await page.waitForSelector('[data-test="chess-match-button-oscar"]', { timeout: 20000 });
        oscar = true;
        play = await page.evaluate(() => !!document.querySelector('[data-test="chess-match-play-button"]'));
      } catch {}
      if (!oscar) add('entry', 'alert', '棋课入口消失', '首页等了 20 秒仍没有 [data-test="chess-match-button-oscar"]，可能改版或下架');
      else if (!play) add('entry', 'warn', '开始按钮缺失', '有 Oscar 按钮但没有 chess-match-play-button');
      else add('entry', 'ok', '棋课入口正常', 'Oscar 按钮与开始按钮都在');
    }

    if (result.snapshot) {
      add('login-form', 'info', '已登录，跳过登录页结构检查', '（掉线时才需要验证登录页是否改版）');
    } else {
      const loginForm = await page.evaluate(() => {
        const text = document.body.innerText || '';
        return {
          haveAccount: !!document.querySelector('[data-test="have-account"]'),
          emailInput: !!document.querySelector('input[data-test="email-input"]'),
          loginLink: !!document.querySelector('a[href*="/login"], a[href*="/log-in"]') || /登录|登入/.test(text),
        };
      }).catch(() => ({}));
      if (!loginForm.haveAccount && !loginForm.emailInput && !loginForm.loginLink) {
        add('login-form', 'warn', '登录页结构可能改版', '首页找不到登录入口/邮箱框，自动补登录可能失效');
      } else {
        add('login-form', 'ok', '登录页结构正常', '');
      }
    }

    const skew = await page.evaluate(async () => {
      try {
        const r = await fetch('/', { method: 'HEAD', cache: 'no-store' });
        const d = r.headers.get('date');
        return d ? Math.round((Date.now() - new Date(d).getTime()) / 1000) : null;
      } catch { return null; }
    }).catch(() => null);
    if (skew === null) add('clock', 'info', '读不到服务器时间', '跳过时钟检查');
    else if (Math.abs(skew) > 300) add('clock', 'warn', '本机时钟偏差较大', `与服务器相差 ${skew} 秒，可能影响按日期判断`);
    else add('clock', 'ok', '本机时钟正常', `偏差 ${skew} 秒`);
  } catch (e) {
    add('net', 'alert', '打不开多邻国页面', String(e.message || e).slice(0, 180));
  } finally {
    await ctx.close().catch(() => {});
  }
  return result;
}

// ---------------------------------------------------------------- 增量对比

function checkDeltas(snapshot) {
  if (!snapshot) return;
  const prev = readJson(JSON_OUT);
  const before = prev && prev.snapshot && prev.snapshot.date && prev.snapshot.date !== TODAY ? prev.snapshot : null;
  if (!before) return;

  if (typeof before.streak === 'number' && typeof snapshot.streak === 'number') {
    const d = snapshot.streak - before.streak;
    if (d < 0) add('delta-streak', 'alert', '连胜下降', `${before.streak} → ${snapshot.streak}`);
    else if (d === 0) {
      const lr = readJson(path.join(STATE, 'last-run.json'));
      if (lr && lr.date === TODAY) add('delta-streak', 'warn', '今天打了卡但连胜没涨', `仍为 ${snapshot.streak}，可能用了冻结或日期错位`);
    } else if (d > 2) add('delta-streak', 'warn', '连胜一次涨了太多', `${before.streak} → ${snapshot.streak}`);
  }
  if (typeof before.xp === 'number' && typeof snapshot.xp === 'number') {
    const d = snapshot.xp - before.xp;
    if (d < 0) add('delta-xp', 'alert', '总经验下降', `${before.xp} → ${snapshot.xp}`);
    else if (d > 400) add('delta-xp', 'warn', '一天经验涨得异常多', `${before.xp} → ${snapshot.xp}（+${d}）`);
  }
}

// ---------------------------------------------------------------- 报告

function readHistory(n) {
  const txt = readText(HISTORY);
  return txt.split(/\r?\n/).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean).slice(-n);
}

function statusOf(list) {
  const worst = list.reduce((a, c) => Math.max(a, LEVEL[c.level] ?? 0), 0);
  return worst >= LEVEL.alert ? 'alert' : worst >= LEVEL.warn ? 'warn' : 'ok';
}

function buildReport({ snapshot, weekly }) {
  const status = statusOf(checks);
  const bad = checks.filter((c) => c.level === 'warn' || c.level === 'alert' || c.level === 'error');
  const lines = [];

  if (has('--brief')) {
    lines.push(`【多邻国体检】${status === 'ok' ? '✅' : status === 'warn' ? '⚠️' : '❌'} ${status.toUpperCase()} · ${TODAY} ${hms(NOW)}`);
    if (snapshot) lines.push(`账号：${snapshot.username} · 连胜 ${snapshot.streak} · XP ${snapshot.xp}`);
    if (bad.length) for (const c of bad) lines.push(`- [${c.id}] ${c.title}${c.detail ? '：' + c.detail : ''}`);
    else lines.push('- 全部正常');
  } else {
    lines.push(`多邻国每日体检 · ${TODAY} ${hms(NOW)}`);
    lines.push(`总体：${ICON[status]} ${status.toUpperCase()}${bad.length ? `（${bad.length} 项需要关注）` : '（全部正常）'}`);
    if (snapshot) lines.push(`账号：${snapshot.username} · 连胜 ${snapshot.streak} · XP ${snapshot.xp} · 课程 ${snapshot.courseId}`);
    lines.push('');
    const groups = [
      ['今日打卡', ['lastrun', 'todaylog', 'blocked', 'loginfailed', 'delta-streak', 'delta-xp']],
      ['账号与登录', ['login', 'account-mismatch', 'uid-mismatch', 'streak-zero', 'email', 'captcha', 'restricted', 'verify', 'net', 'cloudflare', 'site-maintenance', 'rate-limit']],
      ['棋课与改版', ['entry', 'course', 'login-form']],
      ['运行链路', ['task', 'task-triggers', 'task-result', 'task-nextrun', 'scheduler', 'scheduler-errors', 'lock', 'files', 'notify-token', 'notify-script', 'browser', 'clock']],
    ];
    for (const [name, ids] of groups) {
      const rows = checks.filter((c) => ids.includes(c.id));
      if (!rows.length) continue;
      lines.push(`【${name}】`);
      for (const c of rows) lines.push(`${ICON[c.level]} ${c.title}${c.detail ? '：' + c.detail : ''}`);
      lines.push('');
    }
    if (weekly) {
      lines.push('【近 7 天】');
      const hist = readHistory(7);
      if (!hist.length) lines.push('ℹ️ 暂无历史记录');
      else {
        const ok = hist.filter((h) => h.status === 'ok').length;
        const ss = hist.map((h) => h.streak).filter((v) => typeof v === 'number');
        lines.push(`ℹ️ 有记录 ${hist.length} 天 · 正常 ${ok} 天 · 连胜 ${ss.length ? `${Math.min(...ss)}→${Math.max(...ss)}` : '?'} · 告警 ${hist.filter((h) => h.status === 'alert').length} 次`);
        // 只有历史够长才谈“漏检”
        if (hist.length >= 5) {
          const days = new Set(hist.map((h) => h.date));
          const first = hist[0].date;
          const gaps = [];
          for (let i = 1; i <= 6; i++) {
            const k = ymd(new Date(NOW.getTime() - i * 86400000));
            if (k >= first && !days.has(k)) gaps.push(k);
          }
          if (gaps.length) lines.push(`⚠️ 有 ${gaps.length} 天没有体检记录：${gaps.join('、')}`);
        }
      }
      lines.push('');
    }
    lines.push(`JSON：${JSON_OUT}`);
  }
  return { status, lines, bad };
}

// ---------------------------------------------------------------- 主流程

async function main() {
  checkFiles();
  checkLastRun();
  checkBlockedAndLogin();
  checkLock();
  checkScheduler();
  checkTodayLog();
  checkTask();

  let snapshot = null;
  if (!has('--no-browser')) {
    const r = await checkBrowser();
    snapshot = r.snapshot;
    checkDeltas(snapshot);
  }

  // 本机模式（--no-browser）或 profile 被占用时没有新快照：沿用今天已有的快照，
  // 免得把当天唯一的账号数据覆盖成 null，影响周报和明天的增量对比。
  if (!snapshot) {
    const prev = readJson(JSON_OUT);
    if (prev && prev.snapshot && prev.snapshot.date === TODAY && typeof prev.snapshot.streak === 'number') {
      snapshot = prev.snapshot;
    }
  }

  const { status, lines, bad } = buildReport({ snapshot, weekly: has('--weekly') });
  const payload = {
    at: NOW.toISOString(),
    date: TODAY,
    status,
    snapshot: snapshot ? { ...snapshot, date: TODAY } : null,
    checks,
  };
  try {
    fs.mkdirSync(path.dirname(JSON_OUT), { recursive: true });
    fs.writeFileSync(JSON_OUT, JSON.stringify(payload, null, 2), 'utf8');
    // 同一天只保留最后一条体检记录，避免一天跑多次把周报统计撑乱
    const kept = readHistory(1000).filter((h) => h.date !== TODAY);
    const entry = { date: TODAY, at: NOW.toISOString(), status, streak: snapshot?.streak ?? null, xp: snapshot?.xp ?? null, bad: bad.map((b) => b.id) };
    fs.writeFileSync(HISTORY, [...kept.map((h) => JSON.stringify(h)), JSON.stringify(entry)].join('\n') + '\n', 'utf8');
  } catch (e) {
    console.error('写 JSON 失败：', e.message);
  }

  console.log(lines.join('\n'));
  process.exit(status === 'ok' ? 0 : status === 'warn' ? 1 : 2);
}

main().catch((e) => {
  console.error('体检失败：', e && (e.stack || e.message || e));
  process.exit(3);
});
