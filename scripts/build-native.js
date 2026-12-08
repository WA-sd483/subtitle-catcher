// 用本机 MSVC 编译 native/audiocap.cpp -> native/audiocap.exe
// 注意：不能走 vcvars64.bat —— 它会调用 reg.exe，被本机安全策略拦截。
// 这里手工拼 INCLUDE / LIB / PATH，直接调用 cl.exe。
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const glob = require('fs');

const root = path.resolve(__dirname, '..');

function newestDir(parent, predicate) {
  if (!fs.existsSync(parent)) return null;
  const items = fs
    .readdirSync(parent, { withFileTypes: true })
    .filter((d) => d.isDirectory() && (!predicate || predicate(d.name)))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return items.length ? path.join(parent, items[items.length - 1]) : null;
}

const vsRoots = [
  'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional',
  'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise',
  'D:\\Program Files\\Microsoft Visual Studio\\18\\Community',
];

let msvcBin = null;
let msvcVersionDir = null;
for (const vs of vsRoots) {
  const tools = path.join(vs, 'VC', 'Tools', 'MSVC');
  const v = newestDir(tools);
  if (v) {
    const bin = path.join(v, 'bin', 'Hostx64', 'x64');
    if (fs.existsSync(path.join(bin, 'cl.exe'))) {
      msvcBin = bin;
      msvcVersionDir = v;
      break;
    }
  }
}
if (!msvcBin) {
  console.error('找不到 MSVC 的 cl.exe');
  process.exit(1);
}

const sdkIncludeRoot = 'C:\\Program Files (x86)\\Windows Kits\\10\\Include';
const sdkLibRoot = 'C:\\Program Files (x86)\\Windows Kits\\10\\Lib';
const sdkVer = newestDir(sdkIncludeRoot);
if (!sdkVer) {
  console.error('找不到 Windows SDK');
  process.exit(1);
}
const sdkVerName = path.basename(sdkVer);

const inc = [
  path.join(msvcVersionDir, 'include'),
  path.join(sdkIncludeRoot, sdkVerName, 'ucrt'),
  path.join(sdkIncludeRoot, sdkVerName, 'shared'),
  path.join(sdkIncludeRoot, sdkVerName, 'um'),
  path.join(sdkIncludeRoot, sdkVerName, 'winrt'),
  path.join(sdkIncludeRoot, sdkVerName, 'cppwinrt'),
];
const lib = [
  path.join(msvcVersionDir, 'lib', 'x64'),
  path.join(sdkLibRoot, sdkVerName, 'ucrt', 'x64'),
  path.join(sdkLibRoot, sdkVerName, 'um', 'x64'),
];

const env = Object.assign({}, process.env, {
  INCLUDE: inc.join(';'),
  LIB: lib.join(';'),
  PATH: msvcBin + ';' + (process.env.PATH || ''),
});

fs.mkdirSync(path.join(root, 'native', 'obj'), { recursive: true });

const TARGETS = [
  {
    src: 'native\\audiocap.cpp',
    exe: 'native\\audiocap.exe',
    obj: 'native\\obj\\audiocap\\',
    libs: ['ole32.lib', 'oleaut32.lib', 'propsys.lib', 'mmdevapi.lib', 'dwmapi.lib', 'user32.lib', 'gdi32.lib'],
  },
  {
    src: 'native\\screengrab.cpp',
    exe: 'native\\screengrab.exe',
    obj: 'native\\obj\\screengrab\\',
    libs: ['user32.lib', 'gdi32.lib'],
  },
];

console.log('cl.exe: ' + path.join(msvcBin, 'cl.exe'));
console.log('SDK  : ' + sdkVerName);

let failed = false;
for (const t of TARGETS) {
  fs.mkdirSync(path.join(root, t.obj), { recursive: true });
  const args = [
    '/nologo',
    '/EHsc',
    '/O2',
    '/std:c++17',
    '/utf-8',
    '/DUNICODE',
    '/D_UNICODE',
    t.src,
    '/Fo:' + t.obj,
    '/Fe:' + t.exe,
    '/link',
    ...t.libs,
  ];
  const r = spawnSync(path.join(msvcBin, 'cl.exe'), args, { cwd: root, stdio: 'inherit', env });
  if (r.status !== 0) {
    console.error('编译失败: ' + t.src);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
