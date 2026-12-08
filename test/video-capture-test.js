// 验证 screengrab.exe：能不能截到「浏览器解码的视频」画面
// 这是自绘毛玻璃的生死线 —— 如果 GDI 对视频返回黑板，整个方案就得退回系统亚克力
// 用法：electron.exe test/video-capture-test.js [视频路径]
const { app, BrowserWindow, screen } = require('electron');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const EXE = path.join(ROOT, 'native', 'screengrab.exe');
const video = process.argv[2] || '<视频路径>';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 读 BMP 统计亮度分布，判断是“真有画面”还是“黑板”
function bmpStats(buf) {
  if (buf.toString('ascii', 0, 2) !== 'BM') return { error: '不是 BMP' };
  const off = buf.readUInt32LE(10);
  const w = buf.readInt32LE(18);
  const h = Math.abs(buf.readInt32LE(22));
  const bpp = buf.readUInt16LE(28);
  const bytes = bpp / 8;
  const n = w * h;
  let sum = 0;
  let sum2 = 0;
  const lum = [];
  for (let i = 0; i < n; i++) {
    const p = off + i * bytes;
    const b = buf[p];
    const g = buf[p + 1];
    const r = buf[p + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    lum.push(l);
    sum += l;
    sum2 += l * l;
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
  return {
    size: `${w}x${h}`,
    bpp,
    mean: +mean.toFixed(1),
    std: +std.toFixed(1),
    max: +Math.max(...lum).toFixed(0),
    bytes: buf.length,
  };
}

app.whenReady().then(async () => {
  if (!fs.existsSync(video)) {
    console.error('找不到视频：', video);
    app.exit(1);
    return;
  }
  const d = screen.getPrimaryDisplay();
  const W = 720;
  const H = 405;
  const x = Math.round((d.size.width - W) / 2);
  const y = Math.round((d.size.height - H) / 2);

  const win = new BrowserWindow({
    x,
    y,
    width: W,
    height: H,
    frame: false,
    show: true,
    webPreferences: { autoplayPolicy: 'no-user-gesture-required', webSecurity: false },
  });
  const url = 'file:///' + video.replace(/\\/g, '/').replace(/ /g, '%20');
  await win.loadURL(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent(
        `<body style="margin:0;background:#000">
         <div style="position:absolute;inset:0;border:24px solid #ff0000;box-sizing:border-box">
           <video id="v" src="${url}" autoplay loop muted playsinline
             style="width:100%;height:100%;object-fit:cover"></video>
         </div>
         <div id="dbg" style="position:absolute;left:30px;top:30px;color:#0f0;font:16px monospace;z-index:9"></div>
         <script>
           const v = document.getElementById('v');
           setInterval(() => {
             document.getElementById('dbg').textContent =
               't=' + v.currentTime.toFixed(2) + ' rs=' + v.readyState +
               ' ' + v.videoWidth + 'x' + v.videoHeight;
           }, 200);
         </script>
         </body>`
      )
  );

  await sleep(2600);
  const dbg = await win.webContents.executeJavaScript('document.getElementById("dbg").textContent');
  console.log('视频播放状态：', dbg);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grab-'));
  const cfg = path.join(tmp, 'cfg.txt');
  const out = path.join(tmp, 'frame.bmp');

  // 物理像素坐标 = DIP × scaleFactor
  const s = d.scaleFactor;
  fs.writeFileSync(
    cfg,
    `${Math.round(x * s)} ${Math.round(y * s)} ${Math.round(W * s)} ${Math.round(H * s)} 4 12`
  );

  const proc = spawn(EXE, ['--cfg', cfg, '--out', out, '--parent', String(process.pid)], {
    windowsHide: true,
    stdio: 'inherit',
  });

  await sleep(1800);

  const crypto = require('crypto');
  const frames = [];
  const seen = [];
  for (let i = 0; i < 6; i++) {
    await sleep(200);
    if (!fs.existsSync(out)) continue;
    const buf = fs.readFileSync(out);
    const st = fs.statSync(out);
    const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 8);
    seen.push(`${st.mtimeMs.toFixed(0)} ${hash}`);
    if (frames.length < 3) frames.push(bmpStats(buf));
  }
  console.log('每 200ms 采样一次（mtime + 内容哈希），看是否在刷新：');
  for (const s of seen) console.log('  ', s);
  console.log('去重后不同帧数：', new Set(seen.map((s) => s.split(' ')[1])).size, '/', seen.length);

  proc.kill();
  spawnSync('taskkill', ['/F', '/IM', 'screengrab.exe'], { windowsHide: true });

  console.log('视频窗口区域截图统计（越像视频，std 越大；全黑则 mean≈0 std≈0）：');
  for (const f of frames) console.log(' ', JSON.stringify(f));

  // 对照组：同一区域把窗口隐藏后再截一次
  win.hide();
  await sleep(500);
  const p2 = spawn(EXE, ['--cfg', cfg, '--out', out, '--parent', String(process.pid)], {
    windowsHide: true,
    stdio: 'inherit',
  });
  await sleep(1200);
  const blank = fs.existsSync(out) ? bmpStats(fs.readFileSync(out)) : null;
  p2.kill();
  spawnSync('taskkill', ['/F', '/IM', 'screengrab.exe'], { windowsHide: true });
  console.log('隐藏视频窗口后（对照组）：', JSON.stringify(blank));

  const ok = frames.length && frames[0].mean > 3 && frames[0].std > 5;
  console.log(ok ? '\n结论：能截到视频画面 ✅' : '\n结论：可能截不到视频（黑板）❌');

  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(ok ? 0 : 1);
});
