// 毛玻璃后端对比台：铺一张背景 → 中间放面板大小的毛玻璃 → 每种后端各截一张
// 关键：样本窗口要像真实面板一样「获得焦点」，否则亚克力会渲染成非激活的透明样子
// 用法：electron.exe scripts/glass-lab.js
const { app, BrowserWindow, desktopCapturer, screen, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const glass = require('../electron/glass');

const OUT = path.resolve(__dirname, '..', 'docs');
const W = 468;
const H = 420;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

nativeTheme.themeSource = 'light'; // 和真实面板一致

const MODES = [
  { key: '1-acrylic', label: 'Win11 系统亚克力（现在用的）', kind: 'system', material: 'acrylic' },
  { key: '2-mica', label: 'Win11 Mica（模糊壁纸）', kind: 'system', material: 'mica' },
  { key: '3-mica-alt', label: 'Win11 Mica Alt（tabbed）', kind: 'system', material: 'tabbed' },
  { key: '4-selfdraw-18', label: '自绘高斯模糊 · 半径18 · 白32%', kind: 'self', blur: 18, alpha: 0.32 },
  { key: '5-selfdraw-30', label: '自绘高斯模糊 · 半径30 · 白18%', kind: 'self', blur: 30, alpha: 0.18 },
];

let d;

async function fullShot() {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(d.size.width * d.scaleFactor),
      height: Math.round(d.size.height * d.scaleFactor),
    },
  });
  const shot = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
  return shot.thumbnail;
}

async function captureRegion(region) {
  const full = await fullShot();
  const s = d.scaleFactor;
  return full.crop({
    x: Math.round(region.x * s),
    y: Math.round(region.y * s),
    width: Math.round(region.width * s),
    height: Math.round(region.height * s),
  });
}

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  d = screen.getPrimaryDisplay();

  const back = new BrowserWindow({
    x: d.workArea.x,
    y: d.workArea.y,
    width: d.workArea.width,
    height: d.workArea.height,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    show: false,
  });
  back.loadFile(path.join(__dirname, 'backdrop.html'));
  await new Promise((r) => back.webContents.once('did-finish-load', r));
  back.showInactive();
  await sleep(700);

  const gx = Math.round(d.workArea.x + (d.workArea.width - W) / 2);
  const gy = d.workArea.y + 60;
  const region = { x: gx - 26, y: gy - 26, width: W + 52, height: H + 52 };

  // 先把「只有背景」的整屏存下来，给自绘模糊当素材
  const bgFile = path.join(app.getPath('temp'), 'glass-lab-bg.png');
  fs.writeFileSync(bgFile, (await fullShot()).toPNG());
  const bgUrl = pathToFileURL(bgFile).href;

  const win = new BrowserWindow({
    x: gx,
    y: gy,
    width: W,
    height: H,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
  });

  const load = async (query) => {
    await win.loadFile(path.join(__dirname, 'glass-sample.html'), query ? { query } : undefined);
    await new Promise((r) => setTimeout(r, 120));
  };

  await load();
  win.show();
  win.focus();
  await sleep(600);

  for (const m of MODES) {
    // 每种模式前彻底复位
    try {
      win.setBackgroundMaterial('none');
    } catch (e) {}
    glass.clearGlass(win);
    await sleep(200);

    if (m.kind === 'system') {
      await load();
      try {
        win.setBackgroundMaterial(m.material);
      } catch (e) {
        console.error(m.key, e.message);
      }
    } else {
      const q = {
        bg: bgUrl,
        ox: String(gx),
        oy: String(gy),
        sw: String(d.size.width),
        sh: String(d.size.height),
        blur: String(m.blur),
        alpha: String(m.alpha),
      };
      await load(q);
    }

    win.focus();
    await sleep(650);
    const img = await captureRegion(region);
    const out = path.join(OUT, `glass-${m.key}.png`);
    fs.writeFileSync(out, img.toPNG());
    console.log('saved', out, '|', m.label);
  }

  await sleep(150);
  app.exit(0);
});
