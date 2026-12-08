// 字幕窗口：创建、定位、样式、自绘玻璃的抓屏供给、淡出。
//
// 只管「字幕怎么显示」，不关心字幕内容从哪来 —— 内容由 pipeline.js 通过 show() 推进来。
// 淡出的计时器也放在这里：字幕是「有新内容就重置计时、没内容就自己消失」的组件。
const { BrowserWindow, screen, app } = require('electron');
const path = require('path');

const config = require('./config');
const bgfeed = require('./bgfeed');
const glass = require('./glass');
const C = require('./constants');
const { CAPTURABLE } = require('./flags');

let win = null;
let quitting = false;
let pendingShow = false; // 窗口还没显示就先来了字幕：等定位后立刻 showInactive
let suppressMove = false; // 程序自己在改位置，别把这一串 moved 当成用户拖动
let lastText = '';
let fadeTimer = null;

const feed = bgfeed.createFeed('sub');

function setQuitting(v) {
  quitting = !!v;
}

function create() {
  const d = screen.getPrimaryDisplay();
  const w = Math.min(1000, Math.round(d.workArea.width * 0.7));
  const h = C.SUBTITLE.INIT_H;

  win = new BrowserWindow({
    width: w,
    height: h,
    x: Math.round(d.workArea.x + (d.workArea.width - w) / 2),
    y: Math.round(d.workArea.y + d.workArea.height - h - C.SUBTITLE.DEFAULT_OFFSET_Y),
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload-subtitle.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // 同面板：preload 要 require constants（见 panel-window 的说明）
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  glass.setRound(win, 2);
  // 自绘玻璃要求窗口对自己隐身：否则抓屏会把字幕自己拍进背景，糊成一团重影。
  // 代价是任何录屏/截图工具也看不到字幕条（用户已知悉并接受）。
  if (!CAPTURABLE) {
    try {
      win.setContentProtection(true);
    } catch (e) {}
  }
  win.setIgnoreMouseEvents(true, { forward: true });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'subtitle', 'index.html'));

  win.on('moved', () => {
    if (suppressMove || !win || win.isDestroyed()) return;
    const b = win.getBounds();
    const dd = screen.getDisplayNearestPoint(centerOf(win)).workArea;
    const cx = Math.max(0, Math.min(1, (b.x + b.width / 2 - dd.x) / dd.width));
    const offsetY = Math.round(dd.y + dd.height - (b.y + b.height));
    config.set({ subtitleXCenter: cx, subtitleOffsetY: offsetY });
    // 拖动字幕 = 换了个位置，抓屏矩形得跟着挪
    syncFeed();
  });
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
      feed.stop();
    }
  });

  return win;
}

function getWin() {
  return win;
}

function centerOf(w) {
  const b = w.getBounds();
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
}

// 字幕所在的显示器：定位和「最大宽度」都必须用同一块屏算，
// 否则多屏 + 缩放不一致时会出现「拖到副屏后位置跳一下」。
// 窗口还没建出来时退回主屏。
function displayForSubtitle() {
  if (win && !win.isDestroyed()) return screen.getDisplayNearestPoint(centerOf(win));
  return screen.getPrimaryDisplay();
}

// 主进程要发给渲染层的样式包（含按屏幕算出的最大宽度）
function styleOf(c) {
  const d = displayForSubtitle();
  return {
    fontSize: c.fontSize,
    maxLines: c.maxLines,
    glassBackground: c.glassBackground,
    clickThrough: c.clickThrough,
    // 字幕条也改自绘了，模糊/白度跟面板共用同一组滑块值
    glassBlur: c.glassBlur,
    glassTint: c.glassTint,
    maxWidth: Math.min(C.SUBTITLE.MAX_W_PX, Math.round(d.workArea.width * C.SUBTITLE.MAX_W_RATIO) - 4),
  };
}

// 字幕条也从系统亚克力换成了自绘玻璃：窗口透明，渲染层用 canvas 把背后画面
// 模糊后贴回来 —— 这样「背景模糊 / 背景白度」两个滑块才能真的对字幕生效
// （亚克力的模糊半径是 Windows 写死的，只有颜色能改）。
function applyMaterial() {
  if (!win || win.isDestroyed()) return;
  const on = !!config.get('glassBackground');
  win.webContents.send('sub:glass', on);
  if (on) syncFeed();
  else feed.stop();
}

