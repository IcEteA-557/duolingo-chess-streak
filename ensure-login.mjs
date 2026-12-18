// 检查持久 profile 的登录态；过期就用用户名+密码自动补登录。
//
// 用法：
//   node ensure-login.mjs            # 无头（默认，不弹窗）
//   node ensure-login.mjs --headed   # 有窗口（无头被风控挡时用）
// 凭据：
//   DUO_USER / DUO_PW 环境变量（密码由 run-daily.ps1 用 DPAPI 解密后传入）
// 退出码：
//   0  已登录（或刚刚补登录成功）
//   2  密码/用户名为空、或登录失败
//   3  遇到验证码/风控，需要人工
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const PROFILE = process.env.DUO_PROFILE || path.join(ROOT, 'profile');
const LOGDIR = path.join(ROOT, 'logs');
const STATE = path.join(ROOT, 'state');
fs.mkdirSync(LOGDIR, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });

const HEADED = process.argv.includes('--headed');
const USER = (process.env.DUO_USER || '').trim();
const PASS = process.env.DUO_PW || '';
const log = (...a) => console.log(`[ensure-login ${new Date().toTimeString().slice(0, 8)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.on('unhandledRejection', (e) => console.log('[ensure-login] 未处理的异步错误：', (e && e.message) || e));

function jwtUserId(cookies) {
  const c = cookies.find((x) => x.name === 'jwt_token');
  if (!c) return null;
  try {
    const payload = JSON.parse(Buffer.from(c.value.split('.')[1], 'base64url').toString('utf8'));
    return payload.user_id || payload.sub || null;
  } catch { return null; }
}

async function probe(ctx, page) {
  const cookies = await ctx.cookies('https://www.duolingo.com');
  if (!cookies.some((c) => c.name === 'jwt_token')) return { ok: false, why: '没有 jwt cookie' };
  const uid = jwtUserId(cookies);
  if (!uid) return { ok: false, why: 'jwt 解不出 user_id' };
  const r = await page.evaluate(async (u) => {
    try {
      const res = await fetch(`/2017-06-30/users/${u}?fields=username,streak,currentCourseId,totalXp`);
      return { status: res.status, body: await res.json().catch(() => null) };
    } catch (e) { return { status: 0, err: String(e) }; }
  }, uid);
  if (r.status === 200 && r.body && r.body.username) {
    return { ok: true, uid, username: r.body.username, streak: r.body.streak, course: r.body.currentCourseId, xp: r.body.totalXp };
  }
  return { ok: false, why: `用户信息 ${r.status}`, uid };
}

async function captchaVisible(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 40 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none';
    };
    for (const f of document.querySelectorAll('iframe[src*="hcaptcha"], iframe[src*="recaptcha"], iframe[src*="arkoselabs"]')) {
      if (vis(f)) return true;
    }
    return !!Array.from(document.querySelectorAll('h1,h2,h3,div,span')).find((n) => n.children.length === 0 && /验证您是人类|确认你是人类|verify you are human|are you a robot/i.test(n.textContent || '') && vis(n));
  });
}

async function doLogin(ctx, page) {
  if (!USER || !PASS) { log('DUO_USER / DUO_PW 没设置，无法自动登录'); return 2; }
  log(`登录：${USER}`);
  await page.goto('https://www.duolingo.com/log-in', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => log('goto 警告：', e.message));
  await sleep(2500);
  if (await captchaVisible(page)) { log('登录页出现验证码'); return 3; }

  const email = page.locator('input[data-test="email-input"]').first();
  const pw = page.locator('input[data-test="password-input"]').first();

  // 新版首页会把 /log-in 重定向到营销页；表单在「已有帐户」弹窗里。
  for (let t = 0; t < 3; t++) {
    const hasForm = (await email.isVisible().catch(() => false)) || (await pw.isVisible().catch(() => false));
    if (hasForm) break;
    const have = page.locator('[data-test="have-account"]').first();
    if (await have.count().catch(() => 0)) { log('首页没有表单，点「已有帐户」'); await have.click().catch(() => {}); }
    await sleep(2500);
  }

  // 有时页面会记住上次的账号（只显示密码框 + “使用其他帐号”）；先切回完整表单。
  if (!(await email.isVisible().catch(() => false))) {
    if (await pw.isVisible().catch(() => false)) {
      log('登录页记住了上次账号，点“使用其他帐号”切回完整表单');
      const alt = page.getByText(/使用其他帐号|其他帐号|Use a different account/i).first();
      if (await alt.count().catch(() => 0)) {
        await alt.click().catch(() => {});
        await sleep(2000);
      }
    }
  }

  if (await email.isVisible().catch(() => false)) {
    await email.fill(USER);
    await sleep(300);
    await email.press('Enter').catch(() => {});
    await sleep(1500);
  } else {
    log('没找到邮箱输入框，只有密码框，直接填密码（沿用页面记住的账号）');
  }

  if (await pw.isVisible().catch(() => false)) {
    await pw.fill(PASS);
    await sleep(300);
    await pw.press('Enter');
  } else {
    log('找不到密码输入框');
    await page.screenshot({ path: path.join(LOGDIR, `login-noform-${Date.now()}.png`) }).catch(() => {});
    return 3;
  }

  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    await sleep(2500);
    if (await captchaVisible(page)) {
      log('登录时出现验证码');
      await page.screenshot({ path: path.join(LOGDIR, `login-captcha-${Date.now()}.png`) }).catch(() => {});
      return 3;
    }
    const p = await probe(ctx, page);
    if (p.ok) {
      if (USER.includes('@') || p.username === USER) { log(`补登录成功：${p.username} 连胜=${p.streak}`); return 0; }
      log(`警告：登录到了另一个账号 ${p.username}（期望 ${USER}），停止`);
      return 3;
    }
    const bodyText = (await page.evaluate(() => String(document.body?.innerText || ''))) || '';
    if (/密码错误|Incorrect|wrong password|无效/i.test(bodyText.slice(0, 400))) { log('页面提示密码错误'); break; }
  }
  const p = await probe(ctx, page);
  if (p.ok) { log(`补登录成功：${p.username}`); return 0; }
  const shown = await page.evaluate(() => String(document.body?.innerText || '').slice(0, 300)).catch(() => '');
  log('登录失败，页面：', shown);
  await page.screenshot({ path: path.join(LOGDIR, `login-failed-${Date.now()}.png`) }).catch(() => {});
  return 2;
}

async function attempt(headless) {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chrome',
    headless,
    viewport: { width: 1300, height: 900 },
    locale: 'zh-CN',
    args: ['--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled', `--window-size=1300,900`],
  });
  ctx.setDefaultTimeout(20000);
  const page = ctx.pages()[0] || (await ctx.newPage());
  try {
    await page.goto('https://www.duolingo.com/learn', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch((e) => log('goto 警告：', e.message));
    await sleep(2500);
    const p = await probe(ctx, page);
    if (p.ok) {
      log(`已登录：${p.username} 连胜=${p.streak} 课程=${p.course} XP=${p.xp}`);
      return 0;
    }
    log(`登录态失效（${p.why}），尝试自动补登录（${headless ? '无头' : '有窗口'}）`);
    return await doLogin(ctx, page);
  } finally {
    await ctx.close().catch(() => {});
  }
}

let code = await attempt(!HEADED).catch((e) => { log('异常：', e.message); return 2; });
// 多邻国用 reCAPTCHA Enterprise 给登录打分：无头 Chrome 基本必被拒（返回 401「用户名或密码错误」）。
// 无头失败后自动换有窗口模式再试一次；窗口只存在十几秒，登录完就关。
if (code === 2 && !HEADED) {
  log('无头补登录被风控拒绝，改用有窗口模式重试一次');
  await sleep(3000);
  code = await attempt(false).catch((e) => { log('有窗口重试异常：', e.message); return 2; });
}

const marker = path.join(STATE, 'login-failed.json');
if (code === 0) {
  try { fs.unlinkSync(marker); } catch {}
} else {
  fs.writeFileSync(marker, JSON.stringify({ date: new Date().toISOString().slice(0, 10), at: new Date().toISOString(), code, headed: HEADED }, null, 2));
}
process.exit(code);
