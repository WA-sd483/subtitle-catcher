const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sub', {
  resize: (w, h) => ipcRenderer.send('sub:resize', { w, h }),
  onText: (cb) => ipcRenderer.on('sub:text', (_e, d) => cb(d)),
  onStyle: (cb) => ipcRenderer.on('sub:style', (_e, d) => cb(d)),
  onClear: (cb) => ipcRenderer.on('sub:clear', () => cb()),
  // 自绘玻璃：开关、抓屏外扩量、模糊/白度（跟面板滑块同一组值）
  onGlass: (cb) => ipcRenderer.on('sub:glass', (_e, v) => cb(v)),
  onBgPad: (cb) => ipcRenderer.on('sub:bgpad', (_e, d) => cb(d)),
});
