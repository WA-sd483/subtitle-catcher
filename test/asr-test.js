// 拿之前抓到的真实语音（capture.raw）直接跑 VAD + SenseVoice，验证识别链路
const fs = require('fs');
const path = require('path');
const sherpa = require('sherpa-onnx-node');

const root = path.resolve(__dirname, '..');
const rawPath = path.join(root, 'test', 'capture.raw');

const rec = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    senseVoice: {
      model: path.join(root, 'models', 'sensevoice', 'model.int8.onnx'),
      language: 'auto',
      useInverseTextNormalization: 1,
    },
    tokens: path.join(root, 'models', 'sensevoice', 'tokens.txt'),
    numThreads: 2,
    provider: 'cpu',
    debug: 0,
  },
});

const vad = new sherpa.Vad(
  {
    sileroVad: {
      model: path.join(root, 'models', 'silero_vad.onnx'),
      threshold: 0.45,
      minSilenceDuration: 0.32,
      minSpeechDuration: 0.25,
      windowSize: 512,
      maxSpeechDuration: 9,
    },
    sampleRate: 16000,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
  },
  30
);

const buf = fs.readFileSync(rawPath);
const n = Math.floor(buf.length / 2);
const f32 = new Float32Array(n);
for (let i = 0; i < n; i++) f32[i] = buf.readInt16LE(i * 2) / 32768;

const t0 = Date.now();
for (let off = 0; off + 512 <= n; off += 512) {
  vad.acceptWaveform(f32.subarray(off, off + 512));
}
vad.flush();

const segs = [];
while (!vad.isEmpty()) {
  segs.push(vad.front());
  vad.pop();
}

console.log('音频时长:', (n / 16000).toFixed(2), 's | VAD 段数:', segs.length);

let totalDecode = 0;
segs.forEach((seg, i) => {
  const d0 = Date.now();
  const stream = rec.createStream();
  stream.acceptWaveform({ sampleRate: 16000, samples: seg.samples });
  rec.decode(stream);
  const r = rec.getResult(stream);
  const ms = Date.now() - d0;
  totalDecode += ms;
  console.log(
    `[${i}] ${(seg.samples.length / 16000).toFixed(2)}s  lang=${r.lang}  解码 ${ms}ms\n    "${r.text}"`
  );
});

console.log('总耗时:', Date.now() - t0, 'ms | 纯解码:', totalDecode, 'ms');
