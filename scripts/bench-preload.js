// 基准测试专用桩：让真实的 renderer/panel 页面能在没有主进程的情况下跑起来，
// 这样才能量到「真面板内容重排」的开销，而不是一个空壳页面。
const { contextBridge, ipcRenderer } = require('electron');

const noop = async () => ({ ok: true });
const state = {
  state: 'idle',
  settings: {
    fontSize: 34,
    maxLines: 2,
    bg: true,
    clickThrough: true,
    target: 'zh-Hans',
    provider: 'deepseek',
    customBase: '',
    customModel: '',
  },
  source: null,
  lastError: '',
};

contextBridge.exposeInMainWorld('api', {
  hello: async () => ({ ...state, hasDeepseekKey: false, deepseekKeyMask: '', modelsReady: true, version: 'bench' }),
  expand: () => {},
  panelHeight: (h) => ipcRenderer.send('bench:panel-height', h),
  hover: () => {},
  listWindows: async () => [],
  pickTop: async () => null,
  setSource: noop,
  setSetting: async (patch) => Object.assign(state.settings, patch),
  setSecret: noop,
  start: noop,
  stop: noop,
  testTranslate: async () => ({ ok: true, text: '' }),
  downloadModels: noop,
  quit: () => {},
  clearSubtitle: () => {},
  benchBounds: (w, h) => ipcRenderer.send('bench:bounds', w, h),
  onState: () => {},
  onExpanded: (cb) => ipcRenderer.on('bench:expanded', (_e, v) => cb(v)),
  onDownload: () => {},
});
