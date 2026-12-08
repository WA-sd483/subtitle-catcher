// 自绘毛玻璃的「背景快照供给器」
//
// 思路：让 native/screengrab.exe 持续截取窗口所在的那一小块屏幕（外扩一圈给模糊留边），
// 按 1/4 降采样写成 BMP，渲染层用 canvas 把它模糊后贴回窗口底下。
// 这样模糊半径、白色叠加全由我们控制，不受系统亚克力那套固定着色限制。
//
// 两个必须注意的点：
// 1) 窗口要开 setContentProtection(true)，否则会把自己拍进去（自己糊自己）。
// 2) 几何参数走 cfg 文件而不是命令行，窗口缩放时只改文件、不用重启进程。
//
// 一个实例服务一个矩形。面板和字幕条各要一份，所以要能建多个：
//   const panelFeed = createFeed('panel');
//   const subFeed   = createFeed('sub');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { app } = require('electron');

const PAD = 36; // 窗口外扩 DIP，给模糊边缘留素材
const DIV = 4; // 降采样倍数（模糊会吃掉细节，看不出来）
const DISABLED = !!process.env.NO_BGFEED; // 排查用开关

function helper() {
  return path.join(__dirname, '..', 'native', 'screengrab.exe');
}

function createFeed(name = 'panel') {
  let proc = null;
  let dir = null;
  let cfgPath = null;
  let framePath = null;
  let lastKey = '';

  function init() {
    if (dir) return;
    dir = path.join(app.getPath('userData'), 'bgfeed', name);
    fs.mkdirSync(dir, { recursive: true });
    cfgPath = path.join(dir, 'cfg.txt');
    framePath = path.join(dir, 'frame.bmp');
  }

  function spawnHelper() {
    if (DISABLED) return null;
    if (!fs.existsSync(helper())) return null;
    if (proc && !proc.killed) return proc;
    proc = spawn(helper(), ['--cfg', cfgPath, '--out', framePath, '--parent', String(process.pid)], {
      windowsHide: true,
      stdio: 'ignore',
    });
    const clear = () => {
      proc = null;
    };
    proc.on('exit', clear);
    proc.on('error', clear);
    return proc;
  }

  // rect: DIP 屏幕坐标 {x,y,width,height}；bounds: 显示器 DIP 边界；scale: display.scaleFactor
  // 返回实际生效的外扩量（贴着屏幕边缘的那一侧外扩会被裁掉，不然会抓到屏幕外的黑色）
  function start(rect, bounds, scale, fps) {
    init();
    if (DISABLED) return { l: 0, t: 0, r: 0, b: 0 };
    const l = Math.max(0, Math.min(PAD, Math.round(rect.x - bounds.x)));
    const t = Math.max(0, Math.min(PAD, Math.round(rect.y - bounds.y)));
    const r = Math.max(0, Math.min(PAD, Math.round(bounds.x + bounds.width - (rect.x + rect.width))));
    const b = Math.max(0, Math.min(PAD, Math.round(bounds.y + bounds.height - (rect.y + rect.height))));

    const rx = rect.x - l;
    const ry = rect.y - t;
    const rw = rect.width + l + r;
    const rh = rect.height + t + b;

    const key = `${rx},${ry},${rw},${rh},${scale},${fps}`;
    if (key !== lastKey) {
      lastKey = key;
      const px = Math.round(rx * scale);
      const py = Math.round(ry * scale);
      const pw = Math.round(rw * scale);
      const ph = Math.round(rh * scale);
      try {
        fs.writeFileSync(cfgPath, `${px} ${py} ${pw} ${ph} ${DIV} ${fps}\n`);
      } catch (e) {
        return { l, t, r, b };
      }
    }
    spawnHelper();
    return { l, t, r, b };
  }

  function stop() {
    if (proc && !proc.killed) proc.kill();
    proc = null;
    lastKey = '';
  }

  function pathOf() {
    init();
    return framePath;
  }

  return { start, stop, pathOf };
}

// 面板那份是默认实例，主进程按老写法用
const panel = createFeed('panel');

module.exports = { start: panel.start, stop: panel.stop, pathOf: panel.pathOf, createFeed, PAD, DIV };
