const $ = (s) => document.querySelector(s);

const LANGS = [
  { v: 'zh-Hans', label: '简体' },
  { v: 'zh-Hant', label: '繁體' },
  { v: 'en', label: 'English' },
  { v: 'ja', label: '日本語' },
];
// 字号改成滑块后不再有固定档位，这里是可拖范围
const SIZE_MIN = 20;
const SIZE_MAX = 80;
const LINES = [1, 2, 3];
const BGS = [
  { v: true, l: '毛玻璃' },
  { v: false, l: '透明' },
];
const PROVIDERS = [
  { v: 'deepseek', l: 'DeepSeek' },
  { v: 'custom', l: '自定义' },
];

let St = { expanded: false, state: 'idle', settings: {}, source: null, lastError: '' };
let menuOpen = false; // 音频来源下拉是否展开
let hovered = false;
let morphActive = false;

// ---------------------------------------------------------------- 自绘毛玻璃

let bgTimer = 0;
let bgSeq = 0;
let feedW = 468; // 基准矩形宽（= 完全展开宽度），收起时同一张图居中裁出中间一段
let feedCssW = 540; // 背景图在页面上的实际显示宽度（含左右留边）
let BLUR = 10; // 模糊半径 px，滑块可调 0–48
let TINT = 0.1; // 白色叠加比例，滑块可调 0–60%

// 毛玻璃两个旋钮：白度直接改 CSS 变量，模糊改完要重新跑一遍 canvas 模糊
function applyGlassVars(blur, tint) {
  const b = Math.max(0, Math.min(48, Math.round(Number(blur) || 0)));
  const t = Math.max(0, Math.min(1, Number(tint)));
  const t2 = Number.isFinite(t) ? t : 0.1;
  document.documentElement.style.setProperty('--tint', String(t2));
  TINT = t2;
  if (b !== BLUR) {
    BLUR = b;
    paintFrame();
  }
}

// 快照本身就是 1/4 降采样的，所以模糊放在低分辨率上做：半径按比例换算回源图尺寸，
// 视觉完全一样，但只 blur 1/16 的像素 —— 直接对 540×576 用 CSS blur(10px)
// 首次光栅化要 ~130ms，这里不到 1ms。
const bgsrc = new Image(); // 只负责解码，不上屏
bgsrc.addEventListener('load', paintFrame);

function paintFrame() {
  const c = $('#bgl');
  if (!bgsrc.naturalWidth) return;
  if (c.width !== bgsrc.naturalWidth || c.height !== bgsrc.naturalHeight) {
    c.width = bgsrc.naturalWidth;
    c.height = bgsrc.naturalHeight;
  }
  const g = c.getContext('2d');
  const k = feedCssW > 0 ? bgsrc.naturalWidth / feedCssW : 0.25;
  g.filter = `blur(${(BLUR * k).toFixed(2)}px) saturate(1.08)`;
  g.drawImage(bgsrc, 0, 0);
}

function loadFrame() {
  bgsrc.src = 'bgframe://f/' + bgSeq++;
}

function startBgFrames() {
  if (bgTimer) return;
  loadFrame();
  bgTimer = setInterval(loadFrame, 95);
}

function stopBgFrames() {
  if (!bgTimer) return;
  clearInterval(bgTimer);
  bgTimer = 0;
}

// 窗口左右是对称展开的，所以背景图只需要横向跟着挪一半的差值。
// w 必须传「本帧请求的宽度」而不是 window.innerWidth —— 后者要等主进程 setBounds
// 生效才更新，差一帧就是几十像素的错位（看起来像背景先偏出去再弹回来）。
function syncBx(w) {
  const W = w == null ? window.innerWidth : w;
  const bx = -Math.round((feedW - W) / 2);
  document.documentElement.style.setProperty('--bx', bx + 'px');
}

// 动画开始前保证手里已经有一张糊图，否则第一帧是透明的（就是“先透明再突变”的来源）
function ensureFrame() {
  if (bgsrc.complete && bgsrc.naturalWidth) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      bgsrc.removeEventListener('load', done);
      bgsrc.removeEventListener('error', done);
      resolve();
    };
    bgsrc.addEventListener('load', done);
    bgsrc.addEventListener('error', done);
    loadFrame();
    setTimeout(done, 120);
  });
}

