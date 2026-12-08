// 主进程入口：只负责「启动、托盘、IPC 通道、把三块拼起来」。
//
// 三块各自独立：
//   panel-window.js    面板窗口（形变、边缘触发、抓屏供给）
//   subtitle-window.js 字幕窗口（定位、样式、淡出）
//   pipeline.js        识别管线（音频捕获、识别进程、翻译、推字幕）
// 这里不写业务逻辑，只做接线；要改某一块的行为，去对应文件。
const { app, ipcMain, Tray, Menu, nativeImage, screen, nativeTheme, protocol } = require('electron');
const path = require('path');
const fs = require('fs');

const config = require('./config');
const models = require('./models');
const bgfeed = require('./bgfeed');
const { listWindows } = require('./audio');
const panel = require('./panel-window');
const sub = require('./subtitle-window');
const pipeline = require('./pipeline');
const { DEMO, demoPid } = require('./flags');
const C = require('./constants');

let tray = null;
let quitting = false;
const iconCache = new Map(); // exe 路径 -> 图标 dataURL（只缓存取过的，通常两三个）

nativeTheme.themeSource = 'light'; // 黑字白描边要压在浅色玻璃上才读得清

// ---------------------------------------------------------------- 托盘

function createTray() {
  const iconPath = path.join(__dirname, '..', 'assets', 'tray.png');
  let img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) img = nativeImage.createEmpty();
  // 托盘图标按系统缩放比例出图：写死 16×16 在 150% 缩放下会被系统拉伸成一团糊
  const scale = screen.getPrimaryDisplay().scaleFactor || 1;
  const side = Math.max(16, Math.round(16 * scale));
  tray = new Tray(img.resize({ width: side, height: side }));
  tray.setToolTip('字幕');
  rebuildTrayMenu();
  tray.on('click', () => {
    if (panel.isExpanded()) panel.setExpanded(false);
    else {
      panel.getWin().show();
      panel.setExpanded(true);
    }
  });
}

function rebuildTrayMenu() {
  if (!tray) return;
  const running = pipeline.state === 'listening';
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: panel.isExpanded() ? '收起面板' : '打开面板', click: () => panel.setExpanded(!panel.isExpanded()) },
      { type: 'separator' },
      {
        label: running ? '暂停识别' : '开始识别',
        click: () => (running ? pipeline.stop() : pipeline.start()),
      },
      { label: '清空字幕', click: () => sub.clearNow() },
      { type: 'separator' },
      { label: '退出', click: () => quitApp() },
    ])
  );
}

function quitApp() {
  quitting = true;
  panel.setQuitting(true);
  sub.setQuitting(true);
  pipeline.shutdown();
  panel.stopEdgeWatch();
  sub.destroy();
  panel.destroy();
  app.quit();
}

// 状态一变就刷面板状态栏和托盘菜单
function onPipelineChange() {
  panel.pushState();
  rebuildTrayMenu();
}

// ---------------------------------------------------------------- IPC

