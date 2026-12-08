// 创建桌面快捷方式，指向 electron.exe（GUI 程序，双击不会弹控制台窗口）
// 本机策略禁用了 WScript.Shell 等 COM 对象，所以用 Electron 自带的 shell.writeShortcutLink
// 用法：electron.exe scripts/make-shortcut.js "<桌面目录>"
const path = require('path');
const os = require('os');
const fs = require('fs');
const { app, shell } = require('electron');

const root = path.resolve(__dirname, '..');
const icon = path.join(root, 'assets', 'tray.ico');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');

function desktopDir() {
  // 桌面被重定向到其它盘时必须用命令行参数显式指定
  const arg = process.argv.slice(2).find((a) => !a.startsWith('-'));
  if (arg) return path.resolve(arg);
  const env = process.env.USERPROFILE || os.homedir();
  const d = path.join(env, 'Desktop');
  return fs.existsSync(d) ? d : os.homedir();
}

app.whenReady().then(() => {
  for (const f of [electronExe, icon]) {
    if (!fs.existsSync(f)) {
      console.error('缺少文件：', f);
      app.exit(1);
      return;
    }
  }
  const lnk = path.join(desktopDir(), '字幕.lnk');
  const ok = shell.writeShortcutLink(lnk, 'create', {
    target: electronExe,
    args: '.',
    cwd: root,
    description: '实时字幕：抓指定窗口的声音，屏幕底部显示翻译字幕',
    icon,
    iconIndex: 0,
  });
  console.log(ok ? '已创建快捷方式: ' + lnk : '创建失败: ' + lnk);
  app.exit(ok ? 0 : 1);
});
