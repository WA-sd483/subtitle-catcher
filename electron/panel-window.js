// 面板窗口：创建、展开/收起形变、鼠标穿透与「贴顶才活」的边缘触发、背景抓屏供给。
//
// 不碰识别管线 —— 状态栏要显示的内容由 main.js 注入的 status() 提供，
// 这样面板模块只依赖窗口和配置，不需要知道识别进程长什么样。
const { BrowserWindow, screen } = require('electron');
const path = require('path');

const config = require('./config');
const bgfeed = require('./bgfeed');
const C = require('./constants');
const { DEMO, CAPTURABLE } = require('./flags');

// 收起态：顶部居中一条小横条，紧贴屏幕最上边（y 由 workArea.y 决定，不再留空隙）。
// 宽度和展开态一致 —— 展开时就只剩「往下滑出来」这一个动作，没有横向变化。
const EXPANDED = { w: C.PANEL.W };
const COLLAPSED = { w: EXPANDED.w, h: C.PANEL.COLLAPSED_H };
const MAX_H_RATIO = C.PANEL.MAX_H_RATIO;
// 收起态只有鼠标顶到屏幕最上边这几 px 才把窗口变成可点击（其余时间整块鼠标穿透），
// 否则它会挡到全屏软件顶部的工具栏
const EDGE_PX = C.PANEL.EDGE_PX;

let win = null;
let quitting = false;
let expanded = false;
let morphing = false; // 形变动画进行中（此时不接受外部改尺寸）
let morphStats = null; // 开发自检：统计形变帧率
let rendererReady = false; // 渲染层是否已挂好 IPC 监听
let contentH = 0; // 渲染层报上来的内容高度
let morphGuard = null;
let lastFrameH = COLLAPSED.h;
let panelIgnoring = null; // null = 还没设过；true = 鼠标穿透中
let edgeArmed = false; // 鼠标是否「从屏幕最上边」进入过收起条
let edgeTimer = null;
let warmingUp = false;

// main.js 注入：返回 { state, lastError, source, workerReady }
let status = () => ({ state: 'idle', lastError: '', source: null, workerReady: false });

function init(opts) {
  if (opts && opts.status) status = opts.status;
}

// ---------------------------------------------------------------- 屏幕几何

function centerOf(w) {
  const b = w.getBounds();
  return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
}

function displayForPanel() {
  const point = win && !win.isDestroyed() ? centerOf(win) : screen.getCursorScreenPoint();
  return screen.getDisplayNearestPoint(point);
}

function maxPanelHeight() {
  const d = displayForPanel();
  return Math.max(C.PANEL.MIN_H, Math.round(d.workArea.height * MAX_H_RATIO));
}

// 目标展开高度：内容不足就不撑满，超过一半屏高就截断（超出部分滚动）
function expandedHeight() {
  const cap = maxPanelHeight();
  if (contentH > 0) return Math.max(C.PANEL.MIN_H, Math.min(Math.round(contentH), cap));
  return cap;
}

// ---------------------------------------------------------------- 创建

function create() {
  const d = screen.getPrimaryDisplay();
  const b = {
    x: Math.round(d.workArea.x + (d.workArea.width - COLLAPSED.w) / 2),
    // 紧贴屏幕最上边：不留任何空隙
    y: d.workArea.y,
    width: COLLAPSED.w,
    height: COLLAPSED.h,
  };

  win = new BrowserWindow({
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
      // 预加载脚本要 require 本项目的 electron/constants.js（渲染层的滑块上限从那里取）。
      // Electron 20 起 preload 默认跑在沙箱里，只能 require('electron')，所以这里显式关掉沙箱 ——
      // 渲染层仍然拿不到 Node（nodeIntegration: false + contextIsolation: true），
      // 而且本窗口只加载本地文件。
      sandbox: false,
      spellcheck: false,
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  // Windows 默认最小窗口高度约 38px —— 正好等于收起态高度，边界上还是会被系统顶回去，显式放开
  try {
    win.setMinimumSize(1, 1);
  } catch (e) {}
  // 圆角交给 CSS（截屏回填那层要被 border-radius 裁掉），不用 setShape，也不用 DWM 圆角
  // 内容保护：让面板对自己的抓屏隐身，否则背景快照会把面板自己拍进去
  if (!CAPTURABLE) {
    try {
      win.setContentProtection(true);
    } catch (e) {}
  }
  win.loadFile(path.join(__dirname, '..', 'renderer', 'panel', 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    // 收起态默认整块鼠标穿透，只有鼠标贴到屏幕最上边才「活过来」
    setInteractive(false);
    startEdgeWatch();
    syncFeed();
    // 渲染层就绪后预热一次首绘
    setTimeout(() => warmup(), 600);
  });

  win.on('blur', () => {
    if (DEMO) return;
    if (expanded) setExpanded(false);
  });

  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });

  return win;
}

