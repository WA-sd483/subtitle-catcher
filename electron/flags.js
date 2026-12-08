// 运行时开关：从命令行 / 环境变量读一次，各处共享。
// 放在单独文件里是因为 panel-window / subtitle-window / main 都要看 DEMO 和 CAPTURABLE。

const argv = process.argv;

module.exports = {
  // 开发自检模式（scripts/demo.js 里的那些 --demo-* 都要求它）
  DEMO: argv.includes('--demo'),

  // 截图/录屏排查用：内容保护会让窗口对任何抓屏隐身，这里连自己都抓不到
  CAPTURABLE: !!process.env.SUB_CAPTURABLE,

  // --demo-asr <pid>：直接抓某个进程的音频跑完整链路
  demoPid: (() => {
    const i = argv.indexOf('--demo-asr');
    return i > -1 ? Number(argv[i + 1]) : 0;
  })(),
};
