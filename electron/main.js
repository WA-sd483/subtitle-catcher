const {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  screen,
  nativeTheme,
  dialog,
  protocol,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { fork } = require('child_process');

const config = require('./config');
const { listWindows, pickTopWindow, AudioCapture } = require('./audio');
const { translate, translateStream, SRC_MAP } = require('./translate');
const models = require('./models');
const glass = require('./glass');
const bgfeed = require('./bgfeed');

// 面板和字幕条各有一份抓屏供给（同一个助手，两个矩形、两份 cfg）
const subFeed = bgfeed.createFeed('sub');

// 面板的毛玻璃改为「自绘」：截屏回填 + 高斯模糊
// （系统亚克力在浅色主题下自带一层奶白罩，且透明度不可调，所以弃用）
// 模糊 10px、白度 10% 是定稿值，写在 renderer/panel/panel.css 里，不开放调节

const DEMO = process.argv.includes('--demo'); // 开发自检：自动展开并塞一句字幕
// 排查开关：截图/录屏时用（内容保护会让面板对任何抓屏隐身，这里自己也抓不到）
const CAPTURABLE = !!process.env.SUB_CAPTURABLE;
const demoPidArg = (() => {
  const i = process.argv.indexOf('--demo-asr');
  return i > -1 ? Number(process.argv[i + 1]) : 0;
})(); // 开发自检：直接抓某个进程的音频跑完整链路

// ---------------------------------------------------------------- 基础

nativeTheme.themeSource = 'light'; // 黑字白描边要压在浅色玻璃上才读得清

// 收起态：顶部居中一条小横条，紧贴屏幕最上边（y 由 workArea.y 决定，不再留空隙）
// 宽度和展开态一致 —— 展开时就只剩「往下滑出来」这一个动作，没有横向变化。
// 38 是 Windows 能给出的最小窗口高度（再小会被系统顶回去），正好当横条高度用。
const EXPANDED = { w: 468 };
const COLLAPSED = { w: EXPANDED.w, h: 38 };
// 展开高度上限 = 屏高的一半，内容不足时按内容高自适应
const MAX_H_RATIO = 0.5;
// 收起态只有鼠标顶到屏幕最上边这 2px 才把窗口变成可点击（其余时间整块鼠标穿透），
// 否则它会挡到全屏软件顶部的工具栏
const EDGE_PX = 2;

let panelWin = null;
let subWin = null;
let tray = null;
let expanded = false;
let quitting = false;
let morphing = false; // 形变动画进行中（此时不接受外部改尺寸）
let morphStats = null; // 开发自检：统计形变帧率
let rendererReady = false; // 渲染层是否已挂好 IPC 监听
let contentH = 0; // 渲染层报上来的内容高度
let morphGuard = null;
let lastFrameH = COLLAPSED.h;
const iconCache = new Map(); // exe 路径 -> 图标 dataURL（只缓存取过的，通常两三个）
let panelIgnoring = null; // null = 还没设过；true = 鼠标穿透中
let edgeArmed = false; // 鼠标是否「从屏幕最上边」进入过收起条
let edgeTimer = null;

// ---------------------------------------------------------------- 系统材质
// 只有字幕条还在用系统亚克力；面板改成自绘模糊后不再碰这套接口

function applyGlass(win, argb) {
  if (!win || win.isDestroyed()) return;
  try {
    win.setBackgroundMaterial('acrylic');
  } catch (e) {}
}

function removeGlass(win) {
  if (!win || win.isDestroyed()) return;
  try {
    win.setBackgroundMaterial('none');
  } catch (e) {}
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

function applyShape(win, w, h, r) {
  if (!win || win.isDestroyed()) return;
  try {
    win.setShape(squircleRects(Math.round(w), Math.round(h), r));
  } catch (e) {
    /* 某些环境不支持，忽略 */
  }
}

// ---------------------------------------------------------------- 面板窗口

function centerOf(win) {
  const b = win.getBounds();
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
}

function panelCenterX(width) {
  const point = panelWin && !panelWin.isDestroyed() ? centerOf(panelWin) : screen.getCursorScreenPoint();
  const d = screen.getDisplayNearestPoint(point);
  return Math.round(d.workArea.x + (d.workArea.width - width) / 2);
}

function maxPanelHeight() {
  const point = panelWin && !panelWin.isDestroyed() ? centerOf(panelWin) : screen.getCursorScreenPoint();
  const d = screen.getDisplayNearestPoint(point);
  return Math.max(240, Math.round(d.workArea.height * MAX_H_RATIO));
}

// 目标展开高度：内容不足就不撑满，超过一半屏高就截断（超出部分滚动）
function expandedHeight() {
  const cap = maxPanelHeight();
  if (contentH > 0) return Math.max(240, Math.min(Math.round(contentH), cap));
  return cap;
}

function displayForPanel() {
  const point = panelWin && !panelWin.isDestroyed() ? centerOf(panelWin) : screen.getCursorScreenPoint();
  return screen.getDisplayNearestPoint(point);
}

function createPanel() {
  const d = screen.getPrimaryDisplay();
  const b = {
    x: Math.round(d.workArea.x + (d.workArea.width - COLLAPSED.w) / 2),
    // 紧贴屏幕最上边：不留任何空隙
    y: d.workArea.y,
    width: COLLAPSED.w,
    height: COLLAPSED.h,
  };

  panelWin = new BrowserWindow({
    ...b,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload-panel.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  panelWin.setAlwaysOnTop(true, 'screen-saver');
  // Windows 默认最小窗口高度约 38px，会顶掉收起态的 30px，这里显式放开
  try {
    panelWin.setMinimumSize(1, 1);
  } catch (e) {}
  // 圆角交给 CSS（截屏回填那层要被 border-radius 裁掉），不用 setShape，也不用 DWM 圆角
  // 内容保护：让面板对自己的抓屏隐身，否则背景快照会把面板自己拍进去
  if (!CAPTURABLE) {
    try {
      panelWin.setContentProtection(true);
    } catch (e) {}
  }
  panelWin.loadFile(path.join(__dirname, '..', 'renderer', 'panel', 'index.html'));
  panelWin.once('ready-to-show', () => {
    panelWin.show();
    // 收起态默认整块鼠标穿透，只有鼠标贴到屏幕最上边才「活过来」
    setPanelInteractive(false);
    startEdgeWatch();
    syncFeed();
    // 渲染层就绪后预热一次首绘
    setTimeout(() => warmupPanel(), 600);
  });

  panelWin.on('blur', () => {
    if (DEMO) return;
    if (expanded) setExpanded(false);
  });

  panelWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      panelWin.hide();
    }
  });
}

// 预热：先把面板按展开尺寸完整绘制一次（整页 opacity:0，看不见），
// 否则第一次点开会卡 ~100ms —— 那是面板内容的首次光栅化
let warmingUp = false;
async function warmupPanel() {
  if (!panelWin || panelWin.isDestroyed() || expanded || warmingUp) return;
  warmingUp = true;
  const d = displayForPanel();
  try {
    await panelWin.webContents.executeJavaScript(
      "document.body.classList.add('warmup','expanded','glass-on','morphing')"
    );
    // 顺手把背景糊图也光栅化一遍：否则第一次展开要现算一次 10px 模糊（实测卡 130ms）
    await panelWin.webContents.executeJavaScript('ensureFrame().then(() => true)');
    panelWin.setBounds(
      {
        x: Math.round(d.workArea.x + (d.workArea.width - EXPANDED.w) / 2),
        y: d.workArea.y,
        width: EXPANDED.w,
        height: Math.min(480, expandedHeight()),
      },
      false
    );
    await new Promise((r) => setTimeout(r, 220));
    if (!expanded) {
      panelWin.setBounds(
        {
          x: Math.round(d.workArea.x + (d.workArea.width - COLLAPSED.w) / 2),
          y: d.workArea.y,
          width: COLLAPSED.w,
          height: COLLAPSED.h,
        },
        false
      );
    }
    await panelWin.webContents.executeJavaScript(
      "document.body.classList.remove('warmup','expanded','glass-on','morphing')"
    );
    syncFeed();
  } catch (e) {
    /* 预热失败不影响主流程 */
  }
  warmingUp = false;
}

// 背景快照的抓取区域固定按「完全展开」的尺寸算。
// 这样窗口从 212×38 长到 468×H 的过程中，只是把同一张模糊图多露出来一点：
// 不换帧、不重采样、不重新跑滤镜 —— 整个动画期间背景一直是糊的，也不会突变。
function feedRect() {
  const d = displayForPanel();
  const w = EXPANDED.w;
  const h = maxPanelHeight();
  return { x: Math.round(d.workArea.x + (d.workArea.width - w) / 2), y: d.workArea.y, width: w, height: h };
}

function syncFeed() {
  if (!panelWin || panelWin.isDestroyed()) return;
  const d = displayForPanel();
  const rect = feedRect();
  const pads = bgfeed.start(
    rect,
    { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
    d.scaleFactor,
    expanded ? 12 : 6
  );
  // 每个方向实际能外扩多少（贴屏幕边的那侧会被裁），渲染层据此摆放背景图；
  // w/h 是基准矩形，渲染层用它算横向偏移
  panelWin.webContents.send('ui:bgpad', { ...pads, w: rect.width, h: rect.height });
}

function applyPanelBounds(w, h) {
  if (!panelWin || panelWin.isDestroyed()) return;
  const d = displayForPanel();
  const H = Math.max(COLLAPSED.h, Math.min(Math.round(h), maxPanelHeight()));
  const W = Math.round(w);
  panelWin.setBounds(
    {
      x: Math.round(d.workArea.x + (d.workArea.width - W) / 2),
      y: d.workArea.y,
      width: W,
      height: H,
    },
    false
  );
  if (DEMO && H < 60) console.log('[bounds] ask', W, H, '=> get', JSON.stringify(panelWin.getBounds()));
  lastFrameH = H;
}

// ---------------------------------------------------------------- 鼠标穿透 / 边缘触发
// 收起态整块默认鼠标穿透（否则会挡住全屏软件顶部的工具栏）；
// 只有鼠标顶到屏幕最上边 EDGE_PX 以内、且横向落在收起条范围内时，才临时变成可点击。
// 用轮询而不是渲染层的 mousemove：穿透状态下事件收不到，轮询最稳、也不依赖渲染层忙不忙。

function setPanelInteractive(v) {
  if (!panelWin || panelWin.isDestroyed()) return;
  const ignore = !v;
  if (panelIgnoring === ignore) return;
  panelIgnoring = ignore;
  try {
    panelWin.setIgnoreMouseEvents(ignore, { forward: true });
  } catch (e) {}
  // 收起态下进出边缘触发时，顺便把悬停毛玻璃一起开/关
  panelWin.webContents.send('ui:hover-state', v);
}

function pollEdge(pt) {
  if (!panelWin || panelWin.isDestroyed() || quitting) return;
  if (expanded || morphing) {
    edgeArmed = false;
    setPanelInteractive(true);
    return;
  }
  // pt 只给自检用：让 --demo-edge 能塞假的鼠标坐标做确定性验证
  const p = pt || screen.getCursorScreenPoint();
  const b = panelWin.getBounds();
  const inX = p.x >= b.x && p.x < b.x + b.width;
  const inside = inX && p.y >= b.y && p.y < b.y + b.height;
  if (!edgeArmed) {
    // 必须「顶到」最上边才算数：光标越过上沿一点点（多屏时可能为负）也接受
    if (inX && p.y >= b.y - 1 && p.y <= b.y + EDGE_PX) edgeArmed = true;
  } else if (!inside) {
    // 一旦从顶上「蹭」进来，就允许在整条横条里活动；移出横条才失效
    edgeArmed = false;
  }
  setPanelInteractive(edgeArmed);
}

function startEdgeWatch() {
  if (edgeTimer) return;
  edgeTimer = setInterval(pollEdge, 55);
}

function stopEdgeWatch() {
  if (!edgeTimer) return;
  clearInterval(edgeTimer);
  edgeTimer = null;
}

// 形变结束：落到精确尺寸、同步抓屏区域
function finishMorph(on) {
  clearTimeout(morphGuard);
  morphing = false;
  if (!panelWin || panelWin.isDestroyed()) return;
  if (on) {
    applyPanelBounds(EXPANDED.w, expandedHeight());
  } else {
    applyPanelBounds(COLLAPSED.w, COLLAPSED.h);
    // 收起后立刻恢复穿透，别挡着下面那 38px
    edgeArmed = false;
    setPanelInteractive(false);
  }
  syncFeed();
  if (on && !DEMO) panelWin.focus();
  if (DEMO) {
    const s = morphStats;
    const gaps = s ? s.gaps.slice(1) : [];
    const avg = gaps.length ? gaps.reduce((a, b) => a + b, 0) / gaps.length : 0;
    console.log(
      `[${performance.now().toFixed(0)}] [morph] ${on ? '展开' : '收起'} 帧数=${s ? s.n : 0} 平均帧间隔=${avg.toFixed(1)}ms 最大=${gaps.length ? Math.max(...gaps).toFixed(1) : 0}ms 总耗时=${s ? (performance.now() - s.t0).toFixed(0) : 0}ms`
    );
  }
  morphStats = null;
}

function setExpanded(v) {
  if (!panelWin || panelWin.isDestroyed()) return;
  if (expanded === v) return;
  expanded = v;

  if (v) {
    if (panelWin.isMinimized()) panelWin.restore();
    panelWin.show();
    // 展开过程中要能点面板，先无条件变成可交互
    edgeArmed = true;
    setPanelInteractive(true);
    // 抓屏区域本来就是按展开尺寸固定好的，这里只是把帧率提上来
    syncFeed();
  }

  // 渲染层还没就绪（刚启动就被要求展开）：直接落到终态，不发动画指令
  if (!rendererReady) {
    console.log('[morph] 渲染层未就绪，直接落终态');
    morphing = true;
    finishMorph(v);
    pushState();
    return;
  }

  morphing = true;
  morphStats = null; // 清掉上一轮的统计，避免残留帧污染
  const dur = v ? 200 : 180;
  panelWin.webContents.send('ui:morph', {
    on: v,
    w: v ? EXPANDED.w : COLLAPSED.w,
    h: v ? expandedHeight() : COLLAPSED.h,
    dur,
  });

  // 兜底：万一渲染层没跑完（崩溃/被节流），到点也要落到正确尺寸
  clearTimeout(morphGuard);
  morphGuard = setTimeout(() => {
    if (morphing) finishMorph(v);
  }, dur + 420);

  pushState();
}

// ---------------------------------------------------------------- 字幕窗口

function createSubtitle() {
  const d = screen.getPrimaryDisplay();
  const w = Math.min(1000, Math.round(d.workArea.width * 0.7));
  const h = 120;

  subWin = new BrowserWindow({
    width: w,
    height: h,
    x: Math.round(d.workArea.x + (d.workArea.width - w) / 2),
    y: Math.round(d.workArea.y + d.workArea.height - h - 96),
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
    },
  });

  subWin.setAlwaysOnTop(true, 'screen-saver');
  glass.setRound(subWin, 2);
  // 自绘玻璃要求窗口对自己隐身：否则抓屏会把字幕自己拍进背景，糊成一团重影。
  // 代价是任何录屏/截图工具也看不到字幕条（用户已知悉并接受）。
  if (!CAPTURABLE) {
    try {
      subWin.setContentProtection(true);
    } catch (e) {}
  }
  subWin.setIgnoreMouseEvents(true, { forward: true });
  subWin.loadFile(path.join(__dirname, '..', 'renderer', 'subtitle', 'index.html'));
  subWin.on('moved', () => {
    if (suppressMove || !subWin || subWin.isDestroyed()) return;
    const b = subWin.getBounds();
    const dd = screen.getDisplayNearestPoint(centerOf(subWin)).workArea;
    const cx = Math.max(0, Math.min(1, (b.x + b.width / 2 - dd.x) / dd.width));
    const offsetY = Math.round(dd.y + dd.height - (b.y + b.height));
    config.set({ subtitleXCenter: cx, subtitleOffsetY: offsetY });
    // 拖动字幕 = 换了个位置，抓屏矩形得跟着挪
    syncSubFeed();
  });
  subWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      subWin.hide();
      subFeed.stop();
    }
  });
}

