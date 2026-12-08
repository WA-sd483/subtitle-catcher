// 字幕页的预加载：只收字幕相关的消息。
// LIMITS 与面板页同源（electron/constants.js），毛玻璃的两个上限两边必须一致。
const { contextBridge, ipcRenderer } = require('electron');
const C = require('./constants');

contextBridge.exposeInMainWorld('LIMITS', {
  blurMax: C.GLASS.BLUR_MAX,
  tintMax: C.GLASS.TINT_MAX,
});

contextBridge.exposeInMainWorld('sub', {
  resize: (w, h) => ipcRenderer.send('sub:resize', { w, h }),
  onText: (cb) => ipcRenderer.on('sub:text', (_e, d) => cb(d)),
  onStyle: (cb) => ipcRenderer.on('sub:style', (_e, d) => cb(d)),
  onClear: (cb) => ipcRenderer.on('sub:clear', () => cb()),
  // 自绘玻璃：开关、抓屏外扩量（模糊/白度跟面板滑块同一组值，走 onStyle）
  onGlass: (cb) => ipcRenderer.on('sub:glass', (_e, v) => cb(v)),
  onBgPad: (cb) => ipcRenderer.on('sub:bgpad', (_e, d) => cb(d)),
});
