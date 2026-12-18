// 一次性登录：打开真实 Chrome，人工完成登录（账号密码 / Google / Apple 都行），
// 登录态写入 ./profile，之后每日任务直接复用，不再需要密码。
//
//   node login.mjs
//
// 可选：--profile <dir>  --timeout <分钟>  --keep（登录后不关浏览器）
import path from 'node:path';
import { launch, jwt, uidFromJwt, apiGet, sleep, PROFILE } from './browser.mjs';

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};

const profile = path.resolve(opt('profile', PROFILE));
const timeoutMin = Number(opt('timeout', 20));
const keep = argv.includes('--keep');

const { ctx, page } = await launch(profile, { headless: false });
console.log(`[login] Chrome 已打开（配置目录：${profile}）`);
console.log('[login] 请在窗口里登录多邻国。检测到登录后本脚本会自动退出。');

await page.goto('https://www.duolingo.com/learn', { waitUntil: 'domcontentloaded' }).catch(() => {});

const deadline = Date.now() + timeoutMin * 60_000;
let token = null;
let info = null;
let lastNote = 0;
while (Date.now() < deadline) {
  token = await jwt(ctx);
  if (token) {
    try {
      const uid = uidFromJwt(token);
      const r = await apiGet(page, `/2017-06-30/users/${uid}?fields=username,email,streak,currentCourseId,totalXp`);
      if (r.status === 200) {
        const j = JSON.parse(r.body);
        // 游客账号也有 jwt_token，但 username 为空——只有注册用户才算登录成功。
        if (j && j.username) { info = j; break; }
        if (Date.now() - lastNote > 15000) {
          lastNote = Date.now();
          console.log('[login] 还是游客状态（有临时 cookie，但未登录），请继续在窗口里完成登录…');
        }
      }
    } catch (e) {
      if (Date.now() - lastNote > 15000) {
        lastNote = Date.now();
        console.warn('[login] 读取账号信息失败，继续等待：', e.message);
      }
    }
  }
  await sleep(2500);
}

if (!info) {
  console.error(`[login] ${timeoutMin} 分钟内没有检测到“已注册账号”登录，退出。重跑一次即可。`);
  await ctx.close();
  process.exit(1);
}

await page.screenshot({ path: path.join(import.meta.dirname, 'login-ok.png') }).catch(() => {});
console.log('[login] 登录成功。');
console.log(`[login] 账号：${info.username}  连胜：${info.streak}  当前课程：${info.currentCourseId}  总 XP：${info.totalXp}`);
console.log('[login] 下一步：node discover.mjs');

if (!keep) {
  await sleep(1500);
  await ctx.close();
}
