// 用本机配置里的真 Key 跑一次流式翻译，量一下「首字」和「整句」各要多久。
// 直接判断流式到底有没有生效：首字应该明显早于整句。
const { app } = require('electron');
// 直接用 electron.exe 跑脚本时 app 名是 "Electron"，userData 会指到别的目录，
// 读不到软件自己的 config.json —— 这里对齐一下，测试才拿得到真 Key
app.setName('subtitle-catcher');

const config = require('../electron/config');
const { translateStream, translate } = require('../electron/translate');

const SENT =
  'The quick brown fox jumps over the lazy dog, and it keeps running until the night falls.';

app.whenReady().then(async () => {
  const c = config.get();
  const opts = {
    sourceLang: 'en',
    targetLang: c.targetLang || 'zh-Hans',
    settings: c,
    history: [],
  };

  console.log('provider =', c.provider, 'model =', c.deepseekModel, 'key =', c.deepseekKey ? '已配置' : '空');

  // 1) 非流式：作为基准
  let t0 = Date.now();
  const a = await translate(SENT, opts);
  console.log(`[非流式] 耗时 ${Date.now() - t0}ms | ok=${a.ok} | ${a.ok ? a.text : a.error}`);

  // 2) 流式：记录首字与总耗时
  t0 = Date.now();
  let first = 0;
  let chunks = 0;
  const b = await translateStream(SENT, opts, () => {
    chunks++;
    if (!first) first = Date.now() - t0;
  });
  const total = Date.now() - t0;
  console.log(`[流式] 首字 ${first}ms | 共 ${chunks} 次增量 | 总计 ${total}ms | ok=${b.ok}`);
  console.log(`[流式] ${b.ok ? b.text : b.error}`);

  app.quit();
});
