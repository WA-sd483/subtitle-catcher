// 检查本机 Electron 的 Chromium 是否支持 corner-shape（连续曲率圆角）
const { app } = require('electron');
app.whenReady().then(() => {
  const out = {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  };
  const w = new (require('electron').BrowserWindow)({ show: false });
  w.loadURL('data:text/html,<body></body>');
  w.webContents.once('did-finish-load', async () => {
    const r = await w.webContents.executeJavaScript(`(() => ({
      squircle: CSS.supports('corner-shape', 'squircle'),
      superellipse: CSS.supports('corner-shape', 'superellipse(3)'),
      anyCornerShape: CSS.supports('corner-shape', 'bevel'),
    }))()`);
    console.log(JSON.stringify({ ...out, ...r }, null, 2));
    app.exit(0);
  });
});
