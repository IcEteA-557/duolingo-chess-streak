// 注入到多邻国页面里的棋子/棋盘辅助（CSS 像素坐标，供 page.mouse 用）。
// 几何取自 nulljosh/duke 的 solver.js（Apache-2.0）：棋盘 = canvas 内缩 9.75% 左 / 10% 上，宽 80%。
// 依赖页面里先注入 js-chess-engine.js。
(() => {
  const D = (window.__dq = window.__dq || {});
  const root = () => document.querySelector('[data-test^="challenge "]');

  const fiberOf = (el) => {
    const k = Object.keys(el).find((x) => x.startsWith('__reactFiber$'));
    return k ? el[k] : null;
  };

  D.chal = () => {
    const el = root();
    if (!el) return null;
    let f = fiberOf(el), d = 0;
    while (f && d++ < 12) {
      if (f.memoizedProps && f.memoizedProps.challenge) return f.memoizedProps.challenge;
      f = f.return;
    }
    return null;
  };

  D.state = () => {
    const el = root();
    if (!el) return null;
    let f = fiberOf(el), d = 0;
    while (f && d++ < 14) {
      if (f.memoizedProps && f.memoizedProps.challengeState) return f.memoizedProps.challengeState;
      f = f.return;
    }
    return null;
  };

  D.canvas = () => {
    const list = [...document.querySelectorAll('[data-test^="challenge "] canvas')];
    return list.sort((a, b) => b.width - a.width)[0] || null;
  };

  // 画布 fiber 里的 fen 是实时的；challenge props 里的 boardFen 经常滞后一手以上，
  // 所以优先读画布，读不到才退回 match.boardFen。
  D.fen = () => {
    const isFen = (s) => typeof s === 'string' && /^[rnbqkpRNBQKP1-8\/]+ [wb] /.test(s);
    const cv = D.canvas();
    if (cv) {
      let f = fiberOf(cv), d = 0;
      while (f && d++ < 12) {
        let h = f.memoizedState;
        while (h) {
          const m = h.memoizedState;
          if (m && typeof m === 'object' && isFen(m.current)) return m.current;
          h = h.next;
        }
        f = f.return;
      }
    }
    const c = D.chal();
    const bf = c && c.match && c.match.boardFen;
    return isFen(bf) ? bf : null;
  };

  D.pawnAt = (fen, sq) => {
    sq = String(sq).toLowerCase();
    const rows = fen.split(' ')[0].split('/');
    const row = rows[8 - +sq[1]];
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += +ch;
      else {
        if (f === sq.charCodeAt(0) - 97) return /p/i.test(ch);
        f++;
      }
    }
    return false;
  };

  D.squares = (white) => {
    const cv = D.canvas();
    if (!cv) return null;
    const inView = (r) => r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth;
    let r = cv.getBoundingClientRect();
    if (!inView(r)) {
      // 只做垂直滚动：inline:'center' 会在横向也滚，坐标直接飞出屏幕。
      cv.scrollIntoView({ block: 'center', inline: 'nearest' });
      r = cv.getBoundingClientRect();
    }
    if (r.width < 100) return null;
    const bx = r.left + r.width * 0.0975;
    const by = r.top + r.height * 0.1;
    const s = (r.width * 0.8) / 8;
    const sq = (q) => {
      q = String(q).toLowerCase();
      let f = q.charCodeAt(0) - 97;
      let rk = +q[1] - 1;
      if (!white) {
        f = 7 - f;
        rk = 7 - rk;
      }
      return [Math.round(bx + s * (f + 0.5)), Math.round(by + s * (7 - rk + 0.5))];
    };
    const promo = (b, piece = 'q') => {
      const left = Math.max(bx, Math.min(b[0] - 2.25 * s, bx + 8 * s - 4.5 * s));
      const idx = Math.max('qrbn'.indexOf(piece), 0);
      return [Math.round(left + (0.8 + idx) * s), Math.round(b[1] + 2.2 * s)];
    };
    return { sq, promo, rect: r, s, bx, by };
  };

  // 从 live FEN（缺失时用 moveHistory 重放）算我方走子计划。
  D.plan = ({ level = 2, randomness = 35, blunderChance = 0.06 } = {}) => {
    const c = D.chal();
    if (!c || !c.match) return { noMatch: true, type: c && c.type };
    const m = c.match;
    const white = m.playerColor === 'white';
    const cs = D.state();
    const hist = (cs && cs.guess && cs.guess.moveHistory) || m.moveHistory || [];
    const status = cs && cs.guess && cs.guess.matchState && cs.guess.matchState.status;
    if (status && status !== 'playing') return { over: true, status, hist };

    let fen = D.fen();
    if (!fen) {
      fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
      for (const mv of hist) {
        try {
          fen = jsChessEngine.getFen(jsChessEngine.move(fen, mv.slice(0, 2).toUpperCase(), mv.slice(2, 4).toUpperCase()));
        } catch (e) {
          return { err: 'replay:' + mv + ':' + e.message, hist };
        }
      }
    }
    if ((fen.split(' ')[1] === 'w') !== white) return { wait: true, fen, ply: hist.length };

    let mv;
    if (Math.random() < blunderChance) {
      // 故意挑一个合法但非引擎推荐的走法，模拟人类随手棋
      const all = jsChessEngine.moves(fen);
      const froms = Object.keys(all).filter((f) => all[f].length);
      const from = froms[Math.floor(Math.random() * froms.length)];
      const to = all[from][Math.floor(Math.random() * all[from].length)];
      mv = { [from]: to };
    } else {
      const r = jsChessEngine.ai(fen, { level, play: false, randomness });
      mv = r && r.move;
    }
    if (!mv) return { err: 'no-move', fen };
    const from = Object.keys(mv)[0];
    const to = mv[from];
    const g = D.squares(white);
    if (!g) return { err: 'no-board', fen };
    const clicks = [g.sq(from), g.sq(to)];
    const promo = /[18]/.test(to[1]) && D.pawnAt(fen, from) ? g.promo(clicks[1], 'q') : null;
    return { move: from + to, fen, white, ply: hist.length, clicks, promo };
  };

  D.matchMeta = () => {
    const c = D.chal();
    if (!c || !c.match) return null;
    const m = c.match;
    return {
      playerColor: m.playerColor,
      status: m.status,
      keys: Object.keys(m),
      hist: (m.moveHistory || []).length,
      text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
    };
  };
})();
