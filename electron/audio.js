// 与 native/audiocap.exe 的交互：窗口枚举 + 进程音频捕获
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const path = require('path');
const fs = require('fs');
const { app } = require('electron');

function helperPath() {
  const candidates = [
    path.join(app.getAppPath(), 'native', 'audiocap.exe'),
    path.join(process.resourcesPath || '', 'native', 'audiocap.exe'),
    path.join(__dirname, '..', 'native', 'audiocap.exe'),
  ];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  return candidates[0];
}

let cachedPid = null;

function listWindows() {
  return new Promise((resolve, reject) => {
    const args = ['--list-windows'];
    // 排除自己的窗口（面板 + 字幕同属主进程）
    args.push('--exclude-pid', String(process.pid));
    const p = spawn(helperPath(), args, { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(err || 'list-windows 退出码 ' + code));
      try {
        const list = JSON.parse(out);
        // 排除本进程及 Electron 的辅助进程窗口
        resolve(list);
      } catch (e) {
        reject(e);
      }
    });
  });
}

// 「当前最上层、且不是自己的」窗口
async function pickTopWindow() {
  const list = await listWindows();
  const blocked = ['TextInputHost.exe', 'ShellExperienceHost.exe', 'SearchHost.exe', 'StartMenuExperienceHost.exe'];
  const ok = (w) =>
    w.pid !== process.pid &&
    !blocked.includes((w.exe || '').toLowerCase()) &&
    w.w > 200 &&
    w.h > 120;
  // 优先挑没最小化的：最小化的窗口还可能挂在 z 序前面
  return list.find((w) => !w.minimized && ok(w)) || list.find(ok) || null;
}

// 正在跑的捕获实例（同一时间只允许一个）
class AudioCapture extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.pid = null;
    this.nativeFormat = null;
  }

  get running() {
    return !!this.proc;
  }

  start(pid) {
    this.stop();
    this.pid = pid;
    // 每次启动都要重新等一次「format」：这个值只在第一次 spawn 时才为空，
    // 不重置的话第二次 start() 永远收不到 format 事件（上层 4 秒超时直接判失败，
    // 现象就是「点第二次开始识别 → 过一会儿状态变成超时」）。
    this.nativeFormat = null;
    const p = spawn(helperPath(), ['--capture', '--pid', String(pid)], { windowsHide: true });
    this.proc = p;

    p.stdout.on('data', (buf) => this.emit('pcm', buf));
    let errBuf = '';
    p.stderr.on('data', (buf) => {
      errBuf += buf.toString();
      const m = /format: rate=(\d+) ch=(\d+) bits=(\d+) native=(\d)/.exec(errBuf);
      if (m && !this.nativeFormat) {
        this.nativeFormat = { rate: +m[1], ch: +m[2], bits: +m[3], native: m[4] === '1' };
        this.emit('format', this.nativeFormat);
      }
    });
    p.on('error', (e) => this.emit('error', e));
    p.on('close', (code) => {
      const isCurrent = this.proc === p;
      if (isCurrent) this.proc = null;
      // stderr 里混着那行 format 元信息，别把它当成「中断原因」报给用户
      const reason = errBuf
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s && !/^format:/.test(s))
        .join(' ')
        .trim();
      this.emit('stop', { code, reason, current: isCurrent });
    });
  }

  stop() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null;
    try { p.kill(); } catch (e) {}
  }
}

module.exports = { listWindows, pickTopWindow, AudioCapture, helperPath };