function setGlass(on) {
  document.body.classList.toggle('glass-on', !!on);
  if (on) startBgFrames();
  else stopBgFrames();
}

window.addEventListener('resize', syncBx);

// ---------------------------------------------------------------- 形变动画
// 由渲染层 rAF 驱动，每帧把目标尺寸发给主进程 —— Windows 的 setTimeout 精度只有
// ~15.6ms，靠主进程定时器只能跑到 35fps，rAF 才能真 60fps。
// 同时把进度写进 --me，箭头/内容的淡入淡出和尺寸严格同步。

function tween(toW, toH, dur, p0, p1) {
  return new Promise((resolve) => {
    const w0 = window.innerWidth;
    const h0 = window.innerHeight;
    const root = document.documentElement.style;
    const ts = [];
    if (w0 === toW && h0 === toH) {
      root.setProperty('--me', String(p1));
      api.morphTiming([-2, -2]);
      return resolve();
    }
    const t0 = performance.now();
    const step = (now) => {
      ts.push(Math.round(now - t0));
      // 下限必须夹到 0：rAF 的时间戳是「这一帧的开始时刻」，可能比注册时的
      // performance.now() 还早十几毫秒，不夹就会算出负进度 —— 第一帧反而比起点更窄
      // （实测收起态 212 会先跳到 150 再往回长），看起来就是横向一缩再回正。
      const t = Math.max(0, Math.min(1, (now - t0) / dur));
      const e = 1 - Math.pow(1 - t, 3); // ease-out cubic
      root.setProperty('--me', String(p0 + (p1 - p0) * e));
      const W = Math.round(w0 + (toW - w0) * e);
      const H = Math.round(h0 + (toH - h0) * e);
      api.bounds(W, H);
      syncBx(W);
      if (t < 1) requestAnimationFrame(step);
      else {
        api.morphTiming(ts);
        resolve();
      }
    };
    requestAnimationFrame(step);
  });
}

async function runMorph(m) {
  if (morphActive) return;
  morphActive = true;
  document.body.classList.add('morphing');
  // 动画期间不换帧：手里这张图已经是按展开尺寸抓的，窗口变大只是多露一点出来
  stopBgFrames();

  if (m.on) {
    document.body.classList.remove('collapsed', 'collapsing');
    document.body.classList.add('expanded');
    // 玻璃层从第一帧就在，几何也早就对了 —— 整个展开过程背景都是糊的
    document.body.classList.add('glass-on');
    await ensureFrame();
    await tween(m.w, m.h, m.dur, 0, 1);
  } else {
    closeMenu(); // 收起时把下拉收掉，否则它会一直撑着内容高度
    document.body.classList.remove('expanded');
    document.body.classList.add('collapsing');
    await tween(m.w, m.h, m.dur, 1, 0);
  }
  api.morphDone(m.on);

  if (m.on) {
    setTimeout(() => {
      document.body.classList.remove('morphing');
      startBgFrames();
      morphActive = false;
      // 展开后重量一次内容高度，让主进程校正窗口（首屏可能量早了）
      requestAnimationFrame(reportHeight);
    }, 80);
  } else {
    document.body.classList.remove('collapsing', 'morphing');
    document.body.classList.add('collapsed');
    morphActive = false;
    // 收起后鼠标多半还停在横条上 —— 按实际悬停状态决定要不要留着玻璃
    setGlass(hovered);
  }
}

// ---------------------------------------------------------------- 控件构建

function buildSeg(el, items, onPick) {
  el.innerHTML = '';
  items.forEach((it) => {
    const b = document.createElement('button');
    b.textContent = it.l;
    b.dataset.v = String(it.v);
    b.addEventListener('click', () => onPick(it.v));
    el.appendChild(b);
  });
}

function syncSeg(el, value) {
  [...el.children].forEach((b) => b.classList.toggle('on', b.dataset.v === String(value)));
}

