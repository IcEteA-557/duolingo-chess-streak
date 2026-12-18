// 每天一局多邻国国际象棋：与奥斯卡（Oscar）的 bot 对局，真实鼠标点击，人类节奏。
//
//   node chess-daily.mjs                正常跑一局（当天已跑过则直接退出）
//   node chess-daily.mjs --dry          只进对局、打印局面信息，不落子
//   node chess-daily.mjs --force        忽略“今天已跑过”
//   node chess-daily.mjs --entry "<css>"  指定进入对局的按钮选择器
//
// 前置：node login.mjs（登录态存在 ./profile）
import fs from 'node:fs';
import path from 'node:path';
import { launch, jwt, uidFromJwt, apiGet, setCourse, sleep, ROOT, dismissModals } from './browser.mjs';

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const flag = (name) => argv.includes(`--${name}`);

const DRY = flag('dry');
const FORCE = flag('force');
const ENTRY = opt('entry', null);
const URL_OVERRIDE = opt('url', null);
const MAX_MIN = Number(opt('max-minutes', 45));
const COURSE = 'CHESS_CH';
const TODAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());

const LOG_DIR = path.join(ROOT, 'logs');
const STATE_DIR = path.join(ROOT, 'state');
fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(STATE_DIR, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, `${TODAY}.log`);

const log = (...a) => {
  const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${a.join(' ')}`;
  console.log(line);
  try {
    // Windows 记事本/Get-Content 按 ANSI 猜编码，中文日志加 BOM 才不会乱码
    if (!fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, '\uFEFF', 'utf8');
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch {}
};
const markerFile = path.join(STATE_DIR, 'last-run.json');
const readMarker = () => { try { return JSON.parse(fs.readFileSync(markerFile, 'utf8')); } catch { return null; } };
const writeMarker = (o) => fs.writeFileSync(markerFile, JSON.stringify({ ...o, date: TODAY }, null, 2), 'utf8');
const blockedFile = path.join(STATE_DIR, 'blocked.json');
const markBlocked = (why) => fs.writeFileSync(blockedFile, JSON.stringify({ date: TODAY, at: new Date().toISOString(), why }, null, 2), 'utf8');

if (!FORCE) {
  const m = readMarker();
  if (m && m.date === TODAY) {
    log(`今天（${TODAY}）已经跑过一局，退出。要重跑加 --force。`);
    process.exit(0);
  }
}
if (fs.existsSync(blockedFile)) {
  const b = JSON.parse(fs.readFileSync(blockedFile, 'utf8'));
  log(`检测到熔断标记（${b.date} ${b.why}），今天不跑。人工确认后删除 state/blocked.json。`);
  process.exit(20);
}

const { ctx, page } = await launch();
const token = await jwt(ctx);
if (!token) {
  log('没有登录态：先运行 node login.mjs');
  await ctx.close();
  process.exit(2);
}
const uid = uidFromJwt(token);

const acct = async () => {
  const r = await apiGet(page, `/2017-06-30/users/${uid}?fields=username,streak,totalXp,currentCourseId`);
  return r.status === 200 ? JSON.parse(r.body) : null;
};

const inject = async () => {
  await page.addScriptTag({ path: path.join(ROOT, 'duke', 'scripts', 'js-chess-engine.js') });
  await page.addScriptTag({ path: path.join(ROOT, 'chess-page.js') });
};

// 只有页面明确出现“奥斯卡/Oscar”才允许落子，避免误进真人匹配。
const isOscar = () => page.evaluate(() => /oscar|奥斯卡/i.test(document.body.innerText || ''));

// bot 对局的 match.id 形如 "bot|1796909769|broujrn0"；真人 PvP 不是这个前缀。
async function waitBoardReady(timeoutMs = 25000) {
  const end = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < end) {
    last = await page.evaluate(() => {
      const c = window.__dq && window.__dq.chal && window.__dq.chal();
      const t = document.body.innerText || '';
      return {
        bot: !!(c && c.match && /^bot\|/.test(String(c.match.id || ''))),
        oscar: /oscar|奥斯卡/i.test(t),
        loading: /加载中|loading/i.test(t),
        matchId: c && c.match ? String(c.match.id || '') : null,
        status: c && c.match ? c.match.status : null,
      };
    }).catch(() => null);
    if (last && (last.bot || last.oscar) && !last.loading && last.status === 'active') return last;
    await sleep(700);
  }
  return last;
}

const exists = (sel) => page.locator(sel).count().then((n) => n > 0);

async function clickSel(sel) {
  const loc = page.locator(sel).first();
  await loc.scrollIntoViewIfNeeded().catch(() => {});
  await loc.click({ timeout: 5000 });
}

async function captchaCheck() {
  const bad = await page.evaluate(() => {
    if (/\/verify|\/checkpoint|\/challenge\/captcha/i.test(location.pathname)) return 'url:' + location.pathname;
    // 只认“真的看得见”的验证码框：页面上常驻着不可见的 recaptcha iframe，不能一律当熔断。
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 120 || r.height < 60) return false;
      if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) return false;
      const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
      const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
      const at = document.elementFromPoint(x, y);
      return !!(at && (el === at || el.contains(at)));
    };
    for (const f of document.querySelectorAll('iframe')) {
      const src = f.src || '';
      if (/hcaptcha|recaptcha|captcha/i.test(src) && visible(f)) return 'captcha-frame:' + src.slice(0, 60);
    }
    for (const el of document.querySelectorAll('[data-test*="captcha" i], [id*="captcha" i], [class*="captcha" i]')) {
      if (visible(el)) return 'captcha-node';
    }
    const t = document.body.innerText || '';
    if (/verify you are human|请完成验证|确认你是人类|人机验证|拖动滑块/i.test(t)) return 'captcha-text';
    return null;
  });
  if (bad) {
    markBlocked(bad);
    log(`熔断：检测到验证码/风控（${bad}），停止并写 state/blocked.json`);
    await page.screenshot({ path: path.join(LOG_DIR, `blocked-${TODAY}.png`) }).catch(() => {});
    await ctx.close();
    process.exit(20);
  }
}

// 在页面上按语义找“对弈/奥斯卡”入口；排除真人 PvP / 排行榜等。
async function findEntry() {
  return page.evaluate(() => {
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return false;
      const s = getComputedStyle(el);
      return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
    };
    const neg = /真人|玩家|棋友|好友|邀请|pvp|live|排行|leaderboard|leagues?|league|好友对战|随机对手/i;
    const pos = /oscar|奥斯卡|对弈|下棋|开始|play|match|chess|国际象棋/i;
    const out = [];
    let i = 0;
    for (const el of document.querySelectorAll('button, a, [role="button"], [data-test]')) {
      if (!vis(el)) continue;
      const text = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-test') || ''}`.replace(/\s+/g, ' ').trim();
      if (!text || neg.test(text)) continue;
      if (!pos.test(text)) continue;
      const r = el.getBoundingClientRect();
      out.push({ i: i++, tag: el.tagName.toLowerCase(), text: text.slice(0, 90), test: el.getAttribute('data-test'), href: el.getAttribute('href'), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
      el.setAttribute('data-dq-entry', String(out.length - 1));
    }
    return out;
  });
}

