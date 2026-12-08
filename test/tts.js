// 起一个持续说话的 TTS 进程（走默认扬声器），打印 pid，给应用当捕获目标
const { spawn } = require('child_process');

const LINE =
  'Hello there. This is a live subtitle test. The quick brown fox jumps over the lazy dog. ' +
  'I am testing whether the subtitle appears on screen in time. ' +
  'One two three four five six seven eight nine ten.';

const code = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.Rate = 0
$s.Volume = 100
for ($i = 0; $i -lt 6; $i++) {
  $s.Speak('${LINE}')
  Start-Sleep -Milliseconds 600
}
`;

const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', code], {
  stdio: 'ignore',
  windowsHide: true,
});

console.log('TTS pid =', p.pid);
setTimeout(() => {
  try { p.kill(); } catch (e) {}
}, 60000);