function initControls() {
  const chipWrap = $('#langs');
  chipWrap.innerHTML = '';
  LANGS.forEach((l) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = l.label;
    b.dataset.v = l.v;
    b.addEventListener('click', () => api.setSetting({ targetLang: l.v }));
    chipWrap.appendChild(b);
  });

  // 字号滑块：拖动即改，字幕实时跟着变（40ms 防抖，避免每像素一次 IPC）
  const sizeEl = $('#sizeRange');
  sizeEl.min = SIZE_MIN;
  sizeEl.max = SIZE_MAX;
  let sizeTimer = 0;
  const pushSize = () => {
    const v = Math.max(SIZE_MIN, Math.min(SIZE_MAX, Math.round(Number(sizeEl.value))));
    $('#sizeVal').textContent = v;
    api.setSetting({ fontSize: v });
  };
  sizeEl.addEventListener('input', () => {
    $('#sizeVal').textContent = sizeEl.value;
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(pushSize, 40);
  });
  sizeEl.addEventListener('change', () => {
    clearTimeout(sizeTimer);
    pushSize();
  });

  buildSeg($('#linesSeg'), LINES.map((n) => ({ v: n, l: String(n) })), (v) =>
    api.setSetting({ maxLines: v })
  );
  buildSeg($('#bgSeg'), BGS, (v) => api.setSetting({ glassBackground: v }));

  // 面板模糊 / 白度：拖动即时生效，停手再落盘（40ms 防抖，避免每像素一次 IPC）
  const blurEl = $('#blurRange');
  const tintEl = $('#tintRange');
  let gTimer = 0;
  const glassLabel = () => {
    $('#blurVal').textContent = Math.round(Number(blurEl.value));
    $('#tintVal').textContent = Math.round(Number(tintEl.value));
  };
  const glassLive = () => applyGlassVars(Number(blurEl.value), Number(tintEl.value) / 100);
  const glassPush = () =>
    api.setSetting({
      glassBlur: Math.round(Number(blurEl.value)),
      glassTint: Number(tintEl.value) / 100,
    });
  [blurEl, tintEl].forEach((el) => {
    el.addEventListener('input', () => {
      glassLabel();
      glassLive();
      clearTimeout(gTimer);
      gTimer = setTimeout(glassPush, 60);
    });
    el.addEventListener('change', () => {
      clearTimeout(gTimer);
      glassPush();
    });
  });
  buildSeg($('#providerSeg'), PROVIDERS, (v) => api.setSetting({ provider: v }));

  $('#swThrough').addEventListener('click', () => {
    api.setSetting({ clickThrough: !St.settings.clickThrough });
  });

  $('#swMusic').addEventListener('click', () => {
    api.setSetting({ musicMode: !St.settings.musicMode });
  });

  $('#saveKey').addEventListener('click', async () => {
    const field = St.settings.provider === 'custom' ? 'customKey' : 'deepseekKey';
    const val = $('#keyInput').value.trim();
    if (!val) return;
    await api.setSecret(field, val);
    $('#keyInput').value = '';
    // 原本这里用「测试翻译」那行显示保存结果，那行删掉了，改成按钮自己闪一下
    const b = $('#saveKey');
    b.textContent = '已保存';
    setTimeout(() => {
      b.textContent = '保存';
    }, 1200);
  });

  $('#baseUrl').addEventListener('change', (e) => api.setSetting({ customBaseUrl: e.target.value.trim() }));
  $('#modelName').addEventListener('change', (e) => api.setSetting({ customModel: e.target.value.trim() }));

  // 主按钮：识别中变成「识别中」且不可点，停止只能走右边的方形键
  $('#mainBtn').addEventListener('click', async () => {
    if (St.state === 'listening' || St.state === 'starting') return;
    await api.start();
  });

  // 方形停止键：只在识别中可用，功能与主按钮的运行态一致
  $('#stopBtn').addEventListener('click', async () => {
    if (St.state !== 'listening' && St.state !== 'starting') return;
    await api.stop();
  });

  $('#srcCard').addEventListener('click', toggleMenu);
  $('#srcCard').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleMenu();
    }
  });
  // 点面板别处就把下拉收起来
  document.addEventListener('click', (e) => {
    if (!menuOpen) return;
    if (e.target.closest('#srcCard') || e.target.closest('#srcMenu')) return;
    closeMenu();
  });

  $('#downloadBtn').addEventListener('click', async () => {
    $('#downloadBtn').disabled = true;
    $('#bannerText').textContent = '正在下载…';
    const r = await api.downloadModels();
    $('#downloadBtn').disabled = false;
    if (r.ready) {
      $('#banner').hidden = true;
    } else {
      $('#bannerText').textContent = '下载未完成，请重试';
    }
  });

  // 收起态交互：玻璃完全由主进程的「边缘触发」决定（见 preload 的 onHoverState）。
  // 这里千万不要再监听 mouseenter —— setIgnoreMouseEvents(true, {forward:true}) 之后
  // 渲染层照样收得到 mousemove，一挂 mouseenter 就等于绕过了贴顶判定，
  // 鼠标随便进到横条里都会把玻璃点亮。
  $('#bar').addEventListener('click', () => api.expand(true));
  $('#collapse').addEventListener('click', () => api.expand(false));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (menuOpen) closeMenu();
      else api.expand(false);
    }
  });
}

