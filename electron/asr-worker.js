// 独立进程里跑 VAD + SenseVoice —— 不让识别阻塞主进程（否则界面动画会卡）
// 父进程用 child_process.fork，配 ELECTRON_RUN_AS_NODE=1
const path = require('path');
const sherpa = require('sherpa-onnx-node');

const SAMPLE_RATE = 16000;
const CHUNK = 512; // silero 窗口

let vad = null;
let rec = null;
let carry = Buffer.alloc(0); // 未对齐到 CHUNK 的残余字节
let silenceTimer = null;
let ready = false;
let vadCfg = null; // 当前 VAD 参数（音乐模式和普通模式不一样）

function send(msg) {
  if (process.send) process.send(msg);
}

function stripTokens(text) {
  return String(text || '')
    .replace(/<\|[^|]*\|>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 普通模式：留一次自然停顿（0.32s）再切；连续说话没有停顿，就攒到 5 秒强切一刀。
// 以前这个上限是 9 秒 —— 播客/演讲这种不停顿的音频，一条字幕要等 9 秒才出来，
// 观感上就是「一直在延迟」。
// 音乐模式：唱歌没有停顿、气口极短，切得更碎（3.5s），让字幕跟得上节奏。
const VAD_NORMAL = {
  threshold: 0.45,
  minSilenceDuration: 0.32,
  minSpeechDuration: 0.25,
  maxSpeechDuration: 5,
};
const VAD_MUSIC = {
  threshold: 0.42,
  minSilenceDuration: 0.2,
  minSpeechDuration: 0.2,
  maxSpeechDuration: 3.5,
};

function buildVad(cfg) {
  const p = Object.assign({}, VAD_NORMAL, cfg || {});
  return new sherpa.Vad(
    {
      sileroVad: {
        model: p.model,
        threshold: p.threshold,
        minSilenceDuration: p.minSilenceDuration,
        minSpeechDuration: p.minSpeechDuration,
        windowSize: CHUNK,
        maxSpeechDuration: p.maxSpeechDuration,
      },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    },
    30
  );
}

function init(cfg) {
  const t0 = Date.now();
  rec = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model: path.join(cfg.modelDir, 'model.int8.onnx'),
        language: 'auto',
        useInverseTextNormalization: 1,
      },
      tokens: path.join(cfg.modelDir, 'tokens.txt'),
      numThreads: cfg.numThreads || 2,
      provider: 'cpu',
      debug: 0,
    },
  });
  vadCfg = Object.assign({ model: cfg.vadModel }, (cfg.music ? VAD_MUSIC : VAD_NORMAL));
  vad = buildVad(vadCfg);
  ready = true;
  send({ type: 'ready', ms: Date.now() - t0, version: sherpa.version });
}

// 音乐模式开关不需要重新加载模型，重建 VAD 就行（几十毫秒）
function rebuildVad(next) {
  const preset = next && 'music' in next ? (next.music ? VAD_MUSIC : VAD_NORMAL) : null;
  if (preset) vadCfg = Object.assign({}, vadCfg, preset);
  vad = buildVad(vadCfg);
  carry = Buffer.alloc(0);
  resetPartial();
  if (silenceTimer) {
    clearTimeout(silenceTimer);
    silenceTimer = null;
  }
}

function drain() {
  while (!vad.isEmpty()) {
    const seg = vad.front(false); // false = 复制到 JS 自己的内存，外部缓冲区会被 napi 拒绝
    vad.pop();
    if (!seg || !seg.samples || seg.samples.length < SAMPLE_RATE * 0.3) continue;
    try {
      const stream = rec.createStream();
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: seg.samples });
      rec.decode(stream);
      const r = rec.getResult(stream);
      const text = stripTokens(r.text);
      if (!text) continue;
      // SenseVoice 的 lang 形如 <|en|>，剥成 en
      const lang = String(r.lang || '').replace(/[^a-zA-Z]/g, '');
      send({
        type: 'segment',
        text,
        lang,
        emotion: r.emotion || '',
        event: r.event || '',
        dur: seg.samples.length / SAMPLE_RATE,
        decodeMs: 0,
      });
      // 正式结果出来了，临时字幕的缓冲要清掉，下一句从头累积
      resetPartial();
    } catch (e) {
      send({ type: 'error', message: '识别失败: ' + e.message });
    }
  }
}

