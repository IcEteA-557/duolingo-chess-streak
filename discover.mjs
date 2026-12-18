// 只读探针：登录后把「多邻国棋课」页面上的按钮/链接/接口打出来，
// 用来确定“与奥斯卡对弈”到底点哪里。不点任何按钮、不发起对局。
//
//   node discover.mjs
//
// 产出：discover.json、discover-learn.png、discover-chess.png
import fs from 'node:fs';
import path from 'node:path';
import { launch, jwt, uidFromJwt, setCourse, sleep } from './browser.mjs';

const ROOT = import.meta.dirname;
const COURSE = 'CHESS_CH';

const dump = (page) =>
  page.evaluate(() => {
    const vis = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      const s = getComputedStyle(el);
      return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
    };
    const items = [];
    for (const el of document.querySelectorAll('button, a, [role="button"], [role="tab"], [data-test]')) {
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      items.push({
        tag: el.tagName.toLowerCase(),
        test: el.getAttribute('data-test'),
        role: el.getAttribute('role'),
        aria: el.getAttribute('aria-label'),
        text,
        href: el.getAttribute('href'),
        x: Math.round(r.x), y: Math.round(r.y),
        w: Math.round(r.width), h: Math.round(r.height),
      });
    }
    const seen = new Set();
    const uniq = [];
    for (const it of items) {
      const k = [it.tag, it.test, it.text, it.x, it.y].join('|');
      if (seen.has(k)) continue;
      seen.add(k);
      uniq.push(it);
    }
    const paths = [...document.querySelectorAll('[data-test^="skill-path"], [data-test*="path-level"]')].map((el) => {
      const r = el.getBoundingClientRect();
      return { test: el.getAttribute('data-test'), text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    }).filter((p) => p.text || p.test);
    return {
      url: location.href,
      title: document.title,
      scrollHeight: document.documentElement.scrollHeight,
      paths: paths.slice(0, 80),
      tests: [...new Set([...document.querySelectorAll('[data-test]')].map((e) => e.getAttribute('data-test')))].slice(0, 300),
      body: (document.body.innerText || '').replace(/\n{3,}/g, '\n\n').slice(0, 3000),
      items: uniq.slice(0, 300),
    };
  });

const { ctx, page } = await launch();

const token = await jwt(ctx);
if (!token) {
  console.error('[discover] 还没有登录态，先运行 node login.mjs');
  await ctx.close();
  process.exit(2);
}
const uid = uidFromJwt(token);

const resources = new Set();
page.on('request', (r) => {
  const u = r.url();
  if (/duolingo\.com/.test(u) && /chess|match|lesson|session|challenge/i.test(u) && !/\.(js|css|png|jpg|svg|woff2?)(\?|$)/.test(u)) {
    resources.add(`${r.method()} ${u}`);
  }
});

const out = { when: new Date().toISOString(), uid, pages: {}, resources: [] };

// 1) 切到棋课，看学习页
const patch = await setCourse(page, uid, COURSE);
out.setCourse = patch;
console.log(`[discover] 切换课程 ${COURSE} → HTTP ${patch.status}`);

await page.goto('https://www.duolingo.com/learn', { waitUntil: 'domcontentloaded' }).catch(() => {});
await sleep(8000);
out.pages.learn = await dump(page);
await page.screenshot({ path: path.join(ROOT, 'discover-learn.png'), fullPage: true }).catch(() => {});

// 2) 棋课落地页
await page.goto('https://www.duolingo.com/chess', { waitUntil: 'domcontentloaded' }).catch(() => {});
await sleep(8000);
out.pages.chess = await dump(page);
await page.screenshot({ path: path.join(ROOT, 'discover-chess.png') }).catch(() => {});

out.resources = [...resources].sort();
fs.writeFileSync(path.join(ROOT, 'discover.json'), JSON.stringify(out, null, 2), 'utf8');

// 控制台摘要，方便直接看
for (const [name, d] of Object.entries(out.pages)) {
  console.log(`\n===== ${name}: ${d.url} (${d.scrollHeight}px) =====`);
  const rows = d.items.filter((i) => i.text || i.aria);
  for (const i of rows.slice(0, 45)) {
    console.log(`- <${i.tag}> "${i.text || i.aria}" test=${i.test ?? '-'} href=${i.href ?? '-'} @${i.x},${i.y} ${i.w}x${i.h}`);
  }
  console.log(`--- data-test 共 ${d.tests.length}：${d.tests.slice(0, 60).join(', ')}`);
}
console.log(`\n[discover] 接口：\n${out.resources.slice(0, 40).join('\n') || '(无)'}`);
console.log('\n[discover] 已写 discover.json 和两张截图。');

await ctx.close();