// 抓屏矩形跟着字幕窗口走。字幕每换一句宽度都会变，所以这个函数调用得比较勤，
// 但 bgfeed 内部有 key 比对，几何没变时不会重复写 cfg、也不会重启进程。
function syncFeed() {
  if (!win || win.isDestroyed() || quitting) return feed.stop();
  if (!config.get('glassBackground') || !win.isVisible()) return feed.stop();
  const d = screen.getDisplayNearestPoint(centerOf(win));
  const b = win.getBounds();
  const pads = feed.start(
    b,
    { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
    d.scaleFactor,
    C.SUBTITLE.FPS
  );
  win.webContents.send('sub:bgpad', { ...pads, w: b.width, h: b.height });
}

function setInteractive(interactive) {
  if (!win || win.isDestroyed()) return;
  win.setIgnoreMouseEvents(!interactive, { forward: true });
}

// 渲染层量出来的尺寸 → 窗口尺寸（夹到允许范围，并按保存的位置摆放）
function position(w, h) {
  if (!win || win.isDestroyed()) return;
  const c = config.get();
  const d = displayForSubtitle();
  const maxW = Math.round(d.workArea.width * C.SUBTITLE.MAX_W_RATIO);
  const width = Math.max(180, Math.min(Math.round(w), maxW));
  const height = Math.max(C.SUBTITLE.MIN_H, Math.min(Math.round(h), C.SUBTITLE.MAX_H));

  const cx = c.subtitleXCenter ?? 0.5;
  let x = Math.round(d.workArea.x + d.workArea.width * cx - width / 2);
  const m = C.SUBTITLE.EDGE_MARGIN;
  x = Math.max(d.workArea.x + m, Math.min(x, d.workArea.x + d.workArea.width - width - m));
  const y = Math.round(
    d.workArea.y + d.workArea.height - height - (c.subtitleOffsetY ?? C.SUBTITLE.DEFAULT_OFFSET_Y)
  );

  const cur = win.getBounds();
  if (cur.width === width && cur.height === height && cur.x === x && cur.y === y) {
    if (pendingShow) {
      pendingShow = false;
      win.showInactive();
      syncFeed(); // 刚显示出来时抓屏才允许启动
    }
    return;
  }

  suppressMove = true;
  win.setBounds({ x, y, width, height }, false);
  setShape(width, height);
  setTimeout(() => {
    suppressMove = false;
  }, 260);

  if (pendingShow) {
    pendingShow = false;
    win.showInactive();
  }
  syncFeed();
}

// ---------------------------------------------------------------- 圆角形状
// 字幕条要连背景材质一起裁，所以形状得落在窗口区域上（Windows 的窗口区域只能是
// 矩形并集，一行一条）。这里不用圆弧，而是连续曲率（squircle）：|u|^4 + |v|^4 = 1，
// 圆角与直线相接的地方曲率是连续的，不会出现圆弧那种“看着有个接头”的感觉。

function squircleInset(r, dy, n = 4) {
  // dy：该行像素中心到圆角起始边的距离；返回这一行左右各要缩进多少
  const d = Math.min(1, Math.max(0, dy / r));
  return r - r * Math.pow(Math.max(0, 1 - Math.pow(d, n)), 1 / n);
}

function squircleRects(w, h, r) {
  const radius = Math.min(r, Math.floor(Math.min(w, h) / 2));
  const rects = [];
  for (let y = 0; y < h; y++) {
    let x = 0;
    if (y < radius) {
      x = Math.round(squircleInset(radius, radius - y - 0.5));
    } else if (y >= h - radius) {
      x = Math.round(squircleInset(radius, y - (h - radius) + 0.5));
    }
    const width = w - 2 * x;
    const last = rects[rects.length - 1];
    if (last && last.x === x && last.width === width && last.y + last.height === y) {
      last.height += 1;
    } else {
      rects.push({ x, y, width, height: 1 });
    }
  }
  return rects;
}

function setShape(w, h) {
  if (!win || win.isDestroyed()) return;
  try {
    win.setShape(squircleRects(Math.round(w), Math.round(h), C.SUBTITLE.CORNER_R));
  } catch (e) {
    /* 某些环境不支持，忽略 */
  }
}

// ---------------------------------------------------------------- 显示与淡出
// 字幕不是「一直贴着」的：没有新内容就自己淡出，别挡着画面。
// 每来一句（原文/增量/译文都算）就重置计时器；停止识别时立刻清空。

function clearNow() {
  if (fadeTimer) {
    clearTimeout(fadeTimer);
    fadeTimer = null;
  }
  lastText = '';
  if (win && !win.isDestroyed()) win.webContents.send('sub:clear');
}

function scheduleFade() {
  if (fadeTimer) clearTimeout(fadeTimer);
  fadeTimer = setTimeout(clearNow, C.SUBTITLE.FADE_MS);
}

function show(text, opts) {
  if (!win || win.isDestroyed()) return;
  const o = opts || {};
  win.webContents.send('sub:text', {
    text,
    mode: o.mode || 'dst',
    final: !!o.final,
    force: !!o.force,
  });
  if (!win.isVisible()) pendingShow = true;
  lastText = text;
  scheduleFade();
}

// 当前屏幕上那句话（pipeline 用它避免「原文已经在屏上了」时又刷一次，会闪）
function currentText() {
  return lastText;
}

module.exports = {
  create,
  getWin,
  styleOf,
  applyMaterial,
  syncFeed,
  setInteractive,
  position,
  show,
  clearNow,
  currentText,
  setQuitting,
  stopFeed: () => feed.stop(),
  pathOf: () => feed.pathOf(),
  destroy: () => {
    if (win && !win.isDestroyed()) win.destroy();
  },
};
