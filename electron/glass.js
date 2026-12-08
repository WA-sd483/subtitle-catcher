// 通过常驻的 native 助手设置窗口毛玻璃与 DWM 圆角（不再每次开会话都起一个进程）
const { spawn } = require('child_process');
const { helperPath } = require('./audio');

let proc = null;
const DISABLED = !!process.env.NO_GLASS; // 排查用开关：NO_GLASS=1 时不施加任何材质

function ensure() {
  if (proc && !proc.killed && proc.stdin && proc.stdin.writable) return proc;
  proc = spawn(helperPath(), ['--serve'], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  proc.on('exit', () => {
    proc = null;
  });
  proc.on('error', () => {
    proc = null;
  });
  proc.stdin.on('error', () => {});
  return proc;
}

function send(cmd) {
  if (DISABLED) return;
  const p = ensure();
  try {
    p.stdin.write(cmd + '\n');
  } catch (e) {
    proc = null;
  }
}

function hwndOf(win) {
  try {
    const buf = win.getNativeWindowHandle();
    if (!buf || !buf.length) return null;
    return buf.length >= 8 ? buf.readBigUInt64LE(0).toString() : String(buf.readUInt32LE(0));
  } catch (e) {
    return null;
  }
}

// argb: 'AARRGGBB'
function setGlass(win, argb) {
  const h = hwndOf(win);
  if (!h) return;
  const state = process.env.GLASS_STATE || '4';
  send(`glass ${h} ${argb} ${state}`);
}

// argb: 'AARRGGBB'，state 可显式指定（4=亚克力 3=旧版模糊），对比实验用
function setGlassRaw(win, argb, state) {
  const h = hwndOf(win);
  if (!h) return;
  send(`glass ${h} ${argb} ${state == null ? process.env.GLASS_STATE || '4' : state}`);
}

function clearGlass(win) {
  const h = hwndOf(win);
  if (h) send(`off ${h}`);
}

// 1=直角 2=圆角 3=小圆角
function setRound(win, pref = 2) {
  const h = hwndOf(win);
  if (h) send(`round ${h} ${pref}`);
}

module.exports = { setGlass, setGlassRaw, clearGlass, setRound };
