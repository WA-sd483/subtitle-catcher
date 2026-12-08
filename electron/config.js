// 配置持久化：userData/config.json，API Key 用 safeStorage 加密
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const C = require('./constants');

const SECRET_FIELDS = ['deepseekKey', 'customKey'];

const DEFAULTS = {
  // 字幕
  targetLang: 'zh-Hans',
  fontSize: C.FONT.SIZE_DEFAULT,
  maxLines: 2,
  glassBackground: true,
  clickThrough: true,
  subtitleOffsetY: C.SUBTITLE.DEFAULT_OFFSET_Y, // 距离屏幕底部的像素

  // 识别
  musicMode: false, // 唱歌/连续无停顿：切句更碎（见 asr-worker 的 VAD_MUSIC）

  // 翻译
  provider: 'deepseek', // deepseek | custom
  deepseekKey: '',
  deepseekModel: 'deepseek-chat',
  customBaseUrl: '',
  customKey: '',
  customModel: '',

  // 音频源
  source: null, // {pid, hwnd, title, exe}
  autoStart: false,

  // 面板毛玻璃（自绘：截屏回填 + canvas 高斯模糊）
  glassBlur: C.GLASS.BLUR_DEFAULT, // 模糊半径 px
  glassTint: C.GLASS.TINT_DEFAULT, // 白色叠加比例 0~1
};

let cache = null;
let filePath = null;

function load() {
  if (cache) return cache;
  filePath = path.join(app.getPath('userData'), 'config.json');
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    raw = {};
  }
  cache = Object.assign({}, DEFAULTS, raw);
  for (const f of SECRET_FIELDS) {
    if (typeof cache[f] === 'string' && cache[f].startsWith('enc:')) {
      try {
        cache[f] = safeStorage.decryptString(Buffer.from(cache[f].slice(4), 'base64'));
      } catch (e) {
        cache[f] = '';
      }
    }
  }
  return cache;
}

function save() {
  if (!cache || !filePath) return;
  const out = Object.assign({}, cache);
  for (const f of SECRET_FIELDS) {
    if (out[f] && safeStorage.isEncryptionAvailable()) {
      try {
        out[f] = 'enc:' + safeStorage.encryptString(out[f]).toString('base64');
      } catch (e) {
        /* 退化为明文 */
      }
    }
  }
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(out, null, 2), 'utf8');
  } catch (e) {
    console.error('保存配置失败', e);
  }
}

function get(key) {
  const c = load();
  return key ? c[key] : Object.assign({}, c);
}

function set(patch) {
  const c = load();
  Object.assign(c, patch);
  save();
  return Object.assign({}, c);
}

function publicView() {
  // 给渲染层的视图：key 不出本进程，只给掩码
  const c = load();
  const mask = (v) => (v ? v.slice(0, 5) + '*****' + v.slice(-4) : '');
  return {
    targetLang: c.targetLang,
    fontSize: c.fontSize,
    maxLines: c.maxLines,
    glassBackground: c.glassBackground,
    clickThrough: c.clickThrough,
    subtitleOffsetY: c.subtitleOffsetY,
    musicMode: !!c.musicMode,
    glassBlur: c.glassBlur,
    glassTint: c.glassTint,
    provider: c.provider,
    deepseekModel: c.deepseekModel,
    customBaseUrl: c.customBaseUrl,
    customModel: c.customModel,
    source: c.source,
    deepseekKeyMask: mask(c.deepseekKey),
    customKeyMask: mask(c.customKey),
    hasDeepseekKey: !!c.deepseekKey,
    hasCustomKey: !!c.customKey,
  };
}

module.exports = { get, set, publicView, DEFAULTS };
