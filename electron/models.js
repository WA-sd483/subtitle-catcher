// 模型文件的定位 / 校验 / 首次下载
const path = require('path');
const fs = require('fs');
const https = require('https');
const { app } = require('electron');

const FILES = {
  sensevoice: [
    { name: 'model.int8.onnx', min: 100 * 1024 * 1024 },
    { name: 'tokens.txt', min: 1000 },
  ],
  vad: [{ name: 'silero_vad.onnx', min: 100 * 1024 }],
};

const MIRRORS = [
  'https://hf-mirror.com/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main',
  'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main',
];

function rootDir() {
  const candidates = [
    path.join(app.getAppPath(), 'models'),
    path.join(process.resourcesPath || '', 'models'),
    path.join(app.getPath('userData'), 'models'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(path.join(c, 'sensevoice'))) return c;
  }
  return candidates[0];
}

const modelDir = (sub) => path.join(rootDir(), sub);
const vadPath = () => path.join(rootDir(), 'silero_vad.onnx');

function status() {
  const check = (file, min) => {
    try {
      return fs.statSync(file).size >= min;
    } catch (e) {
      return false;
    }
  };
  const sv = FILES.sensevoice.every((f) => check(path.join(rootDir(), 'sensevoice', f.name), f.min));
  const vad = check(vadPath(), FILES.vad[0].min);
  return { ready: sv && vad, sensevoice: sv, vad };
}

function ensureReady() {
  const s = status();
  if (s.ready) return { ok: true };
  const missing = [];
  if (!s.sensevoice) missing.push('SenseVoice 模型');
  if (!s.vad) missing.push('VAD 模型');
  return { ok: false, message: '缺少' + missing.join('、') + '，请在面板里点「下载模型」' };
}

function fetchTo(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 20000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return fetchTo(res.headers.location, dest, onProgress).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      const total = Number(res.headers['content-length'] || 0);
      let got = 0;
      const tmp = dest + '.part';
      const ws = fs.createWriteStream(tmp);
      res.on('data', (c) => {
        got += c.length;
        if (onProgress) onProgress({ got, total });
      });
      res.pipe(ws);
      ws.on('finish', () => {
        ws.close(() => {
          try {
            fs.renameSync(tmp, dest);
            resolve();
          } catch (e) {
            reject(e);
          }
        });
      });
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('下载超时')));
  });
}

async function downloadFile(relPath, onProgress) {
  const dest = path.join(rootDir(), relPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let lastErr = null;
  for (const base of MIRRORS) {
    try {
      await fetchTo(base + '/' + relPath.split(path.sep).join('/'), dest, onProgress);
      return;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('下载失败');
}

async function download(onProgress) {
  const tasks = [
    { rel: path.join('sensevoice', 'model.int8.onnx'), label: '语音模型' },
    { rel: path.join('sensevoice', 'tokens.txt'), label: '词表' },
    { rel: 'silero_vad.onnx', label: 'VAD 模型' },
  ];
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const dest = path.join(rootDir(), t.rel);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) {
      if (onProgress) onProgress({ phase: 'skip', label: t.label, index: i, count: tasks.length });
      continue;
    }
    if (onProgress) onProgress({ phase: 'start', label: t.label, index: i, count: tasks.length });
    await downloadFile(t.rel, (p) => {
      if (onProgress) onProgress({ phase: 'progress', label: t.label, index: i, count: tasks.length, ...p });
    });
  }
  return status();
}

module.exports = { rootDir, modelDir, vadPath, status, ensureReady, download };
