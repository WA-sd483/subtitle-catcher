// 用 Electron 自己的桌面捕获来截图（本机 PowerShell 的 Add-Type 被安全策略拦了）
const { app, desktopCapturer, screen } = require('electron');
const fs = require('fs');
const path = require('path');

const out = process.argv[process.argv.length - 1] || 'shot.png';
fs.mkdirSync(path.dirname(out), { recursive: true });

app.whenReady().then(async () => {
  const d = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: Math.round(d.size.width * d.scaleFactor),
      height: Math.round(d.size.height * d.scaleFactor),
    },
  });
  const shot = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
  if (!shot) {
    console.error('no screen source');
    app.exit(1);
    return;
  }
  const img = shot.thumbnail;
  fs.writeFileSync(out, img.png ? img.png : img.toPNG());
  console.log('saved', out, img.getSize());
  app.exit(0);
});
