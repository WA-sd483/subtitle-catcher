// 动画策略基准：在「真实面板页面」上分别跑三种展开方式，量帧间隔 / 卡顿 / 耗时 / CPU
// 用法：electron.exe scripts/anim-bench.js
const { app, BrowserWindow, screen, nativeTheme, ipcMain } = require('electron');
const path = require('path');

const C = { w: 212, h: 30 };
const E = { w: 468, h: 480 }; // 新的上限（屏高 960 的一半）
const DUR = 200;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const easeOut = (t) => 1 - Math.pow(1 - t, 3);

nativeTheme.themeSource = 'light';

let win;
let d;

// 缓存的形状，避免每帧重算
function shapeRects(w, h, r) {
  const radius = Math.min(r, Math.floor(Math.min(w, h) / 2));
  const rects = [];
  for (let y = 0; y < h; y++) {
    let x = 0;
    const dyTop = radius - y - 0.5;
    const dyBottom = y - (h - radius) + 0.5;
    const dy = y < radius ? dyTop : y >= h - radius ? dyBottom : 0;
    if (dy > 0) x = Math.round(radius - Math.sqrt(Math.max(0, radius * radius - dy * dy)));
    const width = w - 2 * x;
    const last = rects[rects.length - 1];
    if (last && last.x === x && last.width === width && last.y + last.height === y) last.height += 1;
    else rects.push({ x, y, width, height: 1 });
  }
  return rects;
}
const shapeCache = new Map();
function setShapeCached(w, h, r) {
  const key = `${w}x${h}x${r}`;
  let rects = shapeCache.get(key);
  if (!rects) {
    rects = shapeRects(w, h, r);
    shapeCache.set(key, rects);
  }
  try {
    win.setShape(rects);
  } catch (e) {}
}

function bounds(w, h) {
  return { x: Math.round(d.workArea.x + (d.workArea.width - w) / 2), y: d.workArea.y, width: w, height: h };
}

async function resetCollapsed() {
  await win.webContents.executeJavaScript(`window.__raf = null; document.body.classList.remove('expanded'); document.body.classList.add('collapsed');`);
  try {
    win.setBackgroundMaterial('none');
  } catch (e) {}
  win.setBounds(bounds(C.w, C.h), false);
  setShapeCached(C.w, C.h, C.h / 2);
  await sleep(260);
}

// 渲染层 rAF 采样，用来判断“画面真的在刷新”还是主进程在自嗨
const startRaf = `window.__raf = []; (function loop(){ window.__raf.push(performance.now()); if (window.__raf.length < 400) requestAnimationFrame(loop); })();`;

function stats(arr) {
  if (!arr.length) return { n: 0 };
  const s = arr.slice().sort((a, b) => a - b);
  const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
  return {
    n: arr.length,
    avg: +avg.toFixed(1),
    p95: +s[Math.min(s.length - 1, Math.floor(s.length * 0.95))].toFixed(1),
    max: +s[s.length - 1].toFixed(1),
  };
}

const gaps = (ts) => ts.slice(1).map((t, i) => t - ts[i]);

async function runTween(frames) {
  const cpu0 = process.cpuUsage();
  const mainTs = [];
  const done = new Promise((resolve) => {
    const t0 = performance.now();
    let i = 0;
    const step = () => {
      const now = performance.now();
      mainTs.push(now);
      const t = Math.min(1, (now - t0) / DUR);
      const e = easeOut(t);
      const w = Math.round(C.w + (E.w - C.w) * e);
      const h = Math.round(C.h + (E.h - C.h) * e);
      win.setBounds(bounds(w, h), false);
      setShapeCached(w, h, Math.round(16 * e + (C.h / 2) * (1 - e)));
      i++;
      if (t >= 1) return resolve(performance.now() - t0);
      setTimeout(step, 16);
    };
    step();
  });
  const total = await done;
  const cpu = process.cpuUsage(cpu0);
  return { mainTs, total, cpuMs: +((cpu.user + cpu.system) / 1000).toFixed(1) };
}