let suppressMove = false;
let pendingShow = false;

function positionSubtitle(w, h) {
  if (!subWin || subWin.isDestroyed()) return;
  const c = config.get();
  const d = screen.getPrimaryDisplay();
  const maxW = Math.round(d.workArea.width * 0.86);
  const width = Math.max(180, Math.min(Math.round(w), maxW));
  const height = Math.max(56, Math.min(Math.round(h), 400));

  const cx = c.subtitleXCenter ?? 0.5;
  let x = Math.round(d.workArea.x + d.workArea.width * cx - width / 2);
  x = Math.max(d.workArea.x + 8, Math.min(x, d.workArea.x + d.workArea.width - width - 8));
  const y = Math.round(d.workArea.y + d.workArea.height - height - (c.subtitleOffsetY ?? 96));

  const cur = subWin.getBounds();
  if (cur.width === width && cur.height === height && cur.x === x && cur.y === y) {
    if (pendingShow) {
      pendingShow = false;
      subWin.showInactive();
      syncSubFeed(); // 刚显示出来时抓屏才允许启动
    }
    return;
  }

  suppressMove = true;
  subWin.setBounds({ x, y, width, height }, false);
  applyShape(subWin, width, height, 14);
  setTimeout(() => {
    suppressMove = false;
  }, 260);

  if (pendingShow) {
    pendingShow = false;
    subWin.showInactive();
  }
  syncSubFeed();
}

