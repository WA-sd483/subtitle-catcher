// 启动器：本机环境里 ELECTRON_RUN_AS_NODE=1，直接跑 electron 会变成纯 Node，所以要清掉
const { spawn } = require('child_process');
const path = require('path');
const electronPath = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const root = path.resolve(__dirname, '..');
const child = spawn(electronPath, ['.', ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: 'inherit',
});
child.on('close', (code) => process.exit(code === null ? 0 : code));
