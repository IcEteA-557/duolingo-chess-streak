// 共用启动参数：真实 Chrome + 持久配置目录，避免无头 Chromium 的指纹。
import path from 'node:path';
import { chromium } from 'playwright';

export const ROOT = import.meta.dirname;
export const PROFILE = path.join(ROOT, 'profile');

export async function launch(profile = PROFILE, { headless = false } = {}) {
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chrome',                 // 用系统装的 Google Chrome，而不是 Playwright 自带 Chromium
    headless,
    viewport: { width: 1360, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--disable-background-timer-throttling',
      '--mute-audio',
    ],
    ignoreDefaultArgs: ['--enable-automation'],
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  return { ctx, page };
}

export async function jwt(ctx) {
  const cookies = await ctx.cookies('https://www.duolingo.com');
  return cookies.find((c) => c.name === 'jwt_token')?.value ?? null;
}

export function uidFromJwt(token) {
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  return payload.sub;
}

// about:blank 上没有相对路径的 origin，先落到 duolingo 再 fetch。
async function ensureOrigin(page) {
  if (!/^https:\/\/www\.duolingo\.com\//.test(page.url())) {
    await page.goto('https://www.duolingo.com/learn', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(1500);
  }
}

// 关掉挡在页面上的弹窗（首次进入棋课会弹“你的国际象棋水平怎么样？”问卷，
// 以及 Super 试用、连胜提醒之类的浮层）。返回 true 表示已经干净。
export async function dismissModals(page, rounds = 5) {
  for (let i = 0; i < rounds; i++) {
    const r = await page.evaluate(() => {
      const ov = document.querySelector('#overlays');
      if (!ov) return 'none';
      const layer = [...ov.children].find((c) => {
        const s = getComputedStyle(c);
        return s.pointerEvents !== 'none' && c.getBoundingClientRect().width > 100;
      });
      if (!layer) return 'none';
      const close = layer.querySelector('[data-test="close-button"], [aria-label="Close"], [aria-label="关闭"]');
      if (close) { close.click(); return 'close'; }
      const btn = [...layer.querySelectorAll('button')].find((b) => /继续|下一步|明白了|知道了|以后再说|完成/.test(b.innerText || ''));
      if (btn) { btn.click(); return 'continue:' + (btn.innerText || '').trim(); }
      return 'blocked';
    }).catch(() => 'err');
    if (r === 'none') return true;
    if (r !== 'blocked') { await sleep(700); continue; }
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(600);
  }
  return false;
}

// 页面内 fetch（带登录 cookie），只用于读账号状态。
export async function apiGet(page, url) {
  await ensureOrigin(page);
  return page.evaluate(async (u) => {
    const r = await fetch(u, { credentials: 'include', headers: { accept: 'application/json' } });
    return { status: r.status, body: await r.text() };
  }, url);
}

export async function setCourse(page, uid, courseId) {
  await ensureOrigin(page);
  return page.evaluate(async ({ uid, courseId }) => {
    const r = await fetch(`/2017-06-30/users/${uid}?fields=currentCourseId`, {
      method: 'PATCH',
      credentials: 'include',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ currentCourseId: courseId }),
    });
    return { status: r.status, body: await r.text() };
  }, { uid, courseId });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
