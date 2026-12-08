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

// ---------------------------------------------------------------- 写入校验
// 界面传来的 patch 直接合并太危险：字段名写错会悄悄写进配置（下次启动带着垃圾数据），
// 数值越界（字号 5000、白度 3）会让窗口尺寸算出离谱的值。这里做白名单 + 范围钳制，
// 未知字段直接丢掉并打一行日志。

const LANGS = ['zh-Hans', 'zh-Hant', 'en', 'ja'];
const PROVIDERS = ['deepseek', 'custom'];

const num = (v, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : undefined;
};
const int = (v, lo, hi) => {
  const n = num(v, lo, hi);
  return n === undefined ? undefined : Math.round(n);
};
// 只接受真正的布尔（顺带容忍 0/1 和字符串），其他一律当无效输入丢掉
const bool = (v) => {
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1' || v === 'true') return true;
  if (v === 0 || v === '0' || v === 'false') return false;
  return undefined;
};
const str = (max) => (v) => (v == null ? '' : String(v).slice(0, max));

const FIELDS = {
  targetLang: (v) => (LANGS.includes(v) ? v : undefined),
  fontSize: (v) => int(v, C.FONT.SIZE_MIN, C.FONT.SIZE_MAX),
  maxLines: (v) => int(v, 1, 3),
  glassBackground: bool,
  clickThrough: bool,
  musicMode: bool,
  autoStart: bool,
  subtitleOffsetY: (v) => int(v, 0, 4000),
  subtitleXCenter: (v) => num(v, 0, 1),
  glassBlur: (v) => int(v, 0, C.GLASS.BLUR_MAX),
  glassTint: (v) => num(v, 0, C.GLASS.TINT_MAX),
  provider: (v) => (PROVIDERS.includes(v) ? v : undefined),
  deepseekKey: str(200),
  deepseekModel: str(120),
  customKey: str(200),
  customBaseUrl: str(400),
  customModel: str(120),
  // 音频源：null = 自动选择；否则只保留认得的字段
  source: (v) => {
    if (v == null) return null;
    if (typeof v !== 'object') return undefined;
    const pid = Number(v.pid);
    if (!Number.isFinite(pid) || pid <= 0) return undefined;
    return {
      pid,
      hwnd: Number(v.hwnd) || 0,
      title: String(v.title || '').slice(0, 200),
      exe: String(v.exe || '').slice(0, 200),
      path: String(v.path || '').slice(0, 400),
      ...(v.auto ? { auto: true } : {}),
    };
  },
};

function sanitize(patch) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  for (const k of Object.keys(patch)) {
    const f = FIELDS[k];
    if (!f) {
      console.warn('[config] 忽略未知字段:', k);
      continue;
    }
    const v = f(patch[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function set(patch) {
  const c = load();
  Object.assign(c, sanitize(patch));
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