// 字幕条也从系统亚克力换成了自绘玻璃：窗口透明，渲染层用 canvas 把背后画面
// 模糊后贴回来 —— 这样「面板模糊 / 面板白度」两个滑块才能真的对字幕生效
// （亚克力的模糊半径是 Windows 写死的，只有颜色能改）。
function applySubtitleMaterial() {
  if (!subWin || subWin.isDestroyed()) return;
  const on = !!config.get('glassBackground');
  subWin.webContents.send('sub:glass', on);
  if (on) syncSubFeed();
  else subFeed.stop();
}

// 抓屏矩形跟着字幕窗口走。字幕每换一句宽度都会变，所以这个函数调用得比较勤，
// 但 bgfeed 内部有 key 比对，几何没变时不会重复写 cfg、也不会重启进程。
function syncSubFeed() {
  if (!subWin || subWin.isDestroyed() || quitting) return subFeed.stop();
  if (!config.get('glassBackground') || !subWin.isVisible()) return subFeed.stop();
  const d = screen.getDisplayNearestPoint(centerOf(subWin));
  const b = subWin.getBounds();
  const pads = subFeed.start(
    b,
    { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
    d.scaleFactor,
    6
  );
  subWin.webContents.send('sub:bgpad', { ...pads, w: b.width, h: b.height });
}

function setSubtitleInteractive(interactive) {
  if (!subWin || subWin.isDestroyed()) return;
  subWin.setIgnoreMouseEvents(!interactive, { forward: true });
}

// ---------------------------------------------------------------- 托盘

function createTray() {
  const iconPath = path.join(__dirname, '..', 'assets', 'tray.png');
  let img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) img = nativeImage.createEmpty();
  tray = new Tray(img.resize({ width: 16, height: 16 }));
  tray.setToolTip('字幕');
  rebuildTrayMenu();
  tray.on('click', () => {
    if (expanded) setExpanded(false);
    else {
      panelWin.show();
      setExpanded(true);
    }
  });
}