function getWin() {
  return win;
}

// 预热：先把面板按展开尺寸完整绘制一次（整页 opacity:0，看不见），
// 否则第一次点开会卡 ~100ms —— 那是面板内容的首次光栅化
async function warmup() {
  if (!win || win.isDestroyed() || expanded || warmingUp) return;
  warmingUp = true;
  const d = displayForPanel();
  try {
    await win.webContents.executeJavaScript(
      "document.body.classList.add('warmup','expanded','glass-on','morphing')"
    );
    // 顺手把背景糊图也光栅化一遍：否则第一次展开要现算一次 10px 模糊（实测卡 130ms）
    await win.webContents.executeJavaScript('ensureFrame().then(() => true)');
    win.setBounds(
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
      win.setBounds(
        {
          x: Math.round(d.workArea.x + (d.workArea.width - COLLAPSED.w) / 2),
          y: d.workArea.y,
          width: COLLAPSED.w,
          height: COLLAPSED.h,
        },
        false
      );
    }
    await win.webContents.executeJavaScript(
      "document.body.classList.remove('warmup','expanded','glass-on','morphing')"
    );
    syncFeed();
  } catch (e) {
    /* 预热失败不影响主流程 */
  }
  warmingUp = false;
}

// 背景快照的抓取区域固定按「完全展开」的尺寸算。
// 这样窗口从 468×38 长到 468×H 的过程中，只是把同一张模糊图多露出来一点：
// 不换帧、不重采样、不重新跑滤镜 —— 整个动画期间背景一直是糊的，也不会突变。
function feedRect() {
  const d = displayForPanel();
  const w = EXPANDED.w;
  const h = maxPanelHeight();
  return { x: Math.round(d.workArea.x + (d.workArea.width - w) / 2), y: d.workArea.y, width: w, height: h };
}

function syncFeed() {
  if (!win || win.isDestroyed()) return;
  const d = displayForPanel();
  const rect = feedRect();
  const pads = bgfeed.start(
    rect,
    { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height },
    d.scaleFactor,
    expanded ? C.PANEL.FPS_EXPANDED : C.PANEL.FPS_COLLAPSED
  );
  // 每个方向实际能外扩多少（贴屏幕边的那侧会被裁），渲染层据此摆放背景图；
  // w/h 是基准矩形，渲染层用它算横向偏移
  win.webContents.send('ui:bgpad', { ...pads, w: rect.width, h: rect.height });
}

function applyBounds(w, h) {
  if (!win || win.isDestroyed()) return;
  const d = displayForPanel();
  const H = Math.max(COLLAPSED.h, Math.min(Math.round(h), maxPanelHeight()));
  const W = Math.round(w);
  win.setBounds(
    {
      x: Math.round(d.workArea.x + (d.workArea.width - W) / 2),
      y: d.workArea.y,
      width: W,
      height: H,
    },
    false
  );
  if (DEMO && H < 60) console.log('[bounds] ask', W, H, '=> get', JSON.stringify(win.getBounds()));
  lastFrameH = H;
}

// ---------------------------------------------------------------- 鼠标穿透 / 边缘触发
// 收起态整块默认鼠标穿透（否则会挡住全屏软件顶部的工具栏）；
// 只有鼠标顶到屏幕最上边 EDGE_PX 以内、且横向落在收起条范围内时，才临时变成可点击。
// 用轮询而不是渲染层的 mousemove：穿透状态下事件收不到，轮询最稳、也不依赖渲染层忙不忙。

function setInteractive(v) {
  if (!win || win.isDestroyed()) return;
  const ignore = !v;
  if (panelIgnoring === ignore) return;
  panelIgnoring = ignore;
  try {
    win.setIgnoreMouseEvents(ignore, { forward: true });
  } catch (e) {}
  // 收起态下进出边缘触发时，顺便把悬停毛玻璃一起开/关
  win.webContents.send('ui:hover-state', v);
}

