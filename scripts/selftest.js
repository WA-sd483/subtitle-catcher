// 一条命令跑完所有「不需要人工看」的自检。
//
// 每条自检都是主进程里的 --demo-* 分支（现在住在 scripts/demo.js），会开窗口、按时间轴
// 打印关键状态。这里负责：起一个 Electron、收 stdout、到点杀掉、按预期字符串判定。
// 需要真实音频源的那几条（--demo-asr / --demo-restart / --demo-music）不在这里，
// 它们得先有一个正在出声的程序，见 README。
const { spawn } = require('child_process');
const path = require('path');
const electronPath = require('electron');

const ROOT = path.resolve(__dirname, '..');

// ms 是这一条要跑多久（到点就杀），expect 里任何一条不命中就算失败
const STEPS = [
  {
    flag: '--demo-fade',
    name: '字幕淡出（静音 4 秒 + 停止立刻，含玻璃层）',
    ms: 9000,
    expect: [/\[fade\] 显示中 body=.*show/, /4\.6 秒后 body= glass-on idle/, /停止识别后 body= glass-on idle/],
  },
  {
    flag: '--demo-stream',
    name: '流式逐字追加时宽度冻结',
    ms: 7000,
    expect: [/\[stream\] 原文/, /流式期间占用宽度集合 = \[\d+\]/, /\[stream\] 定稿/],
  },
  {
    flag: '--demo-hover',
    name: '收起态边缘触发（贴顶才活）',
    ms: 8000,
    expect: [/屏幕顶正中.*armed=true/, /移出条外.*armed=false/, /顶但超出横向范围.*armed=false/],
  },
  {
    flag: '--demo-morph',
    name: '展开/收起形变帧率',
    ms: 9000,
    expect: [/\[morph\] 展开 帧数=\d+/, /\[morph\] 收起 帧数=\d+/],
  },
  {
    flag: '--demo-audit',
    name: '排版审计（无元素被裁）',
    ms: 9000,
    expect: [/\[audit\] 被裁元素 \[\]/, /\[audit\] 按钮/],
  },
  {
    flag: '--demo-subglass',
    name: '字幕自绘玻璃',
    ms: 9000,
    expect: [/\[subglass\] DOM .*"glassOpacity":"1"/],
  },
  {
    flag: '--demo-settings',
    name: '设置写入：白名单 + 范围钳制',
    ms: 8000,
    expect: [/\[settings\] 改之后 .*"fs":80/, /\[settings\] 改之后 .*"tint":1/, /\[config\] 忽略未知字段: nonsense/],
  },
  {
    flag: '--demo-worker',
    name: '识别进程崩溃后可重建',
    ms: 12000,
    expect: [/超时后收到 ready → state= error/, /被 kill 后 worker= null/, /重建后 send init = true/],
  },
];

function runStep(step) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electronPath, ['.', '--demo', step.flag], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const grab = (b) => (out += b.toString());
    child.stdout.on('data', grab);
    child.stderr.on('data', grab);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const missing = step.expect.filter((re) => !re.test(out));
      resolve({ step, out, missing });
    };
    child.on('exit', finish);
    setTimeout(() => {
      try {
        child.kill();
      } catch (e) {}
      // 给进程一点收尾时间再判定（stdout 可能还没刷完）
      setTimeout(finish, 400);
    }, step.ms);
  });
}

(async () => {
  const only = process.argv[2]; // node scripts/selftest.js --demo-fade 只跑一条
  const list = only ? STEPS.filter((s) => s.flag === only) : STEPS;
  if (!list.length) {
    console.error('没有匹配的自检项：', only);
    process.exit(2);
  }
  let failed = 0;
  for (const step of list) {
    process.stdout.write(`\n=== ${step.flag}  ${step.name}\n`);
    const r = await runStep(step);
    if (r.missing.length) {
      failed++;
      console.log('✗ 失败，缺少这些输出：');
      for (const re of r.missing) console.log('   ', re);
      console.log('--- 实际输出 ---');
      console.log(r.out.trim());
    } else {
      console.log('✓ 通过');
    }
  }
  console.log(`\n${list.length - failed}/${list.length} 通过`);
  process.exit(failed ? 1 : 0);
})();