function flash(el, text, cls) {
  el.className = 'testout ' + (cls || '');
  el.textContent = text;
  setTimeout(() => {
    if (el.textContent === text) {
      el.textContent = '';
      el.className = 'testout';
    }
  }, 2200);
}

function reportHeight() {
  const header = document.querySelector('header');
  const body = document.querySelector('.body');
  const footer = document.querySelector('footer');
  if (!header || !body || !footer) return;
  const h = header.offsetHeight + body.scrollHeight + footer.offsetHeight;
  if (h > 0) api.panelHeight(h);
}

// ---------------------------------------------------------------- 状态同步

function applyState(s) {
  St = s;
  const se = s.settings || {};

  // 头部状态
  const dot = $('#dot');
  const hs = $('#hstat');
  dot.className = 'dot';
  hs.className = 'hstat';
  if (s.state === 'listening') {
    dot.classList.add('live');
    hs.textContent = '正在识别';
  } else if (s.state === 'starting') {
    hs.textContent = '启动中…';
  } else if (s.state === 'error') {
    dot.classList.add('err');
    hs.textContent = s.lastError || '出错了';
    hs.classList.add('err');
  } else {
    hs.textContent = '未开始';
  }
  // 状态栏只有一行，长报错会被省略号吃掉 —— 悬停能看全
  hs.title = hs.textContent;

  // 主按钮
  const btn = $('#mainBtn');
  const running = s.state === 'listening' || s.state === 'starting';
  btn.textContent = running ? '识别中' : '开始识别';
  btn.disabled = running; // 识别期间不可点，停止只走方形键
  btn.classList.toggle('stop', running);
  // 方形停止键只在识别中可用
  $('#stopBtn').disabled = !running;

  // 来源：没选过（或选了「自动选择」）时显示自动。
  // 副标题那行说明文字已经删掉了（按需求），自动选择时把当前实际抓的窗口并进标题，
  // 否则用户看不出到底抓的是谁。
  const src = s.source;
  const auto = !src || !src.pid || !!src.auto;
  if (auto) {
    const who = src && (src.title || src.exe);
    $('#srcTitle').textContent = who ? '自动选择 · ' + who : '自动选择';
  } else {
    $('#srcTitle').textContent = src.title || src.exe || '未知窗口';
  }
  setSrcIcon(src && src.path ? src.path : '');

  // 语言
  [...$('#langs').children].forEach((b) => b.classList.toggle('on', b.dataset.v === se.targetLang));

  syncSeg($('#linesSeg'), se.maxLines);
  syncSeg($('#bgSeg'), se.glassBackground);
  syncSeg($('#providerSeg'), se.provider);

  // 字号：正在拖动的时候不要被状态回写打断
  if (document.activeElement !== $('#sizeRange')) {
    const fs = Math.max(SIZE_MIN, Math.min(SIZE_MAX, Math.round(se.fontSize || 34)));
    $('#sizeRange').value = fs;
    $('#sizeVal').textContent = fs;
  }

  $('#swThrough').classList.toggle('on', !!se.clickThrough);
  $('#swMusic').classList.toggle('on', !!se.musicMode);

  // 毛玻璃两个参数：正在拖的时候别被状态回写打断
  const gb = Math.max(0, Math.min(48, Math.round(se.glassBlur == null ? 10 : se.glassBlur)));
  const gt = Math.max(0, Math.min(60, Math.round((se.glassTint == null ? 0.1 : se.glassTint) * 100)));
  if (document.activeElement !== $('#blurRange')) $('#blurRange').value = gb;
  if (document.activeElement !== $('#tintRange')) $('#tintRange').value = gt;
  $('#blurVal').textContent = gb;
  $('#tintVal').textContent = gt;
  applyGlassVars(gb, gt / 100);

  requestAnimationFrame(reportHeight);

  // key 输入区
  const isCustom = se.provider === 'custom';
  $('#customExtra').hidden = !isCustom;
  if (isCustom) {
    if (document.activeElement !== $('#baseUrl')) $('#baseUrl').value = se.customBaseUrl || '';
    if (document.activeElement !== $('#modelName')) $('#modelName').value = se.customModel || '';
    $('#keyInput').placeholder = se.customKeyMask ? '已保存 ' + se.customKeyMask : 'API Key';
  } else {
    $('#keyInput').placeholder = se.deepseekKeyMask ? '已保存 ' + se.deepseekKeyMask : 'API Key（sk-…）';
  }

  // 展开/收起由 ui:morph 那边统一接管（要走形变动画），这里只在
  // “状态说已展开、界面还不知道”时补一刀（渲染层就绪前就被要求展开的兜底）
  if (s.expanded && !document.body.classList.contains('expanded') && !morphActive) {
    document.body.classList.remove('collapsed');
    document.body.classList.add('expanded', 'glass-on');
    document.documentElement.style.setProperty('--me', '1');
  }
  if (s.expanded && document.body.classList.contains('expanded')) {
    requestAnimationFrame(reportHeight);
  }
}

