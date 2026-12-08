// 验证 setContentProtection(WDA_EXCLUDEFROMCAPTURE) 能不能让窗口对「GDI 抓屏」隐身
// 自绘毛玻璃的前提：抓屏时必须拍到面板背后，而不是拍到面板自己
// 用法：electron.exe test/wda-test.js
const { app, BrowserWindow, screen } = require('electron');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'native', 'screengrab.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 统计纯红像素占比
function redRatio(buf) {
  const off = buf.readUInt32LE(10);
  const w = buf.readInt32LE(18);
  const h = Math.abs(buf.readInt32LE(22));
  const n = w * h;
  let red = 0;
  for (let i = 0; i < n; i++) {
    const p = off + i * 4;
    const b = buf[p];
    const g = buf[p + 1];
    const r = buf[p + 2];
    if (r > 200 && g < 80 && b < 80) red++;
  }
  return +((red / n) * 100).toFixed(1);
}

async function grab(cfg, out) {
  const p = spawn(EXE, ['--cfg', cfg, '--out', out, '--parent', String(process.pid)], {
    windowsHide: true,
    stdio: 'inherit',
  });
  await sleep(1300);
  const buf = fs.existsSync(out) ? fs.readFileSync(out) : null;
  p.kill();
  spawnSync('taskkill', ['/F', '/IM', 'screengrab.exe'], { windowsHide: true });
  await sleep(200);
  return buf;
}

app.whenReady().then(async () => {
  const d = screen.getPrimaryDisplay();
  const W = 400;
  const H = 300;
  const x = 200;
  const y = 200;

  const win = new BrowserWindow({
    x,
    y,
    width: W,
    height: H,
    frame: false,
    backgroundColor: '#ff0000',
    show: true,
  });
  await win.loadURL('data:text/html,<body style="margin:0;background:#ff0000"></body>');
  await sleep(900);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wda-'));
  const cfg = path.join(tmp, 'cfg.txt');
  const out = path.join(tmp, 'f.bmp');
  const s = d.scaleFactor;
  fs.writeFileSync(cfg, `${Math.round(x * s)} ${Math.round(y * s)} ${Math.round(W * s)} ${Math.round(H * s)} 2 10`);

  const before = await grab(cfg, out);
  console.log('未开启内容保护时，红色像素占比：', before ? redRatio(before) + '%' : '无帧');

  win.setContentProtection(true);
  await sleep(900);
  const after = await grab(cfg, out);
  console.log('开启内容保护后，红色像素占比：', after ? redRatio(after) + '%' : '无帧');

  const ok = before && after && redRatio(before) > 80 && redRatio(after) < 5;
  console.log(ok ? '\n结论：内容保护能让窗口对抓屏隐身 ✅' : '\n结论：不行，需要换方案 ❌');

  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(ok ? 0 : 1);
});