function registerIpc() {
  ipcMain.handle('ui:hello', () => ({
    expanded: panel.isExpanded(),
    state: pipeline.state,
    lastError: pipeline.lastError,
    source: pipeline.source,
    settings: config.publicView(),
    workerReady: pipeline.workerReady,
    models: models.status(),
    appVersion: app.getVersion(),
  }));

  ipcMain.on('ui:expand', (_e, v) => panel.setExpanded(!!v));

  // 渲染层挂好监听后才会处理 ui:morph —— 在此之前发的动画指令会被丢掉
  ipcMain.on('ui:ready', () => {
    panel.setRendererReady(true);
    panel.syncFeed(); // 渲染层可能错过了启动时那一次，这里补一发（背景图几何全靠它）
    if (panel.isExpanded()) panel.applyBounds(C.PANEL.W, panel.expandedHeight());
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
  ipcMain.on('ui:bounds', (_e, w, h) => panel.trackMorphFrame(w, h));

  // 形变结束（渲染层报的）
  ipcMain.on('ui:morph-done', (_e, on) => {
    if (!panel.isMorphing()) return;
    panel.finishMorph(!!on);
  });

  // 渲染层量出内容高度：只在「已展开且没在动画」时跟着改窗口，避免和形变打架
  ipcMain.on('ui:panel-height', (_e, h) => panel.applyContentHeight(h));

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

  ipcMain.handle('ui:set-source', async (_e, win) => pipeline.setSource(win));

  ipcMain.handle('ui:set-setting', async (_e, patch) => {
    const after = config.set(patch);

    // 样式相关立刻生效
    if ('glassBackground' in patch) sub.applyMaterial();
    if ('clickThrough' in patch) sub.setInteractive(!after.clickThrough);
    // 质感滑块只管面板的那两个值，字幕条的自绘玻璃也吃同一组参数，跟着一起推
    if (
      'fontSize' in patch ||
      'maxLines' in patch ||
      'glassBackground' in patch ||
      'glassBlur' in patch ||
      'glassTint' in patch
    ) {
      sub.getWin().webContents.send('sub:style', sub.styleOf(after));
    }
    if ('targetLang' in patch) pipeline.resetHistory();
    // 音乐模式只换切句参数，不用重新加载模型
    if ('musicMode' in patch && pipeline.workerReady) {
      pipeline.sendToWorker({ type: 'vad', vad: { music: !!after.musicMode } });
    }
    panel.pushState();
    return config.publicView();
  });

  ipcMain.handle('ui:set-secret', (_e, { field, value }) => {
    if (!['deepseekKey', 'customKey'].includes(field)) return { ok: false };
    config.set({ [field]: String(value || '').trim() });
    panel.pushState();
    return { ok: true, view: config.publicView() };
  });

  ipcMain.handle('ui:start', async () => {
    await pipeline.start();
    return { state: pipeline.state, lastError: pipeline.lastError };
  });

  ipcMain.handle('ui:stop', () => {
    pipeline.stop();
    return { state: pipeline.state };
  });

  ipcMain.handle('ui:download-models', async () => {
    const r = await models.download((p) => {
      const w = panel.getWin();
      if (w && !w.isDestroyed()) w.webContents.send('ui:download', p);
    });
    panel.pushState();
    return r;
  });

  // 字幕窗口回调（拖动位置由 subWin 的 moved 事件处理，不走渲染层）
  ipcMain.on('sub:resize', (_e, { w, h }) => sub.position(w, h));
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
    if (panel.getWin()) {
      panel.getWin().show();
      panel.setExpanded(true);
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
        const buf = fs.readFileSync(sub.pathOf());
        return new Response(buf, {
          headers: { 'content-type': 'image/bmp', 'cache-control': 'no-store' },
        });
      } catch (e) {
        return new Response('', { status: 404 });
      }
    });

    app.setAppUserModelId('com.local.subtitle');
    Menu.setApplicationMenu(null);

    // 面板要知道「当前识别状态」才能画状态栏，这里把读取入口注进去（单向依赖）
    panel.init({ status: () => pipeline.status() });
    pipeline.init({ onChange: onPipelineChange });

    panel.create();
    sub.create();
    createTray();
    registerIpc();

    // 字幕页自己就绪时再发初始样式：两个窗口是同时创建的，
    // 挂在面板的 did-finish-load 上会在字幕还没加载完时发出去，消息直接丢掉
    // （表现就是启动后字幕条没有玻璃、字号还是默认值）。
    sub.getWin().webContents.once('did-finish-load', () => {
      const c = config.get();
      sub.getWin().webContents.send('sub:style', sub.styleOf(c));
      sub.applyMaterial();
      sub.setInteractive(!c.clickThrough);
    });

    // 等渲染层就绪后同步一次状态
    panel.getWin().webContents.once('did-finish-load', () => {
      const c = config.get();
      if (c.source && c.source.pid && !isAlive(c.source.pid)) config.set({ source: null });
      panel.pushState();
    });

    if (config.get('autoStart')) {
      setTimeout(() => pipeline.start().catch(() => {}), 1200);
    }

    if (demoPid) {
      config.set({ source: { pid: demoPid, hwnd: 0, title: 'TTS 测试', exe: 'powershell.exe' } });
      setTimeout(() => pipeline.start().catch((e) => console.error(e)), 500);
    }

    if (DEMO) {
      // 自检逻辑全在 scripts/demo.js：这里只把窗口 / 管线的访问入口注进去
      require('../scripts/demo').install({
        get panelWin() {
          return panel.getWin();
        },
        get subWin() {
          return sub.getWin();
        },
        get state() {
          return pipeline.state;
        },
        get lastError() {
          return pipeline.lastError;
        },
        set lastError(v) {
          pipeline.lastError = v;
        },
        get worker() {
          return pipeline.worker;
        },
        get workerReady() {
          return pipeline.workerReady;
        },
        get contentH() {
          return panel.state().contentH;
        },
        get edgeArmed() {
          return panel.state().edgeArmed;
        },
        get panelIgnoring() {
          return panel.state().panelIgnoring;
        },
        setExpanded: (v) => panel.setExpanded(v),
        // 自检里需要把状态摆到任意一档（比如模拟「捕获超时」），直接用管线的 setState
        setState: (s) => pipeline.setState(s),
        setPanelInteractive: (v) => panel.setInteractive(v),
        pollEdge: (pt) => panel.pollEdge(pt),
        stopEdgeWatch: () => panel.stopEdgeWatch(),
        startEdgeWatch: () => panel.startEdgeWatch(),
        showSubtitle: (t, o) => sub.show(t, o),
        quitApp,
        startPipeline: () => pipeline.start(),
        stopPipeline: () => pipeline.stop(),
        displayForPanel: () => panel.displayForPanel(),
        maxPanelHeight: () => panel.maxPanelHeight(),
        onWorkerMessage: (m) => pipeline.onWorkerMessage(m),
        forkWorker: () => pipeline.forkWorker(),
        sendToWorker: (m) => pipeline.sendToWorker(m),
        EDGE_PX: panel.EDGE_PX,
        EXPANDED: panel.EXPANDED,
        COLLAPSED: panel.COLLAPSED,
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
    panel.setQuitting(true);
    sub.setQuitting(true);
    pipeline.shutdown();
    bgfeed.stop();
    sub.stopFeed();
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