function pollEdge(pt) {
  if (!win || win.isDestroyed() || quitting) return;
  if (expanded || morphing) {
    edgeArmed = false;
    setInteractive(true);
    return;
  }
  // pt 只给自检用：让 --demo-hover 能塞假的鼠标坐标做确定性验证
  const p = pt || screen.getCursorScreenPoint();
  const b = win.getBounds();
  const inX = p.x >= b.x && p.x < b.x + b.width;
  const inside = inX && p.y >= b.y && p.y < b.y + b.height;
  if (!edgeArmed) {
    // 必须「顶到」最上边才算数：光标越过上沿一点点（多屏时可能为负）也接受
    if (inX && p.y >= b.y - 1 && p.y <= b.y + EDGE_PX) edgeArmed = true;
  } else if (!inside) {
    // 一旦从顶上「蹭」进来，就允许在整条横条里活动；移出横条才失效
    edgeArmed = false;
  }
  setInteractive(edgeArmed);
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

// ---------------------------------------------------------------- 展开 / 收起

// 形变结束：落到精确尺寸、同步抓屏区域
function finishMorph(on) {
  clearTimeout(morphGuard);
  morphing = false;
  if (!win || win.isDestroyed()) return;
  if (on) {
    applyBounds(EXPANDED.w, expandedHeight());
  } else {
    applyBounds(COLLAPSED.w, COLLAPSED.h);
    // 收起后立刻恢复穿透，别挡着下面那 38px
    edgeArmed = false;
    setInteractive(false);
  }
  syncFeed();
  if (on && !DEMO) win.focus();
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
  if (!win || win.isDestroyed()) return;
  if (expanded === v) return;
  expanded = v;

  if (v) {
    if (win.isMinimized()) win.restore();
    win.show();
    // 展开过程中要能点面板，先无条件变成可交互
    edgeArmed = true;
    setInteractive(true);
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
  win.webContents.send('ui:morph', {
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

function isExpanded() {
  return expanded;
}

// ---------------------------------------------------------------- 状态回写

function pushState() {
  if (!win || win.isDestroyed()) return;
  const s = status();
  win.webContents.send('ui:state', {
    expanded,
    state: s.state,
    lastError: s.lastError,
    source: s.source,
    settings: config.publicView(),
    workerReady: s.workerReady,
  });
}

function setRendererReady(v) {
  rendererReady = !!v;
}

function isRendererReady() {
  return rendererReady;
}

function setContentH(h) {
  contentH = Math.round(h);
}

// 渲染层每帧发来的尺寸（形变动画由渲染层 rAF 驱动，才能真 60fps）
function trackMorphFrame(w, h) {
  if (!win || win.isDestroyed()) return;
  if (!morphStats) morphStats = { n: 0, t0: performance.now(), gaps: [], last: 0 };
  const now = performance.now();
  if (morphStats.last) morphStats.gaps.push(now - morphStats.last);
  morphStats.last = now;
  morphStats.n++;
  applyBounds(w, h);
}

// 渲染层量出内容高度：只在「已展开且没在动画」时跟着改窗口，避免和形变打架
function applyContentHeight(h) {
  if (!h || h < 100) return;
  contentH = Math.round(h);
  if (!expanded || morphing || !win || win.isDestroyed()) return;
  const height = Math.max(C.PANEL.MIN_H, contentH);
  if (Math.abs(lastFrameH - height) < 2) return;
  applyBounds(EXPANDED.w, height);
  syncFeed();
}

function isMorphing() {
  return morphing;
}

function setQuitting(v) {
  quitting = !!v;
}

function destroy() {
  if (win && !win.isDestroyed()) win.destroy();
}

module.exports = {
  init,
  create,
  getWin,
  setExpanded,
  isExpanded,
  isMorphing,
  pushState,
  applyBounds,
  finishMorph,
  pollEdge,
  startEdgeWatch,
  stopEdgeWatch,
  setInteractive,
  displayForPanel,
  maxPanelHeight,
  expandedHeight,
  syncFeed,
  warmup,
  trackMorphFrame,
  applyContentHeight,
  setRendererReady,
  isRendererReady,
  setContentH,
  setQuitting,
  destroy,
  // 自检用
  state: () => ({ expanded, edgeArmed, panelIgnoring, contentH, morphStats }),
  EDGE_PX,
  EXPANDED,
  COLLAPSED,
};