async function refreshStatus() {
  const s = await api.hello();
  applyState(s);
  if (s.models && !s.models.ready) {
    $('#banner').hidden = false;
    $('#bannerText').textContent = '缺少识别模型（约 240MB），需要下载一次';
  } else {
    $('#banner').hidden = true;
  }
}

// ---------------------------------------------------------------- 音频来源下拉

const CHECK_SVG =
  '<svg class="mcheck" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">' +
  '<path d="M3.5 8.6 L6.6 11.6 L12.4 4.6" fill="none" stroke="currentColor" stroke-width="1.9" ' +
  'stroke-linecap="round" stroke-linejoin="round"/></svg>';

const iconMap = new Map();
let iconPath = '';

function setSrcIcon(p) {
  const img = $('#srcIcon');
  if (!p) {
    iconPath = '';
    img.hidden = true;
    return;
  }
  iconPath = p;
  if (iconMap.has(p)) {
    const u = iconMap.get(p);
    img.hidden = !u;
    if (u) img.src = u;
    return;
  }
  api.windowIcon(p).then((u) => {
    iconMap.set(p, u);
    if (iconPath !== p) return; // 期间又换了程序，丢掉这次结果
    img.hidden = !u;
    if (u) img.src = u;
  });
}

async function openMenu() {
  menuOpen = true;
  $('#srcCard').classList.add('open');
  $('#srcMenu').hidden = false;
  $('#srcList').innerHTML = '<div class="mempty">正在读取窗口列表…</div>';
  requestAnimationFrame(reportHeight);

  let list = [];
  try {
    list = await api.listWindows();
  } catch (e) {
    list = [];
  }
  if (!menuOpen) return;
  renderMenu(list);
  requestAnimationFrame(reportHeight);
}

function closeMenu() {
  if (!menuOpen) return;
  menuOpen = false;
  $('#srcCard').classList.remove('open');
  $('#srcMenu').hidden = true;
  requestAnimationFrame(reportHeight);
}

