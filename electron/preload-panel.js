const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  hello: () => ipcRenderer.invoke('ui:hello'),
  expand: (v) => ipcRenderer.send('ui:expand', !!v),
  panelHeight: (h) => ipcRenderer.send('ui:panel-height', h),
  // 形变动画由渲染层驱动：每帧报目标尺寸，主进程照着改窗口
  bounds: (w, h) => ipcRenderer.send('ui:bounds', w, h),
  morphDone: (on) => ipcRenderer.send('ui:morph-done', !!on),
  ready: () => ipcRenderer.send('ui:ready'),
  morphTiming: (ts) => ipcRenderer.send('ui:morph-timing', ts),
  listWindows: () => ipcRenderer.invoke('ui:list-windows'),
  windowIcon: (exePath) => ipcRenderer.invoke('ui:window-icon', exePath),
  setSource: (w) => ipcRenderer.invoke('ui:set-source', w),
  setSetting: (patch) => ipcRenderer.invoke('ui:set-setting', patch),
  setSecret: (field, value) => ipcRenderer.invoke('ui:set-secret', { field, value }),
  start: () => ipcRenderer.invoke('ui:start'),
  stop: () => ipcRenderer.invoke('ui:stop'),
  testTranslate: () => ipcRenderer.invoke('ui:test-translate'),
  downloadModels: () => ipcRenderer.invoke('ui:download-models'),
  quit: () => ipcRenderer.invoke('ui:quit'),
  clearSubtitle: () => ipcRenderer.invoke('ui:hide-subtitle'),
  onState: (cb) => ipcRenderer.on('ui:state', (_e, s) => cb(s)),
  onExpanded: (cb) => ipcRenderer.on('ui:expanded', (_e, v) => cb(v)),
  onMorph: (cb) => ipcRenderer.on('ui:morph', (_e, m) => cb(m)),
  onBgPad: (cb) => ipcRenderer.on('ui:bgpad', (_e, p) => cb(p)),
  onHoverState: (cb) => ipcRenderer.on('ui:hover-state', (_e, v) => cb(v)),
  onDownload: (cb) => ipcRenderer.on('ui:download', (_e, p) => cb(p)),
});
