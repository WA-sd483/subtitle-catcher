// 回读快捷方式属性，确认 target/args/cwd/icon 都写对了
const path = require('path');
const { app, shell } = require('electron');

const lnk = process.argv[2];
app.whenReady().then(() => {
  try {
    const s = shell.readShortcutLink(lnk);
    console.log(JSON.stringify(s, null, 2));
  } catch (e) {
    console.error('读取失败:', e.message);
  }
  app.exit(0);
});