// ---------------------------------------------------------------- 增量识别（伪流式）
// SenseVoice 是非流式模型：它必须拿到一整段音频才能解码。所以「边说边出字」只能这样做——
// 说话期间每 1.2 秒把「最近这几秒的语音」重新识别一遍，把结果当临时字幕推上去，
// 等 VAD 真正切出一整句，再用正式结果覆盖。
// 代价是同一段音频会被解码好几次（5 秒音频约 0.2 秒，占空 ~17%），换来延迟从 5 秒降到 1 秒级。
const PARTIAL_EVERY_MS = 1200;
const PARTIAL_MAX_SEC = 8;

let pBuf = Buffer.alloc(0); // 当前这句话的音频（int16）
let lastPartialAt = 0;
let lastPartialText = '';

function resetPartial() {
  pBuf = Buffer.alloc(0);
  lastPartialAt = 0;
  lastPartialText = '';
}

function decodePartial() {
  if (!rec || pBuf.length < SAMPLE_RATE * 2 * 0.4) return; // 太短，识别出来全是噪声
  const n = pBuf.length / 2;
  const f32 = new Float32Array(n);
  for (let i = 0; i < n; i++) f32[i] = pBuf.readInt16LE(i * 2) / 32768;
  const stream = rec.createStream();
  stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: f32 });
  rec.decode(stream);
  const r = rec.getResult(stream);
  const text = stripTokens(r.text);
  if (!text) return;
  // 比上一次短一大截，多半是这次窗口切在半句上 —— 丢掉，别让字幕往回缩
  if (lastPartialText && text.length < lastPartialText.length * 0.7) return;
  lastPartialText = text;
  const lang = String(r.lang || '').replace(/[^a-zA-Z]/g, '');
  send({ type: 'partial', text, lang, dur: n / SAMPLE_RATE });
}

function pushAudio(buf) {
  if (!ready) return;
  const merged = carry.length ? Buffer.concat([carry, buf]) : buf;
  const bytesPerChunk = CHUNK * 2;
  const usable = merged.length - (merged.length % bytesPerChunk);
  if (usable <= 0) {
    carry = Buffer.from(merged);
    return;
  }
  carry = Buffer.from(merged.subarray(usable));

  const pcm = merged.subarray(0, usable);
  const n = pcm.length / 2;
  const f32 = new Float32Array(n);
  for (let i = 0; i < n; i++) f32[i] = pcm.readInt16LE(i * 2) / 32768;

  for (let off = 0; off + CHUNK <= n; off += CHUNK) {
    vad.acceptWaveform(f32.subarray(off, off + CHUNK));
  }
  drain();

  // 增量识别：只在 VAD 认为「正在说话」时累积，避免把静音也拿去解码
  try {
    if (vad.isDetected()) {
      pBuf = pBuf.length ? Buffer.concat([pBuf, pcm]) : Buffer.from(pcm);
      const cap = SAMPLE_RATE * 2 * PARTIAL_MAX_SEC;
      if (pBuf.length > cap) pBuf = Buffer.from(pBuf.subarray(pBuf.length - cap));
      const now = Date.now();
      if (now - lastPartialAt >= PARTIAL_EVERY_MS) {
        lastPartialAt = now;
        decodePartial();
      }
    }
  } catch (e) {}

  // 长时间没新音频但 VAD 还认为自己处于语音中 → 强制收尾，避免字幕迟迟不出
  if (silenceTimer) clearTimeout(silenceTimer);
  silenceTimer = setTimeout(() => {
    if (!ready) return;
    try {
      if (vad.isDetected()) vad.flush();
      drain();
    } catch (e) {}
  }, 1200);
}

process.on('message', (msg) => {
  switch (msg.type) {
    case 'init':
      try {
        init(msg);
      } catch (e) {
        send({ type: 'error', message: '模型加载失败: ' + e.message });
      }
      break;
    case 'audio':
      pushAudio(Buffer.from(msg.pcm));
      break;
    case 'flush':
      try {
        if (vad) {
          vad.flush();
          drain();
        }
      } catch (e) {}
      resetPartial();
      break;
    case 'reset':
      try {
        if (vad) vad.reset();
        carry = Buffer.alloc(0);
        resetPartial();
      } catch (e) {}
      break;
    case 'vad':
      try {
        rebuildVad(msg.vad);
        send({ type: 'vad-ok', vad: vadCfg });
      } catch (e) {
        send({ type: 'error', message: '切换切句参数失败: ' + e.message });
      }
      break;
    case 'exit':
      process.exit(0);
      break;
  }
});

process.on('uncaughtException', (e) => {
  send({ type: 'error', message: '识别进程异常: ' + (e.stack || e.message) });
});
