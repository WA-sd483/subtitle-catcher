// 只负责铺一张全屏彩色背景，用来检验面板的毛玻璃观感
// 用法：electron.exe scripts/backdrop-window.js [秒数]
const { app, BrowserWindow, screen } = require('electron');
const path = require('path');

const secs = Number(process.argv[process.argv.length - 1]) || 40;

app.whenReady().then(() => {
  const d = screen.getPrimaryDisplay();
  const w = new BrowserWindow({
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
  w.loadFile(path.join(__dirname, 'backdrop.html'));
  w.once('ready-to-show', () => w.showInactive());
  setTimeout(() => app.exit(0), secs * 1000);
});
