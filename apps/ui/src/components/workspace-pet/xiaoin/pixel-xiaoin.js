/*!
 * pixel-xiaoin.js — 小in XiaoIn 像素引擎 v1.0
 * 零依赖 UMD。所有造型以「字符矩阵」存储（像素 = 文本），运行时组合出帧，
 * 因此不需要任何图片资源：换表情 / 配色 / 配饰 / 动作都在内存中完成。
 *
 *   <canvas id="m"></canvas>
 *   <script src="pixel-xiaoin.js"></script>
 *   <script>
 *     const s = XiaoIn.mount("#m", { scale: 6, action: "idle" });
 *     s.setExpression("happy", 1200);
 *   </script>
 *
 * 数据同源：build_character.py（16x16 图层） / build_sprites.py（24x24 动作）
 */
// Adapted from the user-supplied 小In delivery package; no global registration.
const XiaoIn = (function () {
  'use strict';

  /* ============================== 1. 造型数据 ============================== */

  var BL = '................'; // 16 空行

  function A(s) {
    return '..o' + s + 'o..';
  } // 10 内容 → 16
  function B(s) {
    return '.o' + s + 'o.';
  } // 12 内容 → 16
  function mk(n, d) {
    // 默认 b / 按索引改字符
    var p = new Array(n);
    for (var i = 0; i < n; i++) p[i] = 'b';
    for (var k in d) if (d.hasOwnProperty(k)) p[+k] = d[k];
    return p.join('');
  }
  function i10(d) {
    return mk(10, d);
  }
  function i12(d) {
    return mk(12, d);
  }

  // 本体（16x16）。o=描边 b=主色 l=高光 w=眼白 e=眼珠 m=嘴 a=浅紫 h=天线尖 d=暗部
  var BASE = [
    '................',
    '......h..h......',
    '......a..a......',
    '....oooooooo....',
    '..obbbbbbbbbbo..',
    '..olbbbbbbbblo..',
    '..obwwwbbwwwbo..',
    '..obwewbbwebo...',
    '..obwwwbbwwwbo..',
    '.obabbbbbbbbabo.',
    '.obbbbmmmmbbbbo.',
    '.obbbbbbbbbbbbo.',
    '..odbbbbbbbbdo..',
    '...oddddddddo...',
    '....oo....oo....',
    '...oddo..oddo...',
  ];

  // 表情层（透明处为 "."，"!" 表示强制擦除下层像素）
  var EXP = {
    /* 平静：3×3 眼白 + 居中单瞳——四周各留一格，眼神跟随才有移动空间 */
    calm: [
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({ 1: 'w', 2: 'w', 3: 'w', 6: 'w', 7: 'w', 8: 'w' })),
      A(i10({ 1: 'w', 2: 'e', 3: 'w', 6: 'w', 7: 'e', 8: 'w' })),
      A(i10({ 1: 'w', 2: 'w', 3: 'w', 6: 'w', 7: 'w', 8: 'w' })),
      BL,
      B(i12({ 5: 'm', 6: 'm' })),
      BL,
      BL,
      BL,
      BL,
      BL,
    ],

    happy: [
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({ 2: 'e', 7: 'e' })),
      A(i10({ 1: 'e', 3: 'e', 6: 'e', 8: 'e' })),
      A(i10({})),
      B(i12({ 1: 'a', 3: 'm', 8: 'm', 10: 'a' })),
      B(i12({ 4: 'm', 5: 'm', 6: 'm', 7: 'm' })),
      BL,
      BL,
      BL,
      BL,
      BL,
    ],

    angry: [
      BL,
      BL,
      BL,
      BL,
      '.aa..........aa.',
      A(i10({ 1: 'e', 2: 'e', 7: 'e', 8: 'e' })),
      A(i10({ 1: 'e', 2: 'e', 3: 'e', 6: 'e', 7: 'e', 8: 'e' })),
      A(i10({ 1: 'w', 2: 'w', 3: 'w', 6: 'w', 7: 'w', 8: 'w' })),
      A(i10({ 1: 'w', 2: 'w', 3: 'e', 6: 'e', 7: 'w', 8: 'w' })),
      B(i12({ 1: 'a', 2: 'm', 9: 'm', 10: 'a' })),
      B(i12({ 3: 'm', 4: 'm', 5: 'm', 6: 'm', 7: 'm', 8: 'm' })),
      BL,
      BL,
      BL,
      BL,
      BL,
    ],

    sad: [
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({ 1: 'e', 8: 'e' })),
      BL,
      A(i10({ 1: 'w', 2: 'w', 3: 'w', 6: 'w', 7: 'w', 8: 'w' })),
      A(i10({ 2: 'e', 7: 'e' })),
      B(i12({ 1: 'a', 5: 'm', 6: 'm', 10: 'a' })),
      B(i12({ 4: 'm', 7: 'm' })),
      BL,
      BL,
      BL,
      BL,
      BL,
    ],

    cry: [
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({ 1: 'e', 8: 'e' })),
      BL,
      A(i10({ 1: 'e', 2: 'e', 6: 'e', 7: 'e' })),
      A(i10({})),
      B(i12({ 1: 'a', 2: 'w', 9: 'w', 10: 'a' })),
      B(i12({ 2: 'w', 4: 'm', 5: 'm', 6: 'm', 7: 'm', 9: 'w' })),
      B(i12({ 2: 'w', 4: 'm', 5: 'm', 6: 'm', 7: 'm', 9: 'w' })),
      BL,
      BL,
      BL,
      BL,
    ],

    blink: [
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({})),
      A(i10({ 1: 'e', 2: 'e', 6: 'e', 7: 'e' })),
      A(i10({})),
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
    ],

    shocked: [
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({ 1: 'w', 2: 'w', 3: 'w', 6: 'w', 7: 'w', 8: 'w' })),
      A(i10({ 1: 'w', 2: 'e', 3: 'w', 6: 'w', 7: 'e', 8: 'w' })),
      A(i10({ 1: 'w', 2: 'w', 3: 'w', 6: 'w', 7: 'w', 8: 'w' })),
      BL,
      B(i12({ 1: 'a', 5: 'm', 6: 'm', 10: 'a' })),
      B(i12({ 4: 'm', 5: 'm', 6: 'm', 7: 'm' })),
      B(i12({ 4: 'm', 5: 'm', 6: 'm', 7: 'm' })),
      BL,
      BL,
      BL,
      BL,
    ],

    dizzy: [
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({ 1: 'e', 3: 'e', 6: 'e', 8: 'e' })),
      A(i10({ 2: 'e', 7: 'e' })),
      A(i10({ 1: 'e', 3: 'e', 6: 'e', 8: 'e' })),
      BL,
      B(i12({ 4: 'm', 6: 'm', 8: 'm' })),
      B(i12({ 5: 'm', 7: 'm' })),
      BL,
      BL,
      BL,
      BL,
      BL,
    ],

    determined: [
      BL,
      BL,
      BL,
      BL,
      A(i10({ 1: 'e', 2: 'e', 7: 'e', 8: 'e' })),
      A(i10({ 1: 'w', 2: 'w', 3: 'w', 6: 'w', 7: 'w', 8: 'w' })),
      A(i10({ 2: 'e', 3: 'e', 6: 'e', 7: 'e' })),
      A(i10({})),
      BL,
      BL,
      B(i12({ 5: 'm', 6: 'm' })),
      BL,
      BL,
      BL,
      BL,
      BL,
    ],

    smug: [
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({ 1: 'e', 2: 'e', 6: 'e', 7: 'e' })),
      A(i10({ 2: 'e', 7: 'e' })),
      A(i10({})),
      B(i12({ 1: 'a', 4: 'm', 5: 'm', 6: 'm', 10: 'a' })),
      B(i12({ 7: 'm' })),
      BL,
      BL,
      BL,
      BL,
      BL,
    ],

    sleep: [
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({})),
      A(i10({ 1: 'e', 2: 'e', 6: 'e', 7: 'e' })),
      A(i10({})),
      BL,
      B(i12({ 5: 'm', 6: 'm' })),
      BL,
      BL,
      BL,
      BL,
      BL,
    ],

    /* 思考：瞳孔上移望天 + 抿嘴偏一侧 + 头顶思绪点（区别于打盹的全闭眼） */
    thinking: [
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      A(i10({ 1: 'e', 2: 'e', 6: 'e', 7: 'e' })),
      A(i10({ 1: 'w', 2: 'w', 3: 'w', 6: 'w', 7: 'w', 8: 'w' })),
      BL,
      BL,
      B(i12({ 4: 'm', 5: 'm' })),
      BL,
      BL,
      BL,
      BL,
      BL,
    ],
  };

  // 表情附加像素（16 坐标系 [x, y, ch]）
  var EXTRA = {
    sleep: [
      [14, 2, 'a'],
      [15, 1, 'a'],
      [13, 3, 'a'],
    ],
    sweat: [
      [13, 3, 'w'],
      [13, 4, 'w'],
      [14, 5, 'w'],
      [12, 2, 'r'],
    ],
    determined: [
      [12, 3, 'r'],
      [13, 4, 'r'],
      [13, 5, 'r'],
    ],
    thinking: [
      [12, 1, 'o'],
      [13, 2, 'o'],
      [14, 3, 'o'],
    ],
  };

  // 配饰（可与任意表情叠加；"!" 用于压掉天线）
  var ACC = {
    hat: [
      BL,
      '......!..!......',
      '....opppppo.....',
      '...oppppppppo...',
      '.oooooooooooooo.',
    ].concat([BL, BL, BL, BL, BL, BL, BL, BL, BL, BL, BL]),
    phones: [
      BL,
      BL,
      BL,
      '...oooooooooo...',
      BL,
      BL,
      '.aaa........aaa.',
      '.aaa........aaa.',
      '.aaa........aaa.',
    ].concat([BL, BL, BL, BL, BL, BL, BL]),
    bow: [BL, '..aaaa.aa.aaaa..', '...aaaaaaaaaa...'].concat([
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
    ]),
    badge: [
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      BL,
      '....w...........',
      '....w...........',
      '...ooooo........',
      '...owawo........',
      '...ooooo........',
      BL,
      BL,
    ],
  };

  // 调色板
  var PAL = {
    hero: {
      o: '#0C0B23',
      w: '#F2EFFF',
      e: '#0C0B23',
      m: '#241C4A',
      a: '#C1BAFF',
      h: '#FFFFFF',
      b: '#7C6BE0',
      d: '#5344B8',
      l: '#9C90F0',
      p: '#FFC85C',
      c: '#6FE6D0',
      r: '#FF6B8A',
    },
    mate: {
      o: '#0A1A2E',
      w: '#F0F8FF',
      e: '#0A1A2E',
      m: '#12293F',
      a: '#A9CBFF',
      h: '#FFFFFF',
      b: '#4E86E8',
      d: '#2F5FB5',
      l: '#7FA9F5',
      p: '#FFC85C',
      c: '#6FE6D0',
      r: '#FF6B8A',
    },
    rival: {
      o: '#2A0F1E',
      w: '#FFF1F6',
      e: '#0A1A2E',
      m: '#4A1730',
      a: '#FFC7DD',
      h: '#FFFFFF',
      b: '#E06C9F',
      d: '#B44B79',
      l: '#F494BE',
      p: '#FFC85C',
      c: '#6FE6D0',
      r: '#FF6B8A',
    },
    boss: {
      o: '#1A0208',
      w: '#FFE9EE',
      e: '#FFD166',
      m: '#3A0410',
      a: '#FF4D6D',
      h: '#FFD166',
      b: '#8E2036',
      d: '#5E0F22',
      l: '#C33A55',
      p: '#FFD166',
      c: '#FF4D6D',
      r: '#FF4D6D',
    },
  };

  /* ========================= 2. 24x24 动作画布 ========================= */

  var N = 24,
    OX = 4,
    OY = 3; // 本体左上角偏移；脚底线 y = 18
  var PALX = Object.assign({}, PAL.hero, {
    B: '#0B3A2C',
    G: '#FFD166',
    T: '#7DFFD0',
    S: '#FFFFFF',
  });

  var FEET_B = {
    stand: ['....oo....oo....', '...oppo..oppo...'],
    wide: ['...oo......oo...', '..oppo....oppo..'],
    close: ['.....oo..oo.....', '....oppo..oppo..'],
    step: ['....oo....oo....', '..oppo....oppo..'],
    tuck: ['................', '....oo......oo..'],
  };
  var FEET_A = {
    stand: ['....oo....oo....', '...oddo..oddo...'],
    wide: ['...oo......oo...', '..oddo....oddo..'],
    close: ['.....oo..oo.....', '....oddo..oddo..'],
    step: ['....oo....oo....', '..oddo....oddo..'],
    tuck: ['................', '....oo......oo..'],
  };

  var TAILS = [
    [
      [13, 9],
      [13, 10],
      [14, 11],
      [14, 12],
      [15, 13],
      [15, 14],
    ],
    [
      [13, 9],
      [14, 10],
      [14, 11],
      [15, 12],
      [15, 13],
      [15, 14],
    ],
    [
      [13, 10],
      [13, 11],
      [12, 12],
      [13, 13],
      [14, 14],
      [14, 15],
    ],
    [
      [13, 8],
      [14, 9],
      [14, 10],
      [15, 11],
      [15, 12],
      [14, 13],
    ],
  ];

  var PCB = ['GGGGGGGGGGGG', 'GBBBBBBBBBBG', 'GBBTBBBBTBGG', 'GBBBBBBBBBBG', 'GGGGGGGGGGGG'];
  var ZZZ = ['SS.', '.S.', 'SSS'];

  function bodyB() {
    var r = BASE.slice();
    r[15] = '...oppo..oppo...';
    return r;
  }

  function compose(base, ovs, extra) {
    var g = base.map(function (r) {
      return r.split('');
    });
    (ovs || []).forEach(function (ov) {
      if (!ov) return;
      for (var y = 0; y < ov.length; y++) {
        var row = ov[y];
        for (var x = 0; x < row.length; x++) {
          var c = row[x];
          if (c === '.') continue;
          if (c === '!') {
            g[y][x] = '.';
            continue;
          }
          g[y][x] = c;
        }
      }
    });
    (extra || []).forEach(function (p) {
      g[p[1]][p[0]] = p[2];
    });
    return g.map(function (r) {
      return r.join('');
    });
  }

  function put(g, rows, dx, dy) {
    for (var y = 0; y < rows.length; y++)
      for (var x = 0; x < rows[y].length; x++) {
        var c = rows[y][x];
        if (c === '.') continue;
        var gy = dy + y,
          gx = dx + x;
        if (gy >= 0 && gy < N && gx >= 0 && gx < N) g[gy][gx] = c;
      }
  }
  function putAt(g, x, y, c) {
    if (x >= 0 && x < N && y >= 0 && y < N) g[y][x] = c;
  }

  function squash16(rows) {
    return rows.slice(0, 8).concat(rows.slice(9), [rows[13]]);
  }
  function stretch16(rows) {
    return rows.slice(0, 8).concat([rows[7]], rows.slice(8, 15));
  }
  function tilt16(rows, n) {
    return rows.map(function (r, y) {
      return y < 11 && n ? new Array(n + 1).join('.') + r.slice(0, r.length - n) : r;
    });
  }

  /**
   * 组合出一帧 24x24 字符矩阵
   * @param {object} o expr/feet/tail/dy/dx/tilt/body/sq/props/spark/acc/extra
   */
  function frame(o) {
    o = o || {};
    var expr = o.expr || 'calm',
      feet = o.feet || 'stand',
      tail = o.tail || 0;
    var dy = o.dy || 0,
      dx = o.dx || 0,
      tilt = o.tilt || 0,
      body = o.body || 'b';
    var base = body === 'b' ? bodyB() : BASE;
    var ft = body === 'b' ? FEET_B : FEET_A;

    var ovs = [EXP[expr] || null];
    if (o.acc && ACC[o.acc]) ovs.push(ACC[o.acc]);
    var extra = o.extra || EXTRA[expr] || null;

    var rows = compose(base, ovs, extra);
    rows = rows.slice(0, 14).concat(ft[feet] || ft.stand);
    if (o.sq === 'squash') {
      rows = squash16(rows);
      rows = rows.slice(0, 14).concat(ft[feet]);
    } else if (o.sq === 'stretch') {
      rows = stretch16(rows);
      rows = rows.slice(0, 14).concat(ft[feet]);
    }
    if (tilt) rows = tilt16(rows, tilt);

    var g = new Array(N);
    for (var i = 0; i < N; i++) {
      g[i] = new Array(N);
      for (var j = 0; j < N; j++) g[i][j] = '.';
    }

    if (body === 'b') {
      TAILS[tail % TAILS.length].forEach(function (p) {
        putAt(g, OX + p[0], OY + p[1], 'c');
      });
    }
    put(g, rows, OX + dx, OY + dy);

    if (o.spark) {
      putAt(g, OX + 6, OY + 0, 'w');
      putAt(g, OX + 9, OY + 0, 'w');
    }

    (o.props || []).forEach(function (p) {
      var kind = p[0];
      if (kind === 'pcb') put(g, PCB, 6, p[2]);
      else if (kind === 'z') put(g, ZZZ, p[1], p[2]);
      else if (kind === 'star')
        [
          [0, -1],
          [-1, 0],
          [1, 0],
          [0, 1],
          [0, 0],
        ].forEach(function (d) {
          putAt(g, p[1] + d[0], p[2] + d[1], 'S');
        });
      else if (kind === 'sweat') {
        putAt(g, p[1], p[2], 'w');
        putAt(g, p[1], p[2] + 1, 'w');
      } else if (kind === 'glow')
        [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
        ].forEach(function (d) {
          putAt(g, p[1] + d[0], p[2] + d[1], 'T');
        });
    });

    return g.map(function (r) {
      return r.join('');
    });
  }

  /**
   * 动作表：存参数而不是存像素，所以运行时可以整体覆盖表情/配饰。
   * fps 为各动作的推荐播放速率。
   */
  var ACTIONS = {
    idle: {
      fps: 6,
      frames: [
        { expr: 'calm', feet: 'stand', tail: 0 },
        { expr: 'calm', feet: 'stand', tail: 1 },
        { expr: 'blink', feet: 'stand', tail: 0 },
        { expr: 'calm', feet: 'stand', tail: 2 },
      ],
    },
    walk: {
      fps: 8,
      frames: [
        { expr: 'calm', feet: 'stand', tail: 0 },
        { expr: 'calm', feet: 'wide', tail: 1, dy: -1 },
        { expr: 'calm', feet: 'stand', tail: 2 },
        { expr: 'calm', feet: 'close', tail: 1 },
      ],
    },
    run: {
      fps: 12,
      frames: [
        { expr: 'determined', feet: 'step', tail: 1, tilt: 1 },
        { expr: 'determined', feet: 'wide', tail: 2, dy: -1, tilt: 1 },
        { expr: 'determined', feet: 'tuck', tail: 3, dy: -2, tilt: 1 },
        { expr: 'determined', feet: 'wide', tail: 2, dy: -1, tilt: 1 },
        { expr: 'determined', feet: 'step', tail: 1, tilt: 1 },
        { expr: 'determined', feet: 'close', tail: 0 },
      ],
    },
    jump: {
      fps: 12,
      frames: [
        { expr: 'determined', feet: 'stand', tail: 0, sq: 'squash' },
        { expr: 'shocked', feet: 'tuck', tail: 3, dy: -3, sq: 'stretch' },
        { expr: 'shocked', feet: 'tuck', tail: 3, dy: -5 },
        { expr: 'shocked', feet: 'tuck', tail: 2, dy: -3 },
        { expr: 'determined', feet: 'wide', tail: 0, sq: 'squash' },
        { expr: 'calm', feet: 'stand', tail: 0 },
      ],
    },
    hit: {
      fps: 10,
      frames: [
        { expr: 'shocked', feet: 'tuck', tail: 2, dx: 2, dy: -2, props: [['star', 16, 6]] },
        { expr: 'sad', feet: 'wide', tail: 2, dx: 1 },
        { expr: 'determined', feet: 'stand', tail: 0 },
      ],
    },
    fall: {
      fps: 8,
      frames: [
        { expr: 'shocked', feet: 'tuck', tail: 3 },
        { expr: 'shocked', feet: 'tuck', tail: 2 },
        { expr: 'dizzy', feet: 'tuck', tail: 1 },
      ],
    },
    lift: {
      fps: 6,
      frames: [
        { expr: 'determined', feet: 'stand', tail: 0, props: [['pcb', 6, 4]] },
        { expr: 'determined', feet: 'stand', tail: 1, props: [['pcb', 6, 2]] },
        { expr: 'happy', feet: 'stand', tail: 2, props: [['pcb', 6, 0]] },
        { expr: 'happy', feet: 'stand', tail: 3, dy: -1, props: [['pcb', 6, 0]] },
      ],
    },
    carry: {
      fps: 8,
      frames: [
        { expr: 'determined', feet: 'wide', tail: 1, dy: -1, props: [['pcb', 6, 9]] },
        { expr: 'determined', feet: 'stand', tail: 2, props: [['pcb', 6, 10]] },
        { expr: 'determined', feet: 'close', tail: 1, dy: -1, props: [['pcb', 6, 9]] },
        { expr: 'determined', feet: 'stand', tail: 0, props: [['pcb', 6, 10]] },
      ],
    },
    sleep: {
      fps: 3,
      frames: [
        { expr: 'sleep', feet: 'stand', tail: 0, props: [['z', 17, 8]] },
        { expr: 'sleep', feet: 'stand', tail: 1, props: [['z', 18, 5]] },
        { expr: 'sleep', feet: 'stand', tail: 0, props: [['z', 19, 2]] },
      ],
    },
    cheer: {
      fps: 8,
      frames: [
        { expr: 'happy', feet: 'stand', tail: 2, props: [['pcb', 6, 2]] },
        { expr: 'happy', feet: 'tuck', tail: 3, dy: -3, props: [['pcb', 6, 0]] },
        { expr: 'happy', feet: 'stand', tail: 2, props: [['pcb', 6, 2]] },
        { expr: 'happy', feet: 'wide', tail: 0, props: [['pcb', 6, 3]] },
      ],
    },
    absorb: {
      fps: 8,
      frames: [
        { expr: 'determined', feet: 'stand', tail: 0, spark: true },
        { expr: 'determined', feet: 'stand', tail: 1, spark: true, props: [['glow', 15, 2]] },
        { expr: 'happy', feet: 'stand', tail: 3, spark: true, props: [['glow', 15, 1]] },
      ],
    },
    joy: {
      fps: 8,
      frames: [
        { expr: 'happy', feet: 'stand', tail: 0 },
        { expr: 'happy', feet: 'stand', tail: 1 },
        { expr: 'happy', feet: 'stand', tail: 3 },
        { expr: 'happy', feet: 'stand', tail: 2 },
      ],
    },
    /* --- 心情专用动作 --- */
    // 伤心：整体下沉 + 含胸，第 3 帧掉眼泪
    downcast: {
      fps: 4,
      frames: [
        { expr: 'sad', feet: 'stand', tail: 0, dy: 1, sq: 'squash' },
        { expr: 'sad', feet: 'stand', tail: 1, dy: 1, sq: 'squash' },
        { expr: 'cry', feet: 'stand', tail: 0, dy: 2, sq: 'squash' },
        { expr: 'sad', feet: 'stand', tail: 2, dy: 1, sq: 'squash' },
      ],
    },
    // 生气：原地左右发抖
    fume: {
      fps: 10,
      frames: [
        { expr: 'angry', feet: 'stand', tail: 0, dx: -1 },
        { expr: 'angry', feet: 'stand', tail: 1, dx: 1 },
        { expr: 'angry', feet: 'stand', tail: 2, dx: -1 },
        { expr: 'angry', feet: 'stand', tail: 1, dx: 1 },
      ],
    },
    // 悬空晃悠：被鼠标拎起来时播放（拖动中）
    dangle: {
      fps: 8,
      frames: [
        { expr: 'shocked', feet: 'tuck', tail: 2, dy: -2 },
        { expr: 'shocked', feet: 'tuck', tail: 3, dy: -3 },
        { expr: 'shocked', feet: 'tuck', tail: 1, dy: -2 },
        { expr: 'shocked', feet: 'tuck', tail: 0, dy: -1 },
      ],
    },
  };

  var ACTION_ZH = {
    idle: '待机呼吸',
    walk: '行走',
    run: '奔跑',
    jump: '跳跃',
    hit: '被击中',
    fall: '坠落',
    lift: '举起板子',
    carry: '抱着板跑',
    sleep: '打盹',
    cheer: '欢呼举板',
    absorb: '吸收电流',
    joy: '开心抖动',
    downcast: '垂头丧气',
    fume: '气得发抖',
    dangle: '被拎起悬空',
  };

  /* ---------------- 心情（= 表情 + 动作 + 语速 的组合套餐） ----------------
     心情是比表情更高的一层：一次 mood("angry") 会同时换脸、换动作、换节奏。
     expr/action 之外的字段：
       fps   动作播放速度（null = 用动作自带默认）
       fx    嘴/眼之外的附加效果名，仅供业务层读取
       line  建议台词（业务层可直接用，也可覆盖）
     临时心情：mood("happy", 2000) 会在 2 秒后回到 back 指定的心情。
  ---------------------------------------------------------------------- */
  /* 心情 = 情绪套餐：脸 + 动作 + 节奏 + 台词
   * faces 是该心情可用的几种脸（第一个为默认）。情绪类的脸都归到某个心情下，
   * 不在外部单独暴露，避免「表情」和「心情」两组里出现重复的平静/开心/生气。 */
  var MOODS = {
    calm: {
      zh: '平静',
      expr: 'calm',
      action: 'idle',
      fps: null,
      fx: null,
      faces: ['calm', 'smug'],
      line: '今天想做点什么？一个零件，还是一场小小的革命？',
    },
    happy: {
      zh: '开心',
      expr: 'happy',
      action: 'joy',
      fps: 9,
      fx: 'star',
      faces: ['happy'],
      line: '成了！这次真的成了。',
    },
    think: {
      zh: '思考',
      expr: 'thinking',
      action: 'absorb',
      fps: 7,
      fx: null,
      faces: ['thinking'],
      line: '让我算算……这个倒角可以更漂亮。',
    },
    angry: {
      zh: '生气',
      expr: 'angry',
      action: 'fume',
      fps: 10,
      fx: null,
      faces: ['angry'],
      line: '这里有个短路，我闻到了。',
    },
    sad: {
      zh: '伤心',
      expr: 'sad',
      action: 'downcast',
      fps: 4,
      fx: null,
      faces: ['sad', 'cry'],
      line: '板子画废了……不过，再来一次就是了。',
    },
  };
  var MOOD_ZH = {};

  /* 状态表情：不属于任何情绪，是「临时状态」，单独一组（不进心情） */
  var STATE_FACES = [
    ['determined', '专注'],
    ['shocked', '惊讶'],
    ['dizzy', '发晕'],
    ['sleep', '打盹'],
  ];
  /* 脸 → 所属心情（自由模式下反查用） */
  var FACE_MOOD = {};
  Object.keys(MOODS).forEach(function (k) {
    (MOODS[k].faces || [MOODS[k].expr]).forEach(function (f) {
      FACE_MOOD[f] = k;
    });
  });
  Object.keys(MOODS).forEach(function (k) {
    MOOD_ZH[k] = MOODS[k].zh;
  });

  // 组合覆盖：让任意动作都可用指定表情重演
  function frameOf(action, i, over) {
    var act = ACTIONS[action] || ACTIONS.idle;
    var p = act.frames[i % act.frames.length];
    if (over) {
      p = Object.assign({}, p);
      if (over.expr) p.expr = over.expr;
      if (over.acc !== undefined) p.acc = over.acc;
      if (over.body) p.body = over.body;
    } else if (p.body === undefined) p.body = 'b';
    return frame(p);
  }

  /* ============================== 3. 绘制 ============================== */

  function palette(name) {
    // 既收配色名（'hero' / 'mate' …），也收 derivePalette() 出来的调色板对象；
    // 以前只认字符串，传对象会静默回落到 hero，颜色看起来"没生效"。
    if (name && typeof name === 'object') return Object.assign({}, PALX, name);
    var p = PAL[name || 'hero'] || PAL.hero;
    return Object.assign({}, PALX, p);
  }

  /* ------------------------------------------------------------------
   * 眼神跟随：把「瞳孔」在眼白范围内整体平移（±1 像素）
   * 做法——扫描网格里由 w（眼白）+ e（瞳）组成的连通块当作眼睛，
   * 再按注视方向把块内所有 e 平移一格；新位置若超出眼白则自动回退。
   * 这样能自适应任意表情 / squash / tilt 后的变形，无需逐表情标注。
   * ------------------------------------------------------------------ */
  function eyeBlocks(rows) {
    var n = rows.length,
      m = rows[0].length,
      seen = {},
      out = [];
    function isEye(c) {
      return c === 'w' || c === 'e';
    }
    var D = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ];
    for (var y = 0; y < n; y++) {
      for (var x = 0; x < m; x++) {
        if (!isEye(rows[y][x]) || seen[y + ',' + x]) continue;
        var stack = [[x, y]],
          b = { w: [], e: [] };
        seen[y + ',' + x] = 1;
        while (stack.length) {
          var p = stack.pop(),
            px = p[0],
            py = p[1];
          (rows[py][px] === 'e' ? b.e : b.w).push([px, py]);
          for (var k = 0; k < 4; k++) {
            var nx = px + D[k][0],
              ny = py + D[k][1];
            if (nx < 0 || ny < 0 || nx >= m || ny >= n) continue;
            if (seen[ny + ',' + nx] || !isEye(rows[ny][nx])) continue;
            seen[ny + ',' + nx] = 1;
            stack.push([nx, ny]);
          }
        }
        // 眼白太少、或整块过大（不是眼睛）都跳过
        if (b.e.length && b.w.length >= 3 && b.w.length + b.e.length <= 14) out.push(b);
      }
    }
    return out;
  }

  function applyGaze(rows, gx, gy) {
    gx = gx || 0;
    gy = gy || 0;
    if (!gx && !gy) return rows;
    var blocks = eyeBlocks(rows);
    if (!blocks.length) return rows;

    // 候选偏移按「与理想方向的接近程度」排序，取第一个不越界的
    var cands = [];
    for (var dx = -1; dx <= 1; dx++) {
      for (var dy = -1; dy <= 1; dy++) {
        var ex = dx - gx,
          ey = dy - gy;
        cands.push([dx, dy, ex * ex + ey * ey]);
      }
    }
    cands.sort(function (a, b) {
      return a[2] - b[2];
    });

    var g = rows.map(function (r) {
      return r.split('');
    });
    var changed = false;
    for (var bi = 0; bi < blocks.length; bi++) {
      var b = blocks[bi],
        ok = false;
      var inBlock = {};
      b.w.concat(b.e).forEach(function (p) {
        inBlock[p[0] + ',' + p[1]] = 1;
      });
      for (var ci = 0; ci < cands.length && !ok; ci++) {
        var ddx = cands[ci][0],
          ddy = cands[ci][1];
        if (!ddx && !ddy) break; // 最优解就是不动
        var fit = true;
        for (var ei = 0; ei < b.e.length; ei++) {
          if (!inBlock[b.e[ei][0] + ddx + ',' + (b.e[ei][1] + ddy)]) {
            fit = false;
            break;
          }
        }
        if (!fit) continue;
        b.e.forEach(function (p) {
          g[p[1]][p[0]] = 'w';
        });
        b.e.forEach(function (p) {
          g[p[1] + ddy][p[0] + ddx] = 'e';
        });
        ok = true;
        changed = true;
      }
    }
    return changed
      ? g.map(function (r) {
          return r.join('');
        })
      : rows;
  }

  function draw(ctx, rows, opts) {
    opts = opts || {};
    var scale = opts.scale || 6,
      pal = opts.pal || PALX;
    var ox = opts.ox || 0,
      oy = opts.oy || 0;
    var cachePrev = ctx.fillStyle;
    for (var y = 0; y < rows.length; y++) {
      var row = rows[y];
      for (var x = 0; x < row.length; x++) {
        var ch = row[x];
        if (ch === '.' || ch === '!') continue;
        var col = pal[ch];
        if (!col) continue;
        ctx.fillStyle = col;
        ctx.fillRect((x + ox) * scale, (y + oy) * scale, scale, scale);
      }
    }
    ctx.fillStyle = cachePrev;
  }

  /** 生成一张离屏 canvas（{scale, palette, action, expr, acc, frame}） */
  function toCanvas(o) {
    o = o || {};
    var scale = o.scale || 6;
    var rows =
      o.rows ||
      frameOf(o.action || 'idle', o.frame || 0, { expr: o.expr, acc: o.acc, body: o.body });
    var cv =
      typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(N * scale, N * scale)
        : Object.assign(document.createElement('canvas'), { width: N * scale, height: N * scale });
    var ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    draw(ctx, rows, { scale: scale, pal: palette(o.palette) });
    return cv;
  }

  function toDataURL(o) {
    var cv = toCanvas(o);
    return cv.convertToDataURL ? cv.convertToDataURL('image/png') : cv.toDataURL('image/png');
  }

  /** 静态帧转 SVG（可内联做 favicon / 邮件签名 / 打印） */
  function toSVG(o) {
    o = o || {};
    var rows =
      o.rows ||
      frameOf(o.action || 'idle', o.frame || 0, { expr: o.expr, acc: o.acc, body: o.body });
    var pal = palette(o.palette),
      s = N;
    // 同行同色合并成一个 rect，节点数更少
    var out = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        s +
        '" height="' +
        s +
        '" viewBox="0 0 ' +
        s +
        ' ' +
        s +
        '" shape-rendering="crispEdges">',
    ];
    for (var y = 0; y < rows.length; y++) {
      var run = null;
      for (var x = 0; x <= rows[y].length; x++) {
        var ch = rows[y][x];
        var col = (ch && pal[ch]) || null;
        if (run && col === run.col) {
          run.w++;
          continue;
        }
        if (run)
          out.push(
            '<rect x="' +
              run.x +
              '" y="' +
              y +
              '" width="' +
              run.w +
              '" height="1" fill="' +
              run.col +
              '"/>'
          );
        run = col ? { x: x, w: 1, col: col } : null;
      }
    }
    out.push('</svg>');
    return out.join('');
  }

  /* ============================== 4. 动画实例 ============================== */

  var raf =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame.bind(null)
      : function () {
          return 0;
        };
  var caf =
    typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame.bind(null) : function () {};

  function prefersReducedMotion() {
    return (
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function Mascot(el, opts) {
    opts = opts || {};
    if (typeof el === 'string') el = document.querySelector(el);
    if (!el) throw new Error('XiaoIn: 找不到目标元素');
    this.el = el;
    this.ctx = el.getContext('2d');
    this.scale = opts.scale || 6;
    this.paletteName = opts.palette || 'hero';
    this.pal = palette(this.paletteName);
    this.fps = opts.fps || null;
    this.action = opts.action || 'idle';
    this.autoplay = opts.autoplay !== false;
    this.respectMotion = opts.respectMotion !== false;
    this.over = { expr: opts.expr || null, acc: opts.acc || null, body: opts.body || 'b' };
    this.flip = !!opts.flip;
    // 注视：gx/gy ∈ [-1,1]，负=左/上
    this.gaze = { x: 0, y: 0 };
    this.gazeTo = { x: 0, y: 0 };
    this.gazeR = opts.gazeR || 170; // 鼠标到这个距离即满偏
    this._gazeRaf = 0;
    this.i = 0;
    this.acc_t = 0;
    this.last = 0;
    this._loop = true;
    this._rafId = 0;
    this.onFrameEnd = null;
    this.resize(this.scale);
    if (this.autoplay) this.start();
  }

  Mascot.prototype.resize = function (scale) {
    if (scale) this.scale = scale;
    var dpr = Math.min(typeof devicePixelRatio === 'number' ? devicePixelRatio : 1, 3);
    var px = N * this.scale;
    this.el.width = Math.round(px * dpr);
    this.el.height = Math.round(px * dpr);
    this.el.style.width = px + 'px';
    this.el.style.height = px + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.imageSmoothingEnabled = false;
    this.drawCurrent();
    return this;
  };

  Mascot.prototype.setScale = function (s) {
    return this.resize(s);
  };
  Mascot.prototype.setPalette = function (name) {
    this.paletteName = name;
    this.pal = palette(name);
    this.drawCurrent();
    return this;
  };
  /** 临时/持续覆盖表情。ms 缺省则永久，传 ms 到时自动恢复动作自带表情 */
  Mascot.prototype.setExpression = function (expr, ms) {
    this.over.expr = expr;
    if (ms) {
      clearTimeout(this._tExpr);
      var self = this;
      this._tExpr = setTimeout(function () {
        self.over.expr = null;
      }, ms);
    }
    this.drawCurrent();
    return this;
  };
  Mascot.prototype.clearExpression = function () {
    this.over.expr = null;
    this.drawCurrent();
    return this;
  };
  Mascot.prototype.setAccessory = function (acc) {
    this.over.acc = acc;
    this.drawCurrent();
    return this;
  };
  Mascot.prototype.setVariant = function (body) {
    this.over.body = body === 'a' ? 'a' : 'b';
    this.drawCurrent();
    return this;
  };

  /** 切心情：一次性换「表情 + 动作 + 语速」，返回套餐里的建议台词 */
  Mascot.prototype.mood = function (name, ms, backTo, face) {
    var m = MOODS[name];
    if (!m) return null;
    this._mood = name;
    this._moodBack = backTo || 'calm';
    this.fps = m.fps || null;
    // face：该心情的另一种脸（见 MOODS[x].faces），不传则用默认脸
    this.over.expr = face && (m.faces || []).indexOf(face) >= 0 ? face : m.expr;
    if (ms) {
      clearTimeout(this._tMood);
      var self = this;
      this._tMood = setTimeout(function () {
        if (self._moodBack && MOODS[self._moodBack]) self.mood(self._moodBack);
      }, ms);
    } else {
      clearTimeout(this._tMood);
    }
    this.play(m.action);
    if (this.onMood) this.onMood(name, m);
    return m.line;
  };
  /** 当前心情名（未设过则为 null） */
  Mascot.prototype.getMood = function () {
    return this._mood || null;
  };
  /** 取某心情的建议台词，不想用就自己写 */
  Mascot.moodLine = function (name) {
    return MOODS[name] ? MOODS[name].line : '';
  };

  Mascot.prototype.play = function (action, o) {
    o = o || {};
    this.action = ACTIONS[action] ? action : 'idle';
    this._loop = o.loop !== false;
    this.i = 0;
    this.acc_t = 0;
    this.drawCurrent();
    return this;
  };
  /** 播一次后自动回到 backTo（默认 idle） */
  Mascot.prototype.once = function (action, backTo, cb) {
    if (!ACTIONS[action]) return this;
    this.play(action, { loop: false });
    if (backTo !== false) this._backTo = backTo || 'idle';
    this.onFrameEnd = cb || null;
    return this;
  };

  Mascot.prototype._fps = function () {
    return this.fps || (ACTIONS[this.action] ? ACTIONS[this.action].fps : 8);
  };

  Mascot.prototype.drawCurrent = function () {
    var ctx = this.ctx,
      px = N * this.scale;
    ctx.clearRect(0, 0, px, px);
    ctx.save();
    if (this.flip) {
      ctx.translate(px, 0);
      ctx.scale(-1, 1);
    }
    var rows = frameOf(this.action, this.i, {
      expr: this.over.expr || undefined,
      acc: this.over.acc || undefined,
      body: this.over.body,
    });
    if (this.gaze.x || this.gaze.y) rows = applyGaze(rows, this.gaze.x, this.gaze.y);
    draw(ctx, rows, { scale: this.scale, pal: this.pal });
    ctx.restore();
    return this;
  };

  /* ---------- 眼神跟随 ---------- */

  /** 直接设置注视方向，gx/gy ∈ [-1,1]（-1 = 左 / 上） */
  Mascot.prototype.setGaze = function (gx, gy) {
    this.gazeTo.x = Math.max(-1, Math.min(1, gx || 0));
    this.gazeTo.y = Math.max(-1, Math.min(1, gy || 0));
    this._gazeEase(true);
    return this;
  };
  Mascot.prototype.clearGaze = function () {
    return this.setGaze(0, 0);
  };

  /** 让眼睛看向页面上的某个点（clientX/clientY） */
  Mascot.prototype.lookAt = function (clientX, clientY) {
    var r = this.el.getBoundingClientRect();
    var cx = r.left + r.width / 2,
      cy = r.top + r.height * 0.42; // 眼睛略高于中心
    var dx = clientX - cx,
      dy = clientY - cy;
    var d = Math.sqrt(dx * dx + dy * dy) || 1;
    var k = Math.min(1, d / this.gazeR);
    return this.setGaze((dx / d) * k, (dy / d) * k);
  };

  /** 缓动逼近目标注视点；step=true 时立即启动缓动循环 */
  Mascot.prototype._gazeEase = function (step) {
    var self = this;
    if (step && !this._gazeRaf && typeof raf === 'function') {
      var loop = function () {
        var g = self.gaze,
          t = self.gazeTo;
        var nx = g.x + (t.x - g.x) * 0.22,
          ny = g.y + (t.y - g.y) * 0.22;
        var qx = Math.round(nx * 4) / 4,
          qy = Math.round(ny * 4) / 4; // 量化，避免无意义重绘
        if (Math.abs(nx - t.x) < 0.01 && Math.abs(ny - t.y) < 0.01) {
          nx = t.x;
          ny = t.y;
        }
        if (qx !== g.x || qy !== g.y) {
          g.x = qx;
          g.y = qy;
          self.drawCurrent();
        } else {
          g.x = nx;
          g.y = ny;
        }
        var idle = Math.abs(t.x - g.x) < 0.02 && Math.abs(t.y - g.y) < 0.02;
        if (idle && !self._follow) {
          self._gazeRaf = 0;
          return;
        }
        if (self._gazeRaf) self._gazeRaf = raf(loop);
      };
      this._gazeRaf = raf(loop);
    }
    return this;
  };

  /**
   * 跟随鼠标：{ root, radius, moveOnly }
   * root 默认 document；radius 默认 170px（鼠标离这么远即满偏）
   */
  Mascot.prototype.followCursor = function (o) {
    var self = this;
    this.unfollow();
    o = o || {};
    this.gazeR = o.radius || this.gazeR;
    var root = o.root || document;
    this._followRoot = root === document ? null : root;
    this._follow = function (e) {
      self.lookAt(e.clientX, e.clientY);
    };
    root.addEventListener('pointermove', this._follow, { passive: true });
    root.addEventListener('mousemove', this._follow, { passive: true });
    return this;
  };
  Mascot.prototype.unfollow = function () {
    if (!this._follow) return this;
    if (this._followRoot) {
      this._followRoot.removeEventListener('pointermove', this._follow);
      this._followRoot.removeEventListener('mousemove', this._follow);
    }
    document.removeEventListener('pointermove', this._follow);
    document.removeEventListener('mousemove', this._follow);
    this._follow = null;
    this._followRoot = null;
    return this;
  };

  Mascot.prototype.tick = function (dtMs) {
    this.acc_t += dtMs;
    var step = 1000 / this._fps();
    if (this.acc_t < step) return;
    var nf = Math.floor(this.acc_t / step);
    this.acc_t -= nf * step;
    var len = ACTIONS[this.action].frames.length;
    for (var k = 0; k < nf; k++) {
      this.i++;
      if (this.i >= len) {
        if (this._loop) {
          this.i = 0;
        } else {
          this.i = len - 1;
          var back = this._backTo;
          this._backTo = null;
          var cb = this.onFrameEnd;
          this.onFrameEnd = null;
          this.play(back || 'idle');
          if (cb) cb(this);
          return;
        }
      }
    }
    this.drawCurrent();
  };

  Mascot.prototype.start = function () {
    if (this._rafId) return this;
    if (this.respectMotion && prefersReducedMotion()) {
      this.drawCurrent();
      return this;
    }
    var self = this,
      last = 0;
    var loop = function (t) {
      var dt = last ? Math.min(t - last, 250) : 16;
      last = t;
      self.tick(dt);
      self._rafId = raf(loop);
    };
    this._rafId = raf(loop);
    return this;
  };
  Mascot.prototype.stop = function () {
    if (this._rafId) {
      caf(this._rafId);
      this._rafId = 0;
    }
    return this;
  };
  Mascot.prototype.destroy = function () {
    this.unfollow();
    this.undraggable();
    if (this._gazeRaf) {
      caf(this._gazeRaf);
      this._gazeRaf = 0;
    }
    return this.stop();
  };
  Mascot.prototype.toDataURL = function (scale) {
    return toDataURL({
      scale: scale || this.scale,
      palette: this.paletteName,
      action: this.action,
      frame: this.i,
      expr: this.over.expr,
      acc: this.over.acc,
      body: this.over.body,
    });
  };

  /* ---------- 拖拽 ---------- */

  function _clamp(v, a, b) {
    return v < a ? a : v > b ? b : v;
  }

  function _containRect(c) {
    if (!c) return null;
    if (c === 'viewport' || c === true) {
      return {
        left: 0,
        top: 0,
        right: typeof innerWidth === 'number' ? innerWidth : 0,
        bottom: typeof innerHeight === 'number' ? innerHeight : 0,
      };
    }
    if (c === 'parent') c = this.el.parentNode;
    if (!c || !c.getBoundingClientRect) return null;
    var r = c.getBoundingClientRect();
    // 容器被隐藏（display:none）时 rect 为 0，此时不做钳制，否则会把位置锁死在 0
    if (!r.width && !r.height) return null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }

  /**
   * 让宿主元素可拖动（transform 位移，不影响布局）
   * 拖动中自动播放 dangle（被拎起悬空），松手落地弹一下并回到原动作。
   *  opts:
   *   host        被移动的元素（默认 this.el）
   *   handle      拖拽把手（默认 host）
   *   contain     'viewport' | 'parent' | 元素，限制范围
   *   snap        松手后吸附到最近边缘
   *   snapPad     吸附后与边缘的距离（默认 12）
   *   axis        'x' | 'y' 单轴拖动
   *   action/back 拖动中的动作 / 松手后回到的动作
   *   expr        拖动中的表情（默认 shocked）
   *   persist     localStorage 的 key，记住位置
   *   onStart/onMove/onEnd 回调
   */
  Mascot.prototype.draggable = function (o) {
    var self = this;
    this.undraggable();
    o = o || {};
    var host = o.host || this.el;
    var handle = o.handle || host;
    var d = {
      host: host,
      handle: handle,
      contain: o.contain || null,
      snap: !!o.snap,
      snapPad: o.snapPad == null ? 12 : o.snapPad,
      axis: o.axis || null,
      action: o.action || 'dangle',
      back: o.back,
      expr: o.expr || 'shocked',
      persist: o.persist || null,
      onStart: o.onStart,
      onMove: o.onMove,
      onEnd: o.onEnd,
      tx: 0,
      ty: 0,
      rx: 0,
      ry: 0,
      sx: 0,
      sy: 0,
      ox: 0,
      oy: 0,
      on: false,
      moved: false,
      prevAction: null,
      prevExpr: null,
      cursor: o.cursor !== false,
    };
    this._drag = d;

    if (d.cursor) {
      host.style.cursor = 'grab';
      host.style.touchAction = 'none';
    }
    if (d.persist) {
      try {
        var sv = JSON.parse(localStorage.getItem(d.persist) || 'null');
        if (sv) {
          d.tx = sv.x || 0;
          d.ty = sv.y || 0;
          place();
        }
      } catch (e) {}
    }

    function place() {
      d.tx = Math.round(d.tx);
      d.ty = Math.round(d.ty);
      d.rx = d.tx;
      d.ry = d.ty; // 记录已渲染偏移（rect 会随之变化）
      host.style.transform = 'translate3d(' + d.tx + 'px,' + d.ty + 'px,0)';
    }
    function baseBox() {
      var r = host.getBoundingClientRect();
      return { l: r.left - (d.rx || 0), t: r.top - (d.ry || 0), w: r.width, h: r.height };
    }
    function clampPos() {
      var c = _containRect.call(self, d.contain);
      if (!c) return;
      var b = baseBox();
      var minX = c.left - b.l,
        maxX = c.right - b.w - b.l;
      var minY = c.top - b.t,
        maxY = c.bottom - b.h - b.t;
      if (minX > maxX) {
        d.tx = (c.left + c.right) / 2 - b.w / 2 - b.l;
      } else {
        d.tx = _clamp(d.tx, minX, maxX);
      }
      if (minY > maxY) {
        d.ty = (c.top + c.bottom) / 2 - b.h / 2 - b.t;
      } else {
        d.ty = _clamp(d.ty, minY, maxY);
      }
    }
    function doSnap() {
      var c = _containRect.call(self, d.contain);
      if (!c) return;
      var b = baseBox();
      var dL = Math.abs(b.l + d.tx - c.left),
        dR = Math.abs(c.right - (b.l + b.w + d.tx));
      var dT = Math.abs(b.t + d.ty - c.top),
        dB = Math.abs(c.bottom - (b.t + b.h + d.ty));
      var m = Math.min(dL, dR, dT, dB);
      if (m === dL) d.tx = c.left + d.snapPad - b.l;
      else if (m === dR) d.tx = c.right - b.w - d.snapPad - b.l;
      else if (m === dT) d.ty = c.top + d.snapPad - b.t;
      else d.ty = c.bottom - b.h - d.snapPad - b.t;
    }

    d._down = function (e) {
      if (e.button != null && e.button > 0) return;
      d.on = true;
      d.moved = false;
      d.sx = e.clientX;
      d.sy = e.clientY;
      d.ox = d.tx;
      d.oy = d.ty;
      d.prevAction = self.action;
      d.prevExpr = self.over.expr;
      try {
        if (handle.setPointerCapture && e.pointerId != null) handle.setPointerCapture(e.pointerId);
      } catch (err) {}
      host.setAttribute('data-dragging', '1');
      if (d.cursor) host.style.cursor = 'grabbing';
      if (d.expr) self.setExpression(d.expr);
      self.play(d.action);
      if (d.onStart) d.onStart(self, d);
      if (e.preventDefault) e.preventDefault();
    };
    d._move = function (e) {
      if (!d.on) return;
      var dx = e.clientX - d.sx,
        dy = e.clientY - d.sy;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      d.moved = true;
      d.tx = d.ox + (d.axis === 'y' ? 0 : dx);
      d.ty = d.oy + (d.axis === 'x' ? 0 : dy);
      clampPos();
      place();
      if (d.onMove) d.onMove(self, d.tx, d.ty);
      if (e.preventDefault) e.preventDefault();
    };
    d._up = function (e) {
      if (!d.on) return;
      d.on = false;
      host.removeAttribute('data-dragging');
      if (d.cursor) host.style.cursor = 'grab';
      if (!d.moved) {
        // 没移动 = 点击，不当拖动处理
        self.clearExpression();
        self.play(d.prevAction || 'idle');
        return;
      }
      if (d.snap) {
        doSnap();
        clampPos();
        place();
      }
      self.clearExpression();
      // 拖完的那次 click 不外溢（避免误触发“摸头”等点击行为）
      host.addEventListener(
        'click',
        function (ev) {
          ev.stopPropagation();
          ev.preventDefault();
        },
        { capture: true, once: true }
      );
      // 松手：落地弹一下再回到原动作
      self.once('jump', d.back || d.prevAction || 'idle');
      if (d.persist) {
        try {
          localStorage.setItem(d.persist, JSON.stringify({ x: d.tx, y: d.ty }));
        } catch (err) {}
      }
      if (d.onEnd) d.onEnd(self, d.tx, d.ty);
    };

    handle.addEventListener('pointerdown', d._down);
    (typeof window !== 'undefined' ? window : handle).addEventListener('pointermove', d._move);
    (typeof window !== 'undefined' ? window : handle).addEventListener('pointerup', d._up);
    (typeof window !== 'undefined' ? window : handle).addEventListener('pointercancel', d._up);
    return this;
  };

  /** 回到初始位置（并清除持久化） */
  Mascot.prototype.resetPosition = function () {
    if (!this._drag) return this;
    var d = this._drag;
    d.tx = 0;
    d.ty = 0;
    d.rx = 0;
    d.ry = 0;
    d.host.style.transform = '';
    if (d.persist) {
      try {
        localStorage.removeItem(d.persist);
      } catch (e) {}
    }
    return this;
  };
  Mascot.prototype.undraggable = function () {
    var d = this._drag;
    if (!d) return this;
    var w = typeof window !== 'undefined' ? window : d.handle;
    d.handle.removeEventListener('pointerdown', d._down);
    w.removeEventListener('pointermove', d._move);
    w.removeEventListener('pointerup', d._up);
    w.removeEventListener('pointercancel', d._up);
    if (d.cursor) {
      d.host.style.cursor = '';
      d.host.style.touchAction = '';
    }
    this._drag = null;
    return this;
  };

  /* ============================== 5. 主题联动 ============================== */

  /* --- 颜色工具 --- */
  function _rgbOf(hex) {
    var h = String(hex || '')
      .trim()
      .replace('#', '');
    if (h.length === 3)
      h = h.replace(/./g, function (c) {
        return c + c;
      });
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return [124, 107, 224];
    var n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function _hexOf(r, g, b) {
    var c = function (v) {
      return ('0' + Math.max(0, Math.min(255, Math.round(v))).toString(16)).slice(-2);
    };
    return '#' + c(r) + c(g) + c(b);
  }
  function _toHsl(hex) {
    var c = _rgbOf(hex),
      r = c[0] / 255,
      g = c[1] / 255,
      b = c[2] / 255;
    var mx = Math.max(r, g, b),
      mn = Math.min(r, g, b),
      h = 0,
      s = 0,
      l = (mx + mn) / 2;
    if (mx !== mn) {
      var d = mx - mn;
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return [h, s, l];
  }
  function _hsl(h, s, l) {
    h = ((h % 1) + 1) % 1;
    s = Math.max(0, Math.min(1, s));
    l = Math.max(0, Math.min(1, l));
    if (s === 0) return _hexOf(l * 255, l * 255, l * 255);
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s,
      p = 2 * l - q;
    var f = function (t) {
      t = ((t % 1) + 1) % 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 0.5) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return _hexOf(f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255);
  }
  function mix(a, b, t) {
    var A = _rgbOf(a),
      B = _rgbOf(b);
    return _hexOf(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
  }
  function lum(hex) {
    var c = _rgbOf(hex).map(function (v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(a, b) {
    var l1 = lum(a),
      l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  /**
   * 从「站点主题 token」派生整套像素调色板。
   * 只需要两个颜色就能工作：ink（强调色）和 paper（背景色），
   * 其余自动补全；也接受 accent/accent2/bg/error/success 等别名。
   *
   * 派生规则：
   *   body 主色压到 L∈[.44,.68]，避免浅色主题下糊成一片、深色主题下发死
   *   描边 取主色 hue 的近黑；若与背景对比 < 1.9 则整体翻亮（深背景 scheme）
   *   眼白 浅背景微混背景（避免纯白刺眼），深背景用 #F2F1FF
   *   焊盘脚/PCB 用 accent2，尾巴用 success，汗滴用 error —— 全部来自站点语义色
   */
  function derivePalette(o) {
    o = o || {};
    var ink = o.ink || o.accent || o['accent-primary'] || '#2563eb';
    var paper = o.paper || o.bg || o['bg-primary'] || '#f7f3ea';
    var a2 = o.accent2 || o['accent-secondary'] || mix(ink, '#7DFFD0', 0.35);
    var ok = o.success || o['color-success'] || '#46a758';
    var err = o.error || o['color-error'] || '#e5484d';

    var H = _toHsl(ink),
      h = H[0],
      s = H[1],
      l = H[2];
    var dark = lum(paper) < 0.36;

    var bl = Math.min(0.68, Math.max(0.44, l));
    var bs = Math.min(0.78, Math.max(0.26, s));
    var b = _hsl(h, bs, bl);
    var d = _hsl(h, bs * 0.98, Math.max(0.24, bl - 0.17));
    var lg = _hsl(h, Math.min(0.9, bs * 0.85), Math.min(0.88, bl + 0.19));

    // 深色底：让轮廓渐进提亮到肉眼可辨（Synthwave 式发光描边），最多 14 步
    var deep = _hsl(h, Math.min(0.5, bs * 0.8), dark ? 0.13 : 0.15);
    var oC = deep,
      guard = 0;
    while (contrast(oC, paper) < 2.2 && guard < 14) {
      oC = mix(oC, mix(paper, '#ffffff', 0.85), 0.18);
      guard++;
    }
    // 浅色底 + 过浅主色（如黄色主题）：压深保证五官可辨
    if (!dark && contrast(b, '#ffffff') < 1.35) {
      b = _hsl(h, bs, 0.52);
      d = _hsl(h, bs, 0.38);
      lg = _hsl(h, bs * 0.85, 0.68);
    }

    // 眼睛：眼珠只与眼白相邻，不接触背景 —— 所以只需保证「眼白 vs 身体」和「瞳 vs 眼白」
    // 主色过亮时自动反转成「深眼窝 + 亮瞳」，避免白眼睛贴在亮身体上消失
    var wC, eC;
    var wLight = dark ? '#F2F1FF' : mix('#FFFFFF', paper, 0.1);
    if (contrast(wLight, b) >= 1.8) {
      wC = wLight;
      eC = deep;
    } else {
      eC = dark ? '#FFFFFF' : mix('#FFFFFF', b, 0.08);
      var socket = mix(b, '#000000', 0.6),
        g2 = 0;
      while (contrast(socket, eC) < 3.2 && g2 < 14) {
        socket = mix(socket, '#000000', 0.12);
        g2++;
      }
      wC = socket;
    }

    // 附属件（焊盘脚 / 尾巴 / 天线尖）也要在背景上留得住
    var pC = _hsl(
      _toHsl(a2)[0],
      Math.min(0.85, _toHsl(a2)[1]),
      Math.min(0.68, Math.max(0.44, _toHsl(a2)[2]))
    );
    var pt = paper,
      g3 = 0;
    var pMix = lum(paper) > 0.5 ? '#ffffff' : '#ffffff';
    while (contrast(pC, pt) < 1.6 && g3 < 12) {
      pC = mix(pC, pMix, 0.14);
      g3++;
    }
    var cC = _hsl(
      _toHsl(ok)[0],
      Math.min(0.8, _toHsl(ok)[1]),
      Math.min(0.72, Math.max(0.42, _toHsl(ok)[2]))
    );
    var g4 = 0;
    while (contrast(cC, pt) < 1.5 && g4 < 12) {
      cC = mix(cC, '#ffffff', 0.14);
      g4++;
    }

    var hC = '#FFFFFF';
    if (contrast(hC, paper) < 1.35) hC = mix(hC, ink, 0.42);

    return Object.assign({}, PALX, {
      b: b,
      d: d,
      l: lg,
      o: oC,
      e: eC,
      m: mix(deep, b, 0.3),
      a: _hsl(h, bs, Math.min(0.84, bl + 0.26)),
      h: hC,
      w: wC,
      p: pC,
      c: cC,
      r: err,
      G: mix(a2, '#FFFFFF', 0.35),
      B: mix(ok, '#000000', 0.42),
      T: mix(ok, '#FFFFFF', 0.3),
      S: '#FFFFFF',
      eyeMode: contrast(wLight, b) >= 1.8 ? 'light' : 'socket',
    });
  }

  /** 读取宿主页面 CSS 变量的当前值（会解析 var() 链） */
  function readTokens(host, map) {
    map = map || DEFAULT_TOKEN_MAP;
    var cs = getComputedStyle(host || document.documentElement);
    var out = {};
    Object.keys(map).forEach(function (slot) {
      var names = [].concat(map[slot]);
      for (var i = 0; i < names.length; i++) {
        var v = cs.getPropertyValue(names[i]).trim();
        if (v && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/.test(v)) {
          out[slot] = v;
          break;
        }
        if (v && /^rgb/i.test(v)) {
          out[slot] = v;
          break;
        }
      }
    });
    return out;
  }

  var DEFAULT_TOKEN_MAP = {
    ink: ['--pet-ink', '--accent-primary'], // 与现有 PetAvatar 契约一致
    paper: ['--pet-paper', '--bg-primary'],
    accent2: ['--pet-accent2', '--accent-secondary'],
    success: ['--color-success'],
    error: ['--color-error'],
  };

  /**
   * 把 Mascot 与站点主题绑定：主题一变就重算配色并立即重绘。
   * @param {Mascot|Mascot[]} targets
   * @param {object} o { host, tokens, map, event, observe, onApply }
   * @returns {{refresh:Function, disconnect:Function, tokens:object, palette:object}}
   */
  function bindTheme(targets, o) {
    o = o || {};
    // host 只决定「从哪里读 CSS 变量」；事件与 MutationObserver 一律挂在 <html> 上，
    // 因为站点主题总是作用在根元素（InnoCAD 的 applyTheme 就是如此）
    var host = o.host || document.documentElement;
    var rootEl = document.documentElement;
    var map = Object.assign({}, DEFAULT_TOKEN_MAP, o.map || {});
    var list = [].concat(targets);
    var api = { tokens: null, palette: null, lastEvent: null };

    function refresh(evtName) {
      var t = readTokens(host, map);
      if (o.tokens) t = Object.assign({}, o.tokens, t);
      if (!t.ink) t.ink = t.accent || '#2563eb';
      var pal = derivePalette(t);
      api.tokens = t;
      api.palette = pal;
      api.lastEvent = evtName || 'manual';
      list.forEach(function (m) {
        if (!m) return;
        if (o.palettePrefix) {
          /* 预留：未来按主题 id 选注册调色板 */
        }
        m.pal = pal;
        m.paletteName = null;
        m.drawCurrent();
      });
      if (o.onApply) o.onApply(t, pal, evtName);
      return pal;
    }

    if (o.event !== false) {
      var evts = [].concat(o.event || 'innocad:theme-applied');
      api._onEvt = evts.map(function (n) {
        var h = function () {
          refresh(n);
        };
        rootEl.addEventListener(n, h);
        return [n, h];
      });
    }
    if (o.observe !== false && typeof MutationObserver === 'function') {
      api._mo = new MutationObserver(function () {
        refresh('mutation');
      });
      api._mo.observe(rootEl, {
        attributes: true,
        attributeFilter: ['style', 'class', 'data-theme'],
      });
    }

    api.refresh = function () {
      return refresh('manual');
    };
    api.disconnect = function () {
      if (api._mo) api._mo.disconnect();
      (api._onEvt || []).forEach(function (p) {
        host.removeEventListener(p[0], p[1]);
      });
    };
    refresh('init');
    return api;
  }

  /* ============================== 6. 便捷 API ============================== */

  function mount(target, opts) {
    opts = opts || {};
    var parent = typeof target === 'string' ? document.querySelector(target) : target;
    if (!parent) throw new Error('XiaoIn.mount: 找不到 ' + target);
    var cv = document.createElement('canvas');
    cv.className = 'xiaoin-pixel' + (opts.className ? ' ' + opts.className : '');
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', opts.label || '小in XiaoIn 像素吉祥物');
    Object.assign(cv.style, { imageRendering: 'pixelated', display: 'block' });
    parent.appendChild(cv);
    return new Mascot(cv, opts);
  }

  /** 由 props 组合出的静态 16x16 帧（做头像/图标用），返回字符数组 */
  function portrait(o) {
    o = o || {};
    return compose(
      o.body === 'b' ? bodyB() : BASE,
      [EXP[o.expr || 'calm'], o.acc ? ACC[o.acc] : null],
      o.extra || EXTRA[o.expr]
    );
  }

  return {
    version: '1.0.0',
    N: N,
    DATA: {
      BASE: BASE,
      EXP: EXP,
      ACC: ACC,
      EXTRA: EXTRA,
      PAL: PAL,
      ACTIONS: ACTIONS,
      ACTION_ZH: ACTION_ZH,
      FEET: { A: FEET_A, B: FEET_B },
    },
    EXPRESSIONS: Object.keys(EXP),
    STATE_FACES: STATE_FACES,
    FACE_MOOD: FACE_MOOD,
    ACCESSORIES: Object.keys(ACC),
    PALETTES: Object.keys(PAL),
    ACTION_LIST: Object.keys(ACTIONS),
    ACTION_ZH: ACTION_ZH,
    applyGaze: applyGaze,
    eyeBlocks: eyeBlocks,
    MOODS: MOODS,
    MOOD_ZH: MOOD_ZH,
    MOOD_LIST: Object.keys(MOODS),
    frame: frame,
    frameOf: frameOf,
    compose: compose,
    portrait: portrait,
    palette: palette,
    draw: draw,
    mix: mix,
    lum: lum,
    contrast: contrast,
    derivePalette: derivePalette,
    readTokens: readTokens,
    bindTheme: bindTheme,
    DEFAULT_TOKEN_MAP: DEFAULT_TOKEN_MAP,
    toCanvas: toCanvas,
    toDataURL: toDataURL,
    toSVG: toSVG,
    Mascot: Mascot,
    mount: mount,
  };
})();

export default XiaoIn;
