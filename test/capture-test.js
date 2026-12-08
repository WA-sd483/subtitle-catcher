// 端到端验证：让 powershell 用 SAPI 念一段话（走默认扬声器），
// 同时用 audiocap 抓 powershell 这个进程的音频，检查是否真有波形。
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const exe = path.join(root, 'native', 'audiocap.exe');
const outFile = path.join(root, 'test', 'capture.raw');

const ttsCode = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.Rate = 0
$s.Volume = 100
$s.Speak('Hello. This is a test of process loopback audio capture. One two three four five six seven eight nine ten.')
Start-Sleep -Milliseconds 800
`;

const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ttsCode], {
  stdio: 'ignore',
  windowsHide: true,
});
console.log('powershell pid =', ps.pid);

setTimeout(() => {
  const cap = spawn(exe, ['--capture', '--pid', String(ps.pid)], { stdio: ['ignore', 'pipe', 'pipe'] });
  const ws = fs.createWriteStream(outFile);
  let bytes = 0;
  let stderr = '';
  cap.stdout.on('data', (b) => {
    bytes += b.length;
    ws.write(b);
  });
  cap.stderr.on('data', (b) => (stderr += b.toString()));

  setTimeout(() => {
    cap.kill();
    ws.end(() => {
      console.log('captured bytes =', bytes, '(16k mono s16 =>', (bytes / 32000).toFixed(2), 's)');
      console.log('helper stderr:', stderr.trim());
      analyze();
    });
  }, 5000);
}, 400);

function analyze() {
  const buf = fs.readFileSync(outFile);
  const total = Math.floor(buf.length / 2);
  const seg = 1600; // 100ms
  const rows = [];
  for (let i = 0; i < total; i += seg) {
    let peak = 0;
    let sum = 0;
    const end = Math.min(total, i + seg);
    for (let j = i; j < end; j++) {
      const v = buf.readInt16LE(j * 2);
      const a = Math.abs(v);
      if (a > peak) peak = a;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / Math.max(1, end - i));
    rows.push({ t: (i / 16000).toFixed(1), peak, rms: Math.round(rms) });
  }
  const voiced = rows.filter((r) => r.rms > 120);
  console.log('总时长(s):', (total / 16000).toFixed(2));
  console.log('有声片段数(100ms 窗, rms>120):', voiced.length);
  console.log('前 20 个窗口 rms:', rows.slice(0, 20).map((r) => r.rms).join(' '));
  console.log(voiced.length > 10 ? '结论: 捕获到真实音频 ✔' : '结论: 没抓到音频 ✘');
}
