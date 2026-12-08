// 通过常驻的 native 助手设置窗口的 DWM 圆角（不再每次开会话都起一个进程）
//
// 毛玻璃已经全部改成主进程自绘（抓屏 → canvas 高斯模糊 → 贴回），这里只剩圆角一件事。
// 系统亚克力 / Mica 的对比实验见 scripts/glass-lab.js，结论是自绘更可控。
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

// 1=直角 2=圆角 3=小圆角
function setRound(win, pref = 2) {
  const h = hwndOf(win);
  if (h) send(`round ${h} ${pref}`);
}

module.exports = { setRound };