function toggleMenu() {
  if (menuOpen) closeMenu();
  else openMenu();
}

function renderMenu(list) {
  const wrap = $('#srcList');
  wrap.innerHTML = '';
  const cur = St.source;
  const autoOn = !cur || !cur.pid || !!cur.auto;

  // 第一项永远是「自动选择」
  const a = document.createElement('div');
  a.className = 'mrow' + (autoOn ? ' cur' : '');
  a.innerHTML = '<div class="mtxt"><div class="mtitle">自动选择</div></div>';
  if (autoOn) a.insertAdjacentHTML('beforeend', CHECK_SVG);
  a.addEventListener('click', () => pickSource(null));
  wrap.appendChild(a);
  wrap.insertAdjacentHTML('beforeend', '<div class="msep"></div>');

  if (!list.length) {
    wrap.insertAdjacentHTML('beforeend', '<div class="mempty">没有找到可捕获的窗口</div>');
    return;
  }

  list.forEach((w) => {
    const on = !autoOn && cur.hwnd === w.hwnd;
    const row = document.createElement('div');
    row.className = 'mrow' + (on ? ' cur' : '');

    const txt = document.createElement('div');
    txt.className = 'mtxt';
    const t = document.createElement('div');
    t.className = 'mtitle';
    t.textContent = w.title || '(无标题)';
    const sub = document.createElement('div');
    sub.className = 'msub';
    sub.textContent = w.exe || '';
    txt.appendChild(t);
    txt.appendChild(sub);
    row.appendChild(txt);

    if (w.minimized) {
      const tag = document.createElement('span');
      tag.className = 'mtag';
      tag.textContent = '已最小化';
      row.appendChild(tag);
    }
    if (on) row.insertAdjacentHTML('beforeend', CHECK_SVG);

    row.addEventListener('click', () => pickSource(w));
    wrap.appendChild(row);
  });
}

async function pickSource(w) {
  closeMenu();
  await api.setSource(w); // w 为 null 就是切回自动选择，界面靠 ui:state 回写
}

// ---------------------------------------------------------------- 启动

initControls();
refreshStatus();

api.onState((s) => {
  applyState(s);
  if (s.models && !s.models.ready) {
    $('#banner').hidden = false;
  }
});
// 展开时不要去预取窗口列表：desktopCapturer 枚举全部窗口的缩略图会把主进程堵住，
// 动画帧全排在后面（实测展开首帧迟 200ms）。列表改成打开选择器时才取。
api.onMorph((m) => {
  runMorph(m);
});
api.onBgPad((p) => {
  const s = document.documentElement.style;
  s.setProperty('--pad-l', p.l + 'px');
  s.setProperty('--pad-t', p.t + 'px');
  s.setProperty('--pad-r', p.r + 'px');
  s.setProperty('--pad-b', p.b + 'px');
  // 快照的像素尺寸 = 基准矩形 + 四向留边；窗口变小时靠裁，不再拉伸
  feedW = p.w;
  feedCssW = p.w + p.l + p.r;
  s.setProperty('--feed-w', feedCssW + 'px');
  s.setProperty('--feed-h', p.h + p.t + p.b + 'px');
  syncBx();
});
api.onExpanded(() => {
  /* 展开状态由 ui:morph 驱动，这里不再做额外预取 */
});
// 主进程判定「鼠标贴到屏幕最上边」之后通知过来：收起态靠它开关悬停毛玻璃
api.onHoverState((v) => {
  hovered = !!v;
  if (morphActive) return;
  if (document.body.classList.contains('expanded')) return;
  setGlass(hovered);
});
api.onDownload((p) => {
  if (p.phase === 'progress' && p.total) {
    const pct = Math.round((p.got / p.total) * 100);
    $('#bannerText').textContent = `下载${p.label} ${pct}%`;
  } else if (p.phase === 'start') {
    $('#bannerText').textContent = `开始下载${p.label}…`;
  }
});

// 监听都挂好了，告诉主进程可以发动画指令了
syncBx();
api.ready();