function rebuildTrayMenu() {
  if (!tray) return;
  const running = state === 'listening';
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: expanded ? '收起面板' : '打开面板', click: () => setExpanded(!expanded) },
      { type: 'separator' },
      {
        label: running ? '暂停识别' : '开始识别',
        click: () => (running ? stopPipeline() : startPipeline()),
      },
      { label: '清空字幕', click: () => subWin && subWin.webContents.send('sub:clear') },
      { type: 'separator' },
      { label: '退出', click: () => quitApp() },
    ])
  );
}

function quitApp() {
  quitting = true;
  stopEdgeWatch();
  stopPipeline();
  if (worker) {
    try { worker.send({ type: 'exit' }); } catch (e) {}
    try { worker.kill(); } catch (e) {}
  }
  if (subWin) subWin.destroy();
  if (panelWin) panelWin.destroy();
  app.quit();
}

// ---------------------------------------------------------------- 识别管线

let capture = new AudioCapture();
let worker = null;
let workerReady = false;
let state = 'idle'; // idle | starting | listening | error
let lastError = '';
let currentSource = null;
let history = [];
let chain = Promise.resolve();
let droppedWhileBusy = 0;

function forkWorker() {
  const child = fork(path.join(__dirname, 'asr-worker.js'), [], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  worker = child;
  workerReady = false;
  child.stdout.on('data', (d) => process.stdout.write('[asr] ' + d));
  child.stderr.on('data', (d) => process.stderr.write('[asr!] ' + d));
  child.on('message', onWorkerMessage);
  // fork 失败（找不到模块、权限问题）走这里是 error 而不是 exit，
  // 不监听的话会抛成未捕获异常
  child.on('error', (e) => {
    console.error('[asr] 进程启动失败', e.message);
    if (worker === child) {
      worker = null;
      workerReady = false;
    }
    if (state === 'listening' || state === 'starting') {
      lastError = '识别进程启动失败：' + e.message;
      setState('error');
    }
  });
  child.on('exit', (code, signal) => {
    // 必须把 worker 置空：否则下次 startPipeline 看到 worker 非空就不会重建，
    // 而是往一个已经退出的进程发消息（抛 ERR_IPC_CHANNEL_CLOSED）。
    if (worker === child) {
      worker = null;
      workerReady = false;
    }
    if (quitting) return;
    if (state === 'listening' || state === 'starting') {
      lastError = '识别进程退出（' + (code == null ? signal : code) + '）';
      setState('error');
    }
  });
}

// 往识别进程发消息：进程可能已经死了（IPC 通道关了），发之前先兜住
function sendToWorker(msg) {
  if (!worker) return false;
  try {
    worker.send(msg);
    return true;
  } catch (e) {
    worker = null;
    workerReady = false;
    return false;
  }
}

function onWorkerMessage(msg) {
  if (msg.type === 'ready') {
    workerReady = true;
    // 只有「还在启动」或「确实在录音」时才切到 listening。
    // 模型加载可能慢于音频捕获那 4 秒超时（那时状态已是 error），
    // 用户也可能中途点了停止（状态已是 idle）—— 这两种情况下 ready 晚到，
    // 一旦无条件置 listening，界面就会显示「正在识别」，其实根本没在录。
    if (state === 'starting' || capture.running) setState('listening');
    else console.log('[asr] 模型已就绪，但当前不在识别中，状态保持', state);
    return;
  }
  if (msg.type === 'error') {
    lastError = msg.message;
    setState('error');
    return;
  }
  if (msg.type === 'vad-ok') {
    console.log('[vad] 切句参数已切换', JSON.stringify(msg.vad));
    return;
  }
  if (msg.type === 'partial') {
    console.log('[asr·临时]', msg.dur.toFixed(1) + 's', JSON.stringify(msg.text));
    handlePartial(msg);
    return;
  }
  if (msg.type === 'segment') {
    console.log('[asr]', msg.lang, msg.dur.toFixed(1) + 's', JSON.stringify(msg.text));
    handleSegment(msg);
  }
}

// 增量字幕：识别进程每隔 1.2 秒把「目前听到的内容」推过来。
// 先当原文显示，让「边说边出字」成立；等 VAD 切出整句再用正式结果覆盖。
let partialLastAt = 0;
let partialTranslated = '';
let lastSubText = '';

function handlePartial(msg) {
  const text = (msg.text || '').trim();
  if (!text || text.length < 2) return;
  if (text === lastSubText) return;
  showSubtitle(text, { mode: 'src' });

  // 一直不停顿的音频如果只在切句时才翻，等于没解决延迟 ——
  // 所以稳定到 8 个字以上、且距上次翻译超过 2.2 秒，就先翻一次给用户看着
  const now = Date.now();
  if (text.length >= 8 && now - partialLastAt >= 2200 && text !== partialTranslated) {
    partialLastAt = now;
    partialTranslated = text;
    console.log('[sub·提前翻]', JSON.stringify(text));
    translatePartial(text, msg.lang);
  }
}

function translatePartial(text, lang) {
  const settings = config.get();
  const srcLang = SRC_MAP[lang] || lang;
  if (srcLang && srcLang === settings.targetLang) return; // 同语种不用翻
  chain = chain
    .then(async () => {
      const r = await translateStream(
        text,
        { sourceLang: lang, targetLang: settings.targetLang, settings, history },
        (partial) => {
          if (partial) showSubtitle(partial, { mode: 'dst' }); // 不定稿：保持宽度冻结
        }
      );
      if (r.ok) showSubtitle(r.text, { mode: 'dst' });
    })
    .catch(() => {});
}

// 一段识别结果可能塞了好几句（连续说话时 VAD 攒到上限才切），
// 按标点切成单句，一句一条字幕 —— 这样才「按句子断句输出」。
// 不切逗号：逗号切开会让字幕碎成半句半句的，读起来更累。
function splitSentences(text) {
  const raw = String(text || '').match(/[^。．.!?！？；;\n]+[。．.!?！？；;]?/g) || [];
  const out = raw
    .map((s) => s.trim())
    .filter((s) => s && /[^\s.。,，、·—~～"']/.test(s)); // 纯标点丢掉
  return out.length ? out : [text.trim()];
}

function handleSegment(seg) {
  const text = (seg.text || '').trim();
  if (!text) return;
  if (/^[\s.。,，、!?！？…·\-—~～"']+$/.test(text)) return; // 纯符号丢弃

  // 新的一句开始了，增量翻译的状态重置
  partialLastAt = 0;
  partialTranslated = '';

  const parts = splitSentences(text);
  chain = chain
    .then(async () => {
      // 串行：一句一句来，字幕顺序才不会乱
      for (const p of parts) await speakSentence(p, seg.lang);
    })
    .catch((e) => {
      lastError = e.message;
      pushState();
    });
}

// 一句的处理流程：原文先上屏 → 译文流式替换 → 定稿。
// 原文立刻出现是关键：识别完到翻译完之间有 0.5–2 秒，这段时间不该让人盯着空白。
async function speakSentence(text, lang) {
  const settings = config.get();
  const srcLang = SRC_MAP[lang] || lang;
  const sameLang = srcLang && srcLang === settings.targetLang;

  // 同语种（中文语音 + 中文字幕）没什么好翻的，直接把原文当结果，省一次请求
  if (sameLang) {
    showSubtitle(text, { mode: 'dst', final: true });
    remember(text, text);
    return;
  }

  // 增量字幕可能已经把这句原文顶上去了，别重复刷一次（会闪）
  if (lastSubText !== text) showSubtitle(text, { mode: 'src' });
  console.log('[sub] 原文上屏', JSON.stringify(text));

  let lastShown = '';
  const t0 = Date.now();
  const r = await translateStream(
    text,
    { sourceLang: lang, targetLang: settings.targetLang, settings, history },
    (partial) => {
      if (!partial || partial === lastShown) return;
      lastShown = partial;
      showSubtitle(partial, { mode: 'dst' });
    }
  );

  if (r.ok) {
    console.log('[sub] 译文', Date.now() - t0 + 'ms', JSON.stringify(r.text));
    showSubtitle(r.text, { mode: 'dst', final: true, force: true });
    remember(text, r.text);
    if (lastError) {
      lastError = '';
      pushState();
    }
  } else {
    lastError = r.error || '翻译失败';
    showSubtitle(text, { mode: 'dst', final: true, force: true }); // 翻不出来至少把内容给你看
    pushState();
  }
}

function remember(src, dst) {
  history.push({ src, dst });
  if (history.length > 6) history.shift();
}

// 字幕不是「一直贴着」的：没有新内容就自己淡出，别挡着画面。
// 每来一句（原文/增量/译文都算）就重置计时器；停止识别时立刻淡出。
const SUB_FADE_MS = 4000;
let subFadeTimer = null;

function hideSubtitleNow() {
  if (subFadeTimer) {
    clearTimeout(subFadeTimer);
    subFadeTimer = null;
  }
  if (subWin && !subWin.isDestroyed()) subWin.webContents.send('sub:clear');
}

function scheduleSubFade() {
  if (subFadeTimer) clearTimeout(subFadeTimer);
  subFadeTimer = setTimeout(hideSubtitleNow, SUB_FADE_MS);
}

function showSubtitle(text, opts) {
  if (!subWin || subWin.isDestroyed()) return;
  const o = opts || {};
  subWin.webContents.send('sub:text', {
    text,
    mode: o.mode || 'dst',
    final: !!o.final,
    force: !!o.force,
  });
  if (!subWin.isVisible()) pendingShow = true;
  lastSubText = text;
  scheduleSubFade();
}

function setState(s) {
  if (state !== s) console.log('[state]', state, '->', s, lastError ? '(' + lastError + ')' : '');
  state = s;
  rebuildTrayMenu();
  pushState();
}

function pushState() {
  if (!panelWin || panelWin.isDestroyed()) return;
  panelWin.webContents.send('ui:state', {
    expanded,
    state,
    lastError,
    source: currentSource,
    settings: config.publicView(),
    workerReady,
  });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// 换了音频来源：正在跑就重启管线，没跑就刷新一下界面
function restartOrPush() {
  const wasRunning = state === 'listening' || state === 'starting';
  if (wasRunning) {
    stopPipeline();
    setTimeout(() => startPipeline(), 120);
  } else {
    pushState();
  }
}

async function startPipeline() {
  if (state === 'listening' || state === 'starting') return;
  setState('starting');
  lastError = '';

  let src = config.get('source');
  // 上次选的程序已经关掉了，就退回自动选择
  if (src && src.pid && !isAlive(src.pid)) src = null;
  if (!src || !src.pid) {
    const top = await pickTopWindow().catch(() => null);
    if (!top) {
      lastError = '没有找到可捕获的窗口';
      setState('error');
      return;
    }
    // 自动选择的结果不写进配置 —— 否则下次启动就变成「锁死在这个窗口」了
    src = { pid: top.pid, hwnd: top.hwnd, title: top.title, exe: top.exe, path: top.path, auto: true };
  }
  currentSource = src;
  pushState();

  // 模型
  const ok = models.ensureReady();
  if (!ok.ok) {
    lastError = ok.message;
    setState('error');
    return;
  }

  if (!worker) forkWorker();
  if (!workerReady) {
    const initMsg = {
      type: 'init',
      modelDir: models.modelDir('sensevoice'),
      vadModel: models.vadPath(),
      music: !!config.get('musicMode'),
    };
    // 发送失败 = 进程已经死了（fork 成功但立刻崩溃），重建一个再发一次
    if (!sendToWorker(initMsg)) {
      console.log('[asr] 识别进程不可用，重建');
      forkWorker();
      sendToWorker(initMsg);
    }
    // 等 ready 回包再放音频
  }

  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const fail = (msg) => {
        if (settled) return;
        settled = true;
        reject(new Error(msg));
      };
      const t = setTimeout(() => {
        // 状态栏只有一行，太长的文案会被省略号吃掉，所以这里写短、细节留给日志
        console.log('[cap] 4 秒内没收到 format，pid=', src.pid);
        fail('启动超时：目标程序一直没有声音输出');
      }, 4000);
      capture.removeAllListeners();
      capture.on('format', (f) => {
        console.log('[cap] format', JSON.stringify(f), 'pid', src.pid);
        if (!settled) {
          settled = true;
          clearTimeout(t);
          resolve();
        }
      });
      capture.on('error', (e) => {
        clearTimeout(t);
        fail(e.message || String(e));
      });
      capture.on('stop', (info) => {
        console.log('[cap] stop', JSON.stringify(info));
        if (quitting) return; // 退出时被自己 kill 掉，不算「捕获中断」
        if (!info || !info.current) return;
        if (!settled) {
          // 捕获器还没跑起来就退了 —— 立刻报真正的原因，别让用户干等 4 秒只看到「超时」
          clearTimeout(t);
          fail(info.reason ? '捕获启动失败：' + info.reason : '捕获进程已退出（' + info.code + '）');
          return;
        }
        lastError = info.reason
          ? '捕获中断：' + info.reason
          : '捕获进程已退出（' + info.code + '）';
        setState('error');
      });
      capture.on('pcm', (buf) => {
        if (workerReady) sendToWorker({ type: 'audio', pcm: buf });
      });
      capture.start(src.pid);
    });
  } catch (e) {
    lastError = e.message || String(e);
    setState('error');
    return;
  }

  if (!workerReady) setState('starting');
  else setState('listening');
  pushState();
}

function stopPipeline() {
  capture.stop();
  if (workerReady) sendToWorker({ type: 'flush' });
  // 停了就别把上一句留在屏幕上
  hideSubtitleNow();
  lastSubText = '';
  partialTranslated = '';
  partialLastAt = 0;
  setState('idle');
}

// ---------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.handle('ui:hello', () => ({
    expanded,
    state,
    lastError,
    source: currentSource,
    settings: config.publicView(),
    workerReady,
    models: models.status(),
    appVersion: app.getVersion(),
  }));

  ipcMain.on('ui:expand', (_e, v) => setExpanded(!!v));

  // 渲染层挂好监听后才会处理 ui:morph —— 在此之前发的动画指令会被丢掉
  ipcMain.on('ui:ready', () => {
    rendererReady = true;
    syncFeed(); // 渲染层可能错过了启动时那一次，这里补一发（背景图几何全靠它）
    if (expanded) applyPanelBounds(EXPANDED.w, expandedHeight());
  });

  // 开发自检：渲染层那边的帧时间戳（相对动画起点，ms）
  ipcMain.on('ui:morph-timing', (_e, ts) => {
    if (!DEMO) return;
    const gaps = ts.slice(1).map((v, i) => v - ts[i]);
    console.log(
      `[${performance.now().toFixed(0)}] [renderer] 帧=${ts.length} 时间戳=${ts.join(',')} 间隔=${gaps.join(',')}`
    );
  });

  // 渲染层每帧发来的窗口尺寸（形变动画由渲染层 rAF 驱动，才能真到 60fps）
  ipcMain.on('ui:bounds', (_e, w, h) => {
    if (!panelWin || panelWin.isDestroyed()) return;
    if (!morphStats) morphStats = { n: 0, t0: performance.now(), gaps: [], last: 0 };
    const now = performance.now();
    if (morphStats.last) morphStats.gaps.push(now - morphStats.last);
    morphStats.last = now;
    morphStats.n++;
    applyPanelBounds(w, h);
  });

  // 形变结束（渲染层报的）
  ipcMain.on('ui:morph-done', (_e, on) => {
    if (!morphing) return;
    finishMorph(!!on);
  });

  // 渲染层量出内容高度：只在「已展开且没在动画」时跟着改窗口，避免和形变打架
  ipcMain.on('ui:panel-height', (_e, h) => {
    if (!h || h < 100) return;
    contentH = Math.round(h);
    if (!expanded || morphing || !panelWin || panelWin.isDestroyed()) return;
    const height = Math.max(240, contentH);
    if (Math.abs(lastFrameH - height) < 2) return;
    applyPanelBounds(EXPANDED.w, height);
    syncFeed();
  });

  // 收起态悬停：只是让渲染层把玻璃层显出来，不再动系统材质
  ipcMain.handle('ui:list-windows', async () => {
    // 原生侧已经过滤掉桌面外壳、输入法候选条、桌宠浮层（工具窗口/不可激活），
    // 最小化的窗口也还在。这里只把「可见的」排在前面，「已最小化」的接在后面。
    const list = await listWindows().catch(() => []);
    const visible = list.filter((w) => !w.minimized);
    const hidden = list.filter((w) => w.minimized);
    return [...visible, ...hidden].map((w) => ({
      hwnd: w.hwnd,
      pid: w.pid,
      title: w.title,
      exe: w.exe,
      path: w.path,
      minimized: !!w.minimized,
    }));
  });

  // 给来源卡片取应用图标（只对当前选中的那个程序取一次，缓存住）
  ipcMain.handle('ui:window-icon', async (_e, exePath) => {
    if (!exePath) return '';
    if (iconCache.has(exePath)) return iconCache.get(exePath);
    let url = '';
    try {
      const img = await Promise.race([
        app.getFileIcon(exePath, { size: 'normal' }),
        new Promise((r) => setTimeout(() => r(null), 500)),
      ]);
      if (img && !img.isEmpty()) url = img.resize({ width: 20, height: 20 }).toDataURL();
    } catch (e) {}
    iconCache.set(exePath, url);
    return url;
  });

  ipcMain.handle('ui:set-source', async (_e, win) => {
    // 传 null = 切回「自动选择」：不落盘，每次开始识别时重新挑当前最上层窗口
    if (!win || !win.pid) {
      config.set({ source: null });
      currentSource = null;
      restartOrPush();
      return { ok: true, auto: true };
    }
    const src = { pid: win.pid, hwnd: win.hwnd, title: win.title, exe: win.exe, path: win.path };
    config.set({ source: src });
    currentSource = src;
    restartOrPush();
    return { ok: true };
  });

  ipcMain.handle('ui:set-setting', async (_e, patch) => {
    const before = config.get();
    const after = config.set(patch);

    // 样式相关立刻生效
    if ('glassBackground' in patch) applySubtitleMaterial();
    if ('clickThrough' in patch) setSubtitleInteractive(!after.clickThrough);
    // 质感滑块只管面板的那两个值，字幕条的自绘玻璃也吃同一组参数，跟着一起推
    if (
      'fontSize' in patch ||
      'maxLines' in patch ||
      'glassBackground' in patch ||
      'glassBlur' in patch ||
      'glassTint' in patch
    ) {
      subWin.webContents.send('sub:style', styleOf(after));
    }
    if ('targetLang' in patch) history = [];
    // 音乐模式只换切句参数，不用重新加载模型
    if ('musicMode' in patch && workerReady) {
      sendToWorker({ type: 'vad', vad: { music: !!after.musicMode } });
    }
    if ('provider' in patch) {
      /* 下一句自动生效 */
    }
    pushState();
    return config.publicView();
  });

  ipcMain.handle('ui:set-secret', (_e, { field, value }) => {
    if (!['deepseekKey', 'customKey'].includes(field)) return { ok: false };
    config.set({ [field]: String(value || '').trim() });
    pushState();
    return { ok: true, view: config.publicView() };
  });

  ipcMain.handle('ui:start', async () => {
    await startPipeline();
    return { state, lastError };
  });

  ipcMain.handle('ui:stop', () => {
    stopPipeline();
    return { state };
  });

  ipcMain.handle('ui:test-translate', async () => {
    const s = config.get();
    const r = await translate('This is a subtitle test.', {
      sourceLang: 'en',
      targetLang: s.targetLang,
      settings: s,
      history: [],
    });
    return r;
  });

  ipcMain.handle('ui:download-models', async (e) => {
    const r = await models.download((p) => {
      if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('ui:download', p);
    });
    pushState();
    return r;
  });

  ipcMain.handle('ui:quit', () => {
    quitApp();
    return true;
  });

  ipcMain.handle('ui:hide-subtitle', () => {
    if (subWin) subWin.webContents.send('sub:clear');
    return true;
  });

  // 字幕窗口回调
  ipcMain.on('sub:resize', (_e, { w, h }) => positionSubtitle(w, h));
  ipcMain.on('sub:moved', () => {
    if (!subWin || subWin.isDestroyed()) return;
    const b = subWin.getBounds();
    const d = screen.getPrimaryDisplay();
    const cx = Math.max(0, Math.min(1, (b.x + b.width / 2 - d.workArea.x) / d.workArea.width));
    const offsetY = Math.round(d.workArea.y + d.workArea.height - (b.y + b.height));
    config.set({ subtitleXCenter: cx, subtitleOffsetY: offsetY });
  });
  ipcMain.on('sub:want-open-panel', () => setExpanded(true));
}