async function waitForMatch(seconds) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    // SPA 换页时注入的 __dq 可能丢，看到棋盘就补注入
    const hasBoard = await page.evaluate(() => !!document.querySelector('[data-test^="challenge "]')).catch(() => false);
    if (hasBoard) {
      const hasDq = await page.evaluate(() => !!(window.__dq && window.__dq.chal)).catch(() => false);
      if (!hasDq) { await inject().catch(() => {}); await sleep(600); }
    }
    const st = await page.evaluate(() => {
      const c = window.__dq && window.__dq.chal && window.__dq.chal();
      return { hasCanvas: !!document.querySelector('[data-test^="challenge "] canvas'), hasMatch: !!(c && c.match), type: c && c.type };
    }).catch(() => null);
    if (st && st.hasMatch) return st;
    await sleep(1200);
  }
  return null;
}

// 已知入口：棋课首页的“奥斯卡”按钮 → “挑战奥斯卡/开始”按钮。
async function tryDirectEntry() {
  for (let attempt = 0; attempt < 3; attempt++) {
    await dismissModals(page);
    const oscar = page.locator('[data-test="chess-match-button-oscar"]');
    if (await oscar.count()) {
      await oscar.first().click({ timeout: 5000 }).catch(() => {});
      await sleep(500);
      await dismissModals(page);
    }
    const play = page.locator('[data-test="chess-match-play-button"]');
    if (!(await play.count())) return false;
    const txt = ((await play.first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
    log(`点开始按钮：“${txt}”`);
    await play.first().click({ timeout: 8000 }).catch((e) => log('开始按钮点击失败：' + e.message));
    if (await waitForMatch(25)) return true;
    log('25 秒内没进入对局，重试入口');
    await sleep(2000);
  }
  return false;
}

async function openMatch() {
  if (URL_OVERRIDE) {
    log(`直接打开 ${URL_OVERRIDE}`);
    await page.goto(URL_OVERRIDE, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await sleep(5000);
    await inject();
    return Boolean(await waitForMatch(20));
  }

  await page.goto('https://www.duolingo.com/learn', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await sleep(6000);
  const patch = await setCourse(page, uid, COURSE).catch(() => null);
  if (patch) log(`切换课程 ${COURSE} → HTTP ${patch.status}`);
  await page.goto('https://www.duolingo.com/learn', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await sleep(7000);
  await inject();

  if (await page.evaluate(() => !!(window.__dq.chal() && window.__dq.chal().match))) return true;

  if (await tryDirectEntry()) return true;

  if (ENTRY) {
    log(`按指定选择器进入：${ENTRY}`);
    await clickSel(ENTRY).catch((e) => log('点击失败：' + e.message));
  } else {
    const list = await findEntry();
    log(`页面候选入口 ${list.length} 个`);
    for (const it of list.slice(0, 8)) log(`  - <${it.tag}> "${it.text}" test=${it.test ?? '-'} @${it.x},${it.y} ${it.w}x${it.h}`);
    const pick = await page.evaluate(() => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width >= 8 && r.height >= 8; };
      const els = [...document.querySelectorAll('[data-dq-entry]')].filter(vis);
      const score = (el) => {
        const t = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
        let s = 0;
        if (/oscar|奥斯卡/.test(t)) s += 10;
        if (/对弈|下棋|play|match/.test(t)) s += 3;
        if (/开始|start/.test(t)) s += 1;
        const r = el.getBoundingClientRect();
        if (r.top < 120) s -= 2;
        return s;
      };
      els.sort((a, b) => score(b) - score(a));
      if (!els.length) return null;
      els[0].setAttribute('data-dq-pick', '1');
      return (els[0].innerText || '').slice(0, 60);
    });
    if (!pick) {
      log('没找到任何可疑入口。用 --entry 指定选择器，或先跑 node discover.mjs');
      await page.screenshot({ path: path.join(LOG_DIR, `no-entry-${TODAY}.png`) }).catch(() => {});
      await ctx.close();
      process.exit(3);
    }
    log(`点入口："${pick}"`);
    await clickSel('[data-dq-pick="1"]').catch((e) => log('点击失败：' + e.message));
  }

  // 入场页/弹窗可能需要再点一次 START / 开始
  for (let i = 0; i < 8; i++) {
    if (await waitForMatch(4)) return true;
    const clicked = await page.evaluate(() => {
      const neg = /真人|玩家|棋友|好友|邀请|pvp|live|排行|leaderboard/i;
      for (const el of document.querySelectorAll('button, [role="button"]')) {
        const t = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''}`.trim();
        if (!t || neg.test(t)) continue;
        if (/开始|start|继续|continue|对弈|play/i.test(t)) { el.click(); return t.slice(0, 40); }
      }
      return null;
    });
    if (clicked) log(`入场页点击："${clicked}"`);
    await sleep(2500);
  }
  return Boolean(await waitForMatch(20));
}

function thinkTime(ply) {
  if (ply < 2) return 2200 + Math.random() * 1800;
  const u = Math.random();
  if (u < 0.05) return 1400 + Math.random() * 1200;
  if (u > 0.93) return 20000 + Math.random() * 25000;
  const g = Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random());
  return Math.round(Math.min(18000, Math.max(2600, 2500 + Math.exp(1.55 + 0.5 * g) * 1000)));
}

// 多邻国棋盘的落子是“按住拖过去”，不是点两下（duke 的 chessMove 同理）。
async function chessDrag(a, b) {
  await page.mouse.move(a[0], a[1]);
  await sleep(80 + Math.random() * 80);
  await page.mouse.down();
  await sleep(100 + Math.random() * 80);
  await page.mouse.move(b[0], b[1], { steps: 12 + Math.floor(Math.random() * 6) });
  await sleep(100 + Math.random() * 90);
  await page.mouse.up();
  await sleep(420 + Math.random() * 240);
}

async function clickPromo(p) {
  await sleep(400);
  await page.mouse.move(p[0], p[1]);
  await page.mouse.down();
  await sleep(90);
  await page.mouse.up();
}

async function main() {
  const before = await acct();
  log(`账号 ${before?.username ?? '?'} | 连胜 ${before?.streak ?? '?'} | 总 XP ${before?.totalXp ?? '?'}`);

  const ok = await openMatch();
  if (!ok) {
    await page.screenshot({ path: path.join(LOG_DIR, `no-match-${TODAY}.png`), fullPage: false }).catch(() => {});
    log('没能进入对局（页面截图已存 logs/）。先试 node discover.mjs 找入口。');
    await ctx.close();
    process.exit(4);
  }
  await inject();
  await captchaCheck();

  const meta = await page.evaluate(() => window.__dq.matchMeta());
  log(`已进入对局：${JSON.stringify(meta)}`);

  // 等棋盘真正加载完再判断对手：刚点进来时文案还是“加载中…”，不能当成非 Oscar。
  const who = await waitBoardReady(25000);
  log(`对手确认：${JSON.stringify(who)}`);
  if (!who || !(who.bot || who.oscar)) {
    log('对局不是与 Oscar/机器人的对局 —— 可能是真人匹配，立刻停止、不落子。');
    await page.screenshot({ path: path.join(LOG_DIR, `not-oscar-${TODAY}.png`) }).catch(() => {});
    await ctx.close();
    process.exit(5);
  }

  if (DRY) {
    const plan = await page.evaluate(() => window.__dq.plan({ level: 2, randomness: 35 }));
    log(`--dry 演练：${JSON.stringify(plan)}`);
    await ctx.close();
    process.exit(0);
  }

  const deadline = Date.now() + MAX_MIN * 60_000;
  let moves = 0;
  let errs = 0;
  let lastFen = null;
  let lastProgress = Date.now();

  while (Date.now() < deadline) {
    await captchaCheck();
    const hasDq = await page.evaluate(() => !!(window.__dq && window.__dq.plan)).catch(() => false);
    if (!hasDq) await inject().catch(() => {});
    const plan = await page.evaluate(() => window.__dq.plan({ level: 2, randomness: 35, blunderChance: 0.07 }));

    if (plan.over) { log(`对局结束：status=${plan.status}，共 ${plan.hist?.length ?? 0} 步`); break; }
    if (plan.noMatch) { log('对局界面消失（可能已被结束/断线）'); break; }
    if (plan.err) {
      if (++errs > 5) { log('连续读局面失败，放弃：' + plan.err); break; }
      log('读局面失败：' + plan.err);
      await sleep(1500);
      continue;
    }
    if (plan.wait) {
      if (plan.fen && plan.fen !== lastFen) lastProgress = Date.now();
      if (Date.now() - lastProgress > 120_000) {
        log('两分钟没有任何进展，可能对局已结束或卡住，收尾。');
        break;
      }
      await sleep(1200 + Math.random() * 1800);
      continue;
    }
    if (plan.fen === lastFen) {
      // 局面没变，上一手可能被吞了
      await sleep(800);
      continue;
    }

    const think = thinkTime(plan.ply);
    log(`第 ${plan.ply + 1} 手：${plan.move}（想 ${(think / 1000).toFixed(1)}s，level 2）`);
    await sleep(think);
    lastFen = plan.fen;

    await chessDrag(plan.clicks[0], plan.clicks[1]);
    if (plan.promo) { log('选择升变：后'); await clickPromo(plan.promo); }
    moves++;
    lastProgress = Date.now();

    // 等局面变化（我方一手被服务端接受）
    const t0 = Date.now();
    let changed = false;
    while (Date.now() - t0 < 6000) {
      const now = await page.evaluate(() => window.__dq.fen());
      if (now && now !== plan.fen) { changed = true; break; }
      await sleep(350);
    }
    if (!changed) {
      log('这一手好像没生效，重试一次');
      await chessDrag(plan.clicks[0], plan.clicks[1]);
      if (plan.promo) await clickPromo(plan.promo);
      await sleep(1200);
    }
  }

  if (Date.now() >= deadline) log(`超过 ${MAX_MIN} 分钟上限，收尾。`);

  // 结果页：点 CONTINUE 直到离开
  for (let i = 0; i < 10; i++) {
    const btn = await page.evaluate(() => {
      const el = document.querySelector('[data-test="player-next"]');
      const t = el && (el.innerText || '').trim();
      if (t && /continue|继续|下一|完成|next/i.test(t)) return t.slice(0, 30);
      return null;
    });
    if (!btn) break;
    log(`结果页点击："${btn}"`);
    await page.locator('[data-test="player-next"]').first().click().catch(() => {});
    await sleep(1800);
  }
  await sleep(2500);
  await captchaCheck();

  const after = await acct();
  const gained = (after?.totalXp ?? 0) - (before?.totalXp ?? 0);
  log(`结束：本局 ${moves} 手 | XP ${before?.totalXp ?? '?'} → ${after?.totalXp ?? '?'}（+${gained}）| 连胜 ${after?.streak ?? '?'}`);

  writeMarker({ result: gained > 0 ? 'xp-gained' : 'played', moves, xpBefore: before?.totalXp ?? null, xpAfter: after?.totalXp ?? null, streak: after?.streak ?? null });
  await ctx.close();
  process.exit(gained > 0 ? 0 : 6);
}

await main();
