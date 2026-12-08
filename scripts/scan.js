// 沿某一列/行扫描颜色变化，用来精确找窗口边界：electron scan.js in.png x 660 760 或 y 690 700 770
const { app, nativeImage } = require('electron');

const a = process.argv.slice(-4);
const inPath = process.argv.find((x) => /\.png$/i.test(x));
const axis = a[0];
const from = Number(a[1]);
const to = Number(a[2]);
const fixed = Number(a[3]);

app.whenReady().then(() => {
  const img = nativeImage.createFromPath(inPath);
  const size = img.getSize();
  const bmp = img.toBitmap();
  const px = (x, y) => {
    const i = (y * size.width + x) * 4;
    return [bmp[i + 2], bmp[i + 1], bmp[i]];
  };
  const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
  let prev = null;
  for (let v = from; v <= to; v++) {
    const [x, y] = axis === 'x' ? [fixed, v] : [v, fixed];
    const c = px(x, y);
    const d = prev ? Math.abs(c[0] - prev[0]) + Math.abs(c[1] - prev[1]) + Math.abs(c[2] - prev[2]) : 999;
    if (d > 12) console.log(`${axis === 'x' ? 'y' : 'x'}=${v}  ${hex(c)}  (Δ${d})`);
    prev = c;
  }
  app.exit(0);
});