function styleOf(c) {
  const d = screen.getPrimaryDisplay();
  return {
    fontSize: c.fontSize,
    maxLines: c.maxLines,
    glassBackground: c.glassBackground,
    clickThrough: c.clickThrough,
    // 字幕条也改自绘了，模糊/白度跟面板共用同一组滑块值
    glassBlur: c.glassBlur,
    glassTint: c.glassTint,
    maxWidth: Math.min(1100, Math.round(d.workArea.width * 0.86) - 4),
  };
}

// ---------------------------------------------------------------- 生命周期

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // 背景快照供给渲染层：自定义协议直接回 BMP，省掉一次 IPC 拷贝与解码排队
  protocol.registerSchemesAsPrivileged([
    { scheme: 'bgframe', privileges: { standard: true, secure: true, supportFetchAPI: true } },
    { scheme: 'subbg', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);

  app.on('second-instance', () => {
    if (panelWin) {
      panelWin.show();
      setExpanded(true);
    }
  });

  app.whenReady().then(async () => {
    protocol.handle('bgframe', () => {
      try {
        const buf = fs.readFileSync(bgfeed.pathOf());
        return new Response(buf, {
          headers: { 'content-type': 'image/bmp', 'cache-control': 'no-store' },
        });
      } catch (e) {
        return new Response('', { status: 404 });
      }
    });
    protocol.handle('subbg', () => {
      try {
        const buf = fs.readFileSync(subFeed.pathOf());
        return new Response(buf, {
          headers: { 'content-type': 'image/bmp', 'cache-control': 'no-store' },
        });
      } catch (e) {
        return new Response('', { status: 404 });
      }
    });

    app.setAppUserModelId('com.local.subtitle');
    Menu.setApplicationMenu(null);
    createPanel();
    createSubtitle();
    createTray();
    registerIpc();

    // 字幕页自己就绪时再发初始样式：两个窗口是同时创建的，
    // 挂在面板的 did-finish-load 上会在字幕还没加载完时发出去，消息直接丢掉
    // （表现就是启动后字幕条没有玻璃、字号还是默认值）。
    subWin.webContents.once('did-finish-load', () => {
      const c = config.get();
      subWin.webContents.send('sub:style', styleOf(c));
      applySubtitleMaterial();
      setSubtitleInteractive(!c.clickThrough);
    });

    // 等渲染层就绪后同步一次状态
    panelWin.webContents.once('did-finish-load', () => {
      const c = config.get();
      currentSource = c.source || null;
      if (currentSource && currentSource.pid && !isAlive(currentSource.pid)) {
        currentSource = null;
        config.set({ source: null });
      }
      // 字幕窗口初始尺寸由渲染层量出来
      pushState();
    });

    if (config.get('autoStart')) {
      setTimeout(() => startPipeline().catch(() => {}), 1200);
    }

    if (demoPidArg) {
      config.set({ source: { pid: demoPidArg, hwnd: 0, title: 'TTS 测试', exe: 'powershell.exe' } });
      setTimeout(() => startPipeline().catch((e) => console.error(e)), 500);
    }

    if (DEMO) {
      // 自检逻辑全在 scripts/demo.js：这里只把窗口 / 管线的访问入口注进去，
      // 主进程不再夹带几百行自检代码。
      require('../scripts/demo').install({
        get panelWin() {
          return panelWin;
        },
        get subWin() {
          return subWin;
        },
        get state() {
          return state;
        },
        get lastError() {
          return lastError;
        },
        set lastError(v) {
          lastError = v;
        },
        get worker() {
          return worker;
        },
        get workerReady() {
          return workerReady;
        },
        get contentH() {
          return contentH;
        },
        get edgeArmed() {
          return edgeArmed;
        },
        get panelIgnoring() {
          return panelIgnoring;
        },
        setExpanded,
        setState,
        setPanelInteractive,
        pollEdge,
        stopEdgeWatch,
        startEdgeWatch,
        showSubtitle,
        startPipeline,
        stopPipeline,
        displayForPanel,
        maxPanelHeight,
        onWorkerMessage,
        forkWorker,
        sendToWorker,
        EDGE_PX,
        EXPANDED,
        COLLAPSED,
        config,
        models,
      });
    }
  });

  app.on('window-all-closed', () => {
    // 托盘常驻，不退出
  });

  app.on('before-quit', () => {
    quitting = true;
    capture.stop();
    bgfeed.stop();
    subFeed.stop();
  });
}
