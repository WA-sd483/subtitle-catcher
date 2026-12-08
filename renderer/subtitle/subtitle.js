const box = document.getElementById('box');
const textEl = document.getElementById('text');
const cvs = document.getElementById('bgl');

let lastSize = '';
let style = { fontSize: 34, maxLines: 2, clickThrough: true };
let lastText = '';

// ---------------------------------------------------------------- 自绘玻璃
// 和面板同一套做法：抓屏（1/4 降采样）→ canvas 里按低分辨率做高斯模糊 →
// 放大贴回去，最后盖一层白色 tint。模糊半径和白度跟着面板滑块走。

let BLUR = 10; // px，面板滑块可调 0–48
let TINT = 0.1; // 白色叠加，0–1
let feedCssW = 0; // 背景图在页面上的显示宽度（窗口宽 + 左右外扩）
let padL = 0;
let padT = 0;
let glassOn = false;
let bgTimer = 0;
let bgSeq = 0;

const bgsrc = new Image(); // 只负责解码，不上屏
bgsrc.addEventListener('load', paintFrame);

function paintFrame() {
  if (!bgsrc.naturalWidth) return;
  if (cvs.width !== bgsrc.naturalWidth || cvs.height !== bgsrc.naturalHeight) {
    cvs.width = bgsrc.naturalWidth;
    cvs.height = bgsrc.naturalHeight;
  }
  const g = cvs.getContext('2d');
  // 源图已经是 1/4 降采样的，模糊半径要按比例换算回源图尺寸
  const k = feedCssW > 0 ? bgsrc.naturalWidth / feedCssW : 0.25;
  g.filter = `blur(${(BLUR * k).toFixed(2)}px) saturate(1.08)`;
  g.drawImage(bgsrc, 0, 0);
}

function loadFrame() {
  bgsrc.src = 'subbg://f/' + bgSeq++;
}

function startFrames() {
  if (bgTimer) return;
  loadFrame();
  bgTimer = setInterval(loadFrame, 150);
}

function stopFrames() {
  if (!bgTimer) return;
  clearInterval(bgTimer);
  bgTimer = 0;
}

function setGlass(on) {
  glassOn = !!on;
  document.body.classList.toggle('glass-on', glassOn);
  if (glassOn) startFrames();
  else stopFrames();
}

// 抓屏矩形跟着窗口走：窗口多宽多高、四周各外扩了多少
function onPad(d) {
  if (!d) return;
  padL = d.l || 0;
  padT = d.t || 0;
  feedCssW = d.w + padL + (d.r || 0);
  cvs.style.left = -padL + 'px';
  cvs.style.top = -padT + 'px';
  cvs.style.width = feedCssW + 'px';
  cvs.style.height = d.h + padT + (d.b || 0) + 'px';
  // 外扩量变了说明窗口几何也变了，重新算一次模糊（半径换算依赖 feedCssW）
  if (bgsrc.naturalWidth) paintFrame();
}

function applyGlassVars(blur, tint) {
  const b = Math.max(0, Math.min(48, Math.round(Number(blur) || 0)));
  const t = Number(tint);
  TINT = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0.1;
  document.documentElement.style.setProperty('--tint', String(TINT));
  if (b !== BLUR) {
    BLUR = b;
    paintFrame();
  }
}

// ---------------------------------------------------------------- 排版

function applyStyle(s) {
  if (!s) return;
  style = Object.assign({}, style, s);
  textEl.style.fontSize = style.fontSize + 'px';
  textEl.style.webkitLineClamp = String(style.maxLines);
  if (style.maxWidth) box.style.maxWidth = style.maxWidth + 'px';
  document.body.classList.toggle('interactive', !style.clickThrough);
  if ('glassBlur' in s || 'glassTint' in s) applyGlassVars(s.glassBlur, s.glassTint);
  requestAnimationFrame(() => measure());
}

// 流式译文会一直改文本，每改一次都重排会让窗口反复伸缩（看起来一直在抖）。
// 这里做节流：流式阶段最多 5 次/秒，定稿时立刻再量一次。
let measureTimer = 0;
function measureSoon(force) {
  if (force) {
    clearTimeout(measureTimer);
    measureTimer = 0;
    measure();
    return;
  }
  if (measureTimer) return;
  measureTimer = setTimeout(() => {
    measureTimer = 0;
    measure();
  }, 200);
}

function measure() {
  const r = box.getBoundingClientRect();
  const w = Math.ceil(r.width) + 2;
  const h = Math.ceil(r.height) + 2;
  const key = w + 'x' + h;
  if (key === lastSize) return;
  lastSize = key;
  window.sub.resize(w, h);
}

// 流式文本会把字幕条一直撑宽，窗口跟着 resize 看起来就是「在抖」。
// 做法：流式期间把宽度钉在「原文那句话」的宽度上，文字在框内换行，定稿时再收一次。
let frozen = false;

// w 由调用方在「换文字之前」量好传进来 —— 换完再量，量到的就是新文字（通常只有一个字），
// 宽度会被钉成几十 px，译文就在一个窄条里挤成两行。
function freezeWidth(w) {
  if (frozen) return;
  const width = Math.ceil(w || box.getBoundingClientRect().width);
  if (width < 40) return; // 还没量出来，别把宽度钉成 0
  document.documentElement.style.setProperty('--frozen-w', width + 'px');
  document.body.classList.add('frozen');
  frozen = true;
}

function unfreezeWidth() {
  if (!frozen) return;
  document.body.classList.remove('frozen');
  frozen = false;
}

// mode: 'src' 原文（识别出来先顶上，别让人干等）| 'dst' 译文
// final: 这一句是否已定稿（定稿才做一次精确重排）
// 注意：定稿那次文本常常和最后一次增量完全一样，所以「是否定稿」「模式」也要参与去重判断，
// 否则 final 会连同解冻一起被跳过，字幕条永远停在冻结状态。
let lastMode = '';
let lastFinal = false;

function show(text, opts) {
  const o = opts || {};
  const mode = o.mode || 'dst';
  const final = !!o.final;
  if (text === lastText && !o.force && mode === lastMode && final === lastFinal) return;
  lastText = text;
  lastMode = mode;
  lastFinal = final;
  // 译文流式 -> 钉宽度（用换文字之前那一版的宽度，也就是原文那句的宽度）；原文/定稿 -> 放开
  const willFreeze = mode === 'dst' && !final;
  const prevW = willFreeze && !frozen ? Math.ceil(box.getBoundingClientRect().width) : 0;
  textEl.textContent = text;
  textEl.classList.toggle('src', mode === 'src');
  if (willFreeze) freezeWidth(prevW);
  else unfreezeWidth();
  document.body.classList.add('show');
  document.body.classList.remove('idle');
  requestAnimationFrame(() => measureSoon(final));
}

function clear() {
  lastText = '';
  lastMode = '';
  lastFinal = false;
  document.body.classList.remove('show');
  document.body.classList.add('idle');
  unfreezeWidth();
  textEl.textContent = '';
  requestAnimationFrame(measure);
}

window.sub.onText((d) => {
  if (d && d.text) show(d.text, d);
});
window.sub.onStyle((s) => applyStyle(s));
window.sub.onClear(() => clear());
window.sub.onGlass((v) => setGlass(v));
window.sub.onBgPad((d) => onPad(d));

new ResizeObserver(() => measure()).observe(box);
window.addEventListener('resize', measure);
