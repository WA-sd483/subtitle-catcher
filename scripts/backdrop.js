// 铺一块彩色“假桌面”用来验证毛玻璃：细密文字 + 彩色色块，模糊一眼就能看出来
const { app, BrowserWindow, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const htmlPath = path.join(__dirname, 'backdrop.html');
if (!fs.existsSync(htmlPath)) {
  fs.writeFileSync(
    htmlPath,
    `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;height:100%;}
      body{position:relative;overflow:hidden;font-family:Segoe UI,sans-serif;}
      .bg{position:absolute;inset:0;background:linear-gradient(90deg,#ff1f4b 0 50%,#1a5cff 50% 100%);}
      .grid{position:absolute;inset:0;display:grid;grid-template-columns:repeat(6,1fr);gap:10px;padding:14px;opacity:.95}
      .cell{border-radius:10px;padding:10px;font-size:13px;line-height:1.5;color:#fff;overflow:hidden;
        background:rgba(0,0,0,.22);}
      .big{position:absolute;left:40px;bottom:40px;font-size:74px;font-weight:800;color:#fff;letter-spacing:2px;
        text-shadow:0 3px 0 rgba(0,0,0,.25)}
      .dots{position:absolute;right:20px;top:20px;width:260px;height:260px;
        background-image:radial-gradient(#fff 2px, transparent 2px);background-size:16px 16px;opacity:.85}
    </style></head><body>
      <div class="bg"></div>
      <div class="grid">
        ${Array.from({ length: 36 })
          .map(
            (_, i) =>
              `<div class="cell">块 ${i + 1} · 细密文字用于检验模糊半径与透明度，细节越密越容易看出毛玻璃是否真的在模糊。</div>`
          )
          .join('')}
      </div>
      <div class="dots"></div>
      <div class="big">BACKDROP 1080p</div>
    </body></html>`
  );
}

app.whenReady().then(() => {
  const d = screen.getPrimaryDisplay();
  const w = new BrowserWindow({
    x: d.workArea.x,
    y: d.workArea.y,
    width: d.workArea.width,
    height: d.workArea.height,
    frame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    webPreferences: { nodeIntegration: false },
  });
  w.setAlwaysOnTop(true, 'floating');
  w.setIgnoreMouseEvents(true);
  w.loadFile(htmlPath);
});
