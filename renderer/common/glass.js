// 自绘毛玻璃底图（面板与字幕条共用）
//
// 原理：原生助手按固定间隔把窗口背后那一小块屏幕抓成 BMP（已经 1/4 降采样），
// 这里把它画到 canvas 上。因为源图本来就是低分辨率，模糊直接在低分辨率上做：
// 半径按「源图像素 / CSS 像素」换算回源尺寸，视觉和全分辨率模糊一致，但只处理 1/16 的像素
// （实测对 540×576 直接 CSS blur(10px) 首次光栅化要 ~130ms，这里不到 1ms）。
//
// 两个页面的差别只有「协议名」和「刷新间隔」，其余逐行相同，所以抽到这里：
// 以前 panel.js / subtitle.js 各抄一份，改一个默认值经常忘改另一边。
//
// 用法：
//   const layer = createGlassLayer({ canvas: el, protocol: 'bgframe', interval: 95 });
//   layer.setBlurTint(10, 0.1);   // 模糊 px、白度 0~1
//   layer.setGeometry(cssWidth);  // 背景图在页面上的显示宽度（窗口宽 + 左右外扩）
//   layer.start() / layer.stop(); // 是否持续拉帧（收起态、无字幕时应当停掉）

function createGlassLayer(opts) {
  const o = opts || {};
  const canvas = o.canvas;
  const protocol = o.protocol;
  const interval = o.interval || 95;
  // 上限由 preload 从 electron/constants.js 注入（window.LIMITS），
  // 拿不到时退回 48 —— 保证单独打开页面做调试也不会算出离谱的模糊半径
  const BLUR_MAX = (window.LIMITS && window.LIMITS.blurMax) || 48;

  let blur = 10; // 模糊半径 px
  let tint = 0.1; // 白色叠加比例 0~1
  let feedCssW = 0; // 背景图在页面上的显示宽度
  let timer = 0;
  let seq = 0;

  const clamp = (v, lo, hi, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  };

  // 只负责解码，不上屏；上屏的是 canvas
  const src = new Image();
  src.addEventListener('load', paint);

  function paint() {
    if (!src.naturalWidth || !canvas) return;
    if (canvas.width !== src.naturalWidth || canvas.height !== src.naturalHeight) {
      canvas.width = src.naturalWidth;
      canvas.height = src.naturalHeight;
    }
    const g = canvas.getContext('2d');
    const k = feedCssW > 0 ? src.naturalWidth / feedCssW : 0.25;
    g.filter = `blur(${(blur * k).toFixed(2)}px) saturate(1.08)`;
    g.drawImage(src, 0, 0);
  }

  function loadFrame() {
    src.src = protocol + '://f/' + seq++;
  }

  function start() {
    if (timer) return;
    loadFrame();
    timer = setInterval(loadFrame, interval);
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = 0;
  }

  // 动画开始前保证手里已经有一张糊图，否则第一帧是透明的（就是「先透明再突变」的来源）
  function ensureFrame() {
    if (src.complete && src.naturalWidth) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        src.removeEventListener('load', done);
        src.removeEventListener('error', done);
        resolve();
      };
      src.addEventListener('load', done);
      src.addEventListener('error', done);
      loadFrame();
      setTimeout(done, 120);
    });
  }

  // 两个旋钮：白度只改 CSS 变量，模糊改完要重新跑一遍 canvas 模糊
  function setBlurTint(b, t) {
    const nextBlur = clamp(b, 0, BLUR_MAX, 0);
    tint = clamp(t, 0, 1, 0.1);
    document.documentElement.style.setProperty('--tint', String(tint));
    if (nextBlur !== blur) {
      blur = nextBlur;
      paint();
    }
  }

  // 外扩量/窗口宽度变了：模糊半径的换算依赖它，得重算一次
  function setGeometry(cssW) {
    feedCssW = cssW || 0;
    if (src.naturalWidth) paint();
  }

  return {
    start,
    stop,
    ensureFrame,
    setBlurTint,
    setGeometry,
    get blur() {
      return blur;
    },
    get tint() {
      return tint;
    },
  };
}
