// 识别管线：音频捕获 → VAD/识别进程 → 翻译 → 推给字幕窗口。
//
// 状态机：idle → starting → listening，出错 → error。
// 状态变化通过 init 注入的 onChange 通知外层（main.js 拿它刷托盘和面板状态栏），
// 本模块不直接碰任何窗口。
const path = require('path');
const { fork } = require('child_process');

const config = require('./config');
const { pickTopWindow, AudioCapture } = require('./audio');
const { translateStream, SRC_MAP } = require('./translate');
const models = require('./models');
const sub = require('./subtitle-window');
const C = require('./constants');

const capture = new AudioCapture();
let worker = null;
let workerReady = false;
let state = 'idle'; // idle | starting | listening | error
let lastError = '';
let currentSource = null;
let history = [];
let chain = Promise.resolve();
let quitting = false;

// 增量字幕：识别进程每隔 1.2 秒把「目前听到的内容」推过来。
// 先当原文显示，让「边说边出字」成立；等 VAD 切出整句再用正式结果覆盖。
let partialLastAt = 0;
let partialTranslated = '';

let onChange = () => {};

function init(opts) {
  if (opts && opts.onChange) onChange = opts.onChange;
}

function setQuitting(v) {
  quitting = !!v;
}

// ---------------------------------------------------------------- 识别进程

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
    // 必须把 worker 置空：否则下次 start() 看到 worker 非空就不会重建，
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

// ---------------------------------------------------------------- 增量字幕

function handlePartial(msg) {
  const text = (msg.text || '').trim();
  if (!text || text.length < 2) return;
  if (text === sub.currentText()) return;
  sub.show(text, { mode: 'src' });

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
          if (partial) sub.show(partial, { mode: 'dst' }); // 不定稿：保持宽度冻结
        }
      );
      if (r.ok) sub.show(r.text, { mode: 'dst' });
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
      onChange();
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
    sub.show(text, { mode: 'dst', final: true });
    remember(text, text);
    return;
  }

  // 增量字幕可能已经把这句原文顶上去了，别重复刷一次（会闪）
  if (sub.currentText() !== text) sub.show(text, { mode: 'src' });
  console.log('[sub] 原文上屏', JSON.stringify(text));

  let lastShown = '';
  const t0 = Date.now();
  const r = await translateStream(
    text,
    { sourceLang: lang, targetLang: settings.targetLang, settings, history },
    (partial) => {
      if (!partial || partial === lastShown) return;
      lastShown = partial;
      sub.show(partial, { mode: 'dst' });
    }
  );

  if (r.ok) {
    console.log('[sub] 译文', Date.now() - t0 + 'ms', JSON.stringify(r.text));
    sub.show(r.text, { mode: 'dst', final: true, force: true });
    remember(text, r.text);
    if (lastError) {
      lastError = '';
      onChange();
    }
  } else {
    lastError = r.error || '翻译失败';
    sub.show(text, { mode: 'dst', final: true, force: true }); // 翻不出来至少把内容给你看
    onChange();
  }
}

function remember(src, dst) {
  history.push({ src, dst });
  if (history.length > 6) history.shift();
}

// ---------------------------------------------------------------- 状态与启停

function setState(s) {
  if (state !== s) console.log('[state]', state, '->', s, lastError ? '(' + lastError + ')' : '');
  state = s;
  onChange();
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
    stop();
    setTimeout(() => start(), 120);
  } else {
    onChange();
  }
}

async function start() {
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
  onChange();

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
        lastError = info.reason ? '捕获中断：' + info.reason : '捕获进程已退出（' + info.code + '）';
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
  onChange();
}

function stop() {
  capture.stop();
  if (workerReady) sendToWorker({ type: 'flush' });
  // 停了就别把上一句留在屏幕上
  sub.clearNow();
  partialTranslated = '';
  partialLastAt = 0;
  setState('idle');
}

// 传 null = 切回「自动选择」：不落盘，每次开始识别时重新挑当前最上层窗口
function setSource(win) {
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
}

// 退出时把识别进程收干净
function killWorker() {
  if (!worker) return;
  try {
    worker.send({ type: 'exit' });
  } catch (e) {}
  try {
    worker.kill();
  } catch (e) {}
  worker = null;
  workerReady = false;
}

// 退出时把识别进程和音频捕获都收干净（不再发字幕，窗口马上就要销毁了）
function shutdown() {
  quitting = true;
  capture.stop();
  killWorker();
}

// 换了目标语言，前文记忆就没用了
function resetHistory() {
  history = [];
}

module.exports = {
  init,
  start,
  stop,
  restartOrPush,
  setSource,
  killWorker,
  shutdown,
  resetHistory,
  setQuitting,
  forkWorker,
  sendToWorker,
  onWorkerMessage,
  setState,
  // 状态读取（面板状态栏 / 托盘 / 自检都从这里拿）
  get state() {
    return state;
  },
  get lastError() {
    return lastError;
  },
  set lastError(v) {
    lastError = v;
  },
  get source() {
    return currentSource;
  },
  get workerReady() {
    return workerReady;
  },
  get worker() {
    return worker;
  },
  status: () => ({
    state,
    lastError,
    source: currentSource,
    workerReady,
  }),
};
