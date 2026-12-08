// 打印显示器尺寸与缩放，用来定窗口高度上限
const { app, screen } = require('electron');
app.whenReady().then(() => {
  for (const d of screen.getAllDisplays()) {
    console.log(
      JSON.stringify({
        id: d.id,
        size: d.size,
        workArea: d.workArea,
        scaleFactor: d.scaleFactor,
        primary: d.id === screen.getPrimaryDisplay().id,
        halfHeight: Math.round(d.workArea.height / 2),
      })
    );
  }
  app.exit(0);
});