async function runOnce(strategy) {
  await resetCollapsed();
  win.webContents.send('bench:expanded', true);
  await win.webContents.executeJavaScript(startRaf);
  await sleep(60);

  let res;
  if (strategy === 'tween') {
    res = await runTween();
  } else if (strategy === 'stepped') {
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const ts = [];
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const e = easeOut(i / steps);
      const w = Math.round(C.w + (E.w - C.w) * e);
      const h = Math.round(C.h + (E.h - C.h) * e);
      ts.push(performance.now());
      win.setBounds(bounds(w, h), false);
      setShapeCached(w, h, Math.round(16 * e + (C.h / 2) * (1 - e)));
      await sleep(DUR / steps);
    }
    const cpu = process.cpuUsage(cpu0);
    res = { mainTs: ts, total: performance.now() - t0, cpuMs: +((cpu.user + cpu.system) / 1000).toFixed(1) };
  } else if (strategy === 'content') {
    // 一次性跳到最终尺寸，内容做缩放淡入
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    win.setBounds(bounds(E.w, E.h), false);
    setShapeCached(E.w, E.h, 16);
    const cpu = process.cpuUsage(cpu0);
    await sleep(40);
    res = { mainTs: [t0, performance.now()], total: performance.now() - t0, cpuMs: +((cpu.user + cpu.system) / 1000).toFixed(1) };
  } else if (strategy === 'tween-raf') {
    // 渲染层 rAF 驱动（能到 60fps），逐帧把尺寸发给主进程
    const cpu0 = process.cpuUsage();
    const ts = await win.webContents.executeJavaScript(`new Promise((resolve) => {
      const t0 = performance.now();
      const ts = [];
      const loop = () => {
        const now = performance.now();
        ts.push(now);
        const t = Math.min(1, (now - t0) / ${DUR});
        const e = 1 - Math.pow(1 - t, 3);
        window.api.benchBounds(
          Math.round(${C.w} + (${E.w} - ${C.w}) * e),
          Math.round(${C.h} + (${E.h} - ${C.h}) * e)
        );
        if (t >= 1) return resolve(ts);
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    })`);
    const cpu = process.cpuUsage(cpu0);
    res = { mainTs: ts, total: ts[ts.length - 1] - ts[0], cpuMs: +((cpu.user + cpu.system) / 1000).toFixed(1) };
  } else if (strategy === 'current-acrylic') {
    // 现有实现 + 系统亚克力：验证“卡顿到底是不是材质切换造成的”
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const ts = [t0];
    win.setBounds(bounds(E.w, 660), false);
    setShapeCached(E.w, 660, 16);
    win.focus();
    ts.push(performance.now());
    const m0 = performance.now();
    try {
      win.setBackgroundMaterial('acrylic');
    } catch (e) {}
    ts.push(performance.now());
    const cpu = process.cpuUsage(cpu0);
    res = {
      mainTs: ts,
      total: performance.now() - t0,
      cpuMs: +((cpu.user + cpu.system) / 1000).toFixed(1),
      materialMs: +(performance.now() - m0).toFixed(1),
    };
  } else if (strategy === 'current') {
    // 现有实现：直接跳到 660 高 + 设形状 + 材质 + 抢焦点
    const cpu0 = process.cpuUsage();
    const t0 = performance.now();
    const ts = [t0];
    win.setBounds(bounds(E.w, 660), false);
    setShapeCached(E.w, 660, 16);
    win.focus();
    ts.push(performance.now());
    const cpu = process.cpuUsage(cpu0);
    res = { mainTs: ts, total: performance.now() - t0, cpuMs: +((cpu.user + cpu.system) / 1000).toFixed(1) };
  }

  await sleep(260);
  const raf = await win.webContents.executeJavaScript('window.__raf || []');
  res.rafGaps = gaps(raf).filter((g) => g > 0);
  return res;
}

function setShapeCost() {
  const t0 = performance.now();
  const N = 40;
  for (let i = 0; i < N; i++) {
    const h = 30 + ((480 - 30) * i) / N;
    const key = `m${i}`;
    shapeCache.delete(key);
    setShapeCached(E.w, Math.round(h), 16);
  }
  return +((performance.now() - t0) / N).toFixed(2);
}

app.whenReady().then(async () => {
  d = screen.getPrimaryDisplay();

  // 渲染层每帧发来的目标尺寸
  ipcMain.on('bench:bounds', (_e, w, h) => {
    if (!win || win.isDestroyed()) return;
    win.setBounds(bounds(w, h), false);
    setShapeCached(w, h, Math.round(16));
  });

  win = new BrowserWindow({
    ...bounds(C.w, C.h),
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'bench-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // 用真实面板页面，保证量到的是真内容的重排成本
  win.loadFile(path.join(__dirname, '..', 'renderer', 'panel', 'index.html'));
  await new Promise((r) => win.webContents.once('did-finish-load', r));
  win.show();
  win.focus();
  await sleep(900);

  const strategies = [
    ['tween-raf', '渲染层 rAF 驱动逐帧形变'],
    ['tween', '主进程定时器驱动逐帧形变'],
    ['stepped', '分段跳 8 步 + 内容缩放'],
    ['content', '只动内容，窗口一次到位'],
    ['current', '现有实现（660 高硬跳，无材质）'],
    ['current-acrylic', '现有实现（660 高硬跳 + 系统亚克力）'],
  ];

  console.log(`\n每个策略跑 3 轮，取中位数。窗口 ${C.w}×${C.h} → ${E.w}×${E.h}，时长 ${DUR}ms\n`);
  console.log('策略'.padEnd(30), '主进程帧数', '主进程帧间隔 均/p95/最大(ms)', '渲染层帧间隔 均/p95/最大(ms)', '完全到位(ms)', 'CPU(ms)');

  for (const [key, label] of strategies) {
    const runs = [];
    for (let i = 0; i < 3; i++) runs.push(await runOnce(key));
    const pick = runs.sort((a, b) => a.total - b.total)[1] || runs[0];
    const ms = stats(gaps(pick.mainTs));
    const rs = stats(pick.rafGaps);
    console.log(
      label.padEnd(30),
      String(ms.n).padStart(10),
      `${ms.avg}/${ms.p95}/${ms.max}`.padStart(28),
      `${rs.avg}/${rs.p95}/${rs.max}`.padStart(28),
      String(pick.total.toFixed(1)).padStart(12),
      String(pick.cpuMs).padStart(8)
    );
  }

  console.log(`\nsetShape 单次开销：${setShapeCost()} ms`);
  await sleep(200);
  app.exit(0);
});
