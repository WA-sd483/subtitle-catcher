// 读取 PNG 指定坐标的像素颜色：electron pixel.js in.png x,y x,y ...
const { app, nativeImage } = require('electron');

const args = process.argv.slice(-6);
const inPath = args.find((a) => /\.png$/i.test(a));
const points = args
  .filter((a) => /^\d+,\d+$/.test(a))
  .map((a) => a.split(',').map(Number));

app.whenReady().then(() => {
  const img = nativeImage.createFromPath(inPath);
  const size = img.getSize();
  const bmp = img.toBitmap(); // BGRA
  const out = points.map(([x, y]) => {
    const i = (y * size.width + x) * 4;
    const b = bmp[i];
    const g = bmp[i + 1];
    const r = bmp[i + 2];
    const hex = '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
    return `${x},${y} ${hex} rgb(${r},${g},${b})`;
  });
  console.log('size', size.width + 'x' + size.height);
  console.log(out.join('\n'));
  app.exit(0);
});
