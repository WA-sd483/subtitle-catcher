// 放大局部截图，方便看清毛玻璃细节：node -> electron crop.js in.png out.png x,y,w,h scale
const { app, nativeImage } = require('electron');
const fs = require('fs');

const [inPath, outPath, rect, scaleArg] = process.argv.slice(-4);
const [x, y, w, h] = String(rect).split(',').map(Number);
const scale = Number(scaleArg || 2);

app.whenReady().then(() => {
  const img = nativeImage.createFromPath(inPath);
  const cropped = img.crop({ x, y, width: w, height: h });
  const resized = cropped.resize({ width: Math.round(w * scale), height: Math.round(h * scale), quality: 'best' });
  fs.writeFileSync(outPath, resized.toPNG());
  console.log('saved', outPath, resized.getSize());
  app.exit(0);
});
