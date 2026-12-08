// 用本地假接口验证翻译层的请求格式、解析、重试（不需要真 key）
const http = require('http');
const path = require('path');
const { translate } = require(path.resolve(__dirname, '..', 'electron', 'translate.js'));

let received = null;
let failFirst = true;

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    received = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body) };
    if (failFirst) {
      failFirst = false;
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: '模拟服务端 500' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '“这只敏捷的棕色狐狸跳过了懒狗。”' } }],
      })
    );
  });
});

server.listen(8787, '127.0.0.1', async () => {
  const settings = {
    provider: 'custom',
    customBaseUrl: 'http://127.0.0.1:8787/v1',
    customKey: 'sk-test',
    customModel: 'mock-model',
  };

  console.log('—— 第一次调用（服务端故意 500，验证重试）');
  const r = await translate('The quick brown fox jumps over the lazy dog.', {
    sourceLang: 'en',
    targetLang: 'zh-Hans',
    settings,
    history: [{ src: 'Hello there.', dst: '你好。' }],
  });
  console.log('结果:', r);
  console.log('请求 URL:', received.url, '| Auth:', received.auth, '| model:', received.body.model);
  console.log('system 提示词首行:', received.body.messages[0].content.split('\n')[0]);
  console.log('user 内容:\n' + received.body.messages[1].content);

  console.log('\n—— 同语种直接跳过');
  const r2 = await translate('hello world', {
    sourceLang: 'en',
    targetLang: 'en',
    settings,
    history: [],
  });
  console.log('结果:', r2);

  console.log('\n—— 没填 key');
  const r3 = await translate('hello', {
    sourceLang: 'en',
    targetLang: 'zh-Hans',
    settings: { provider: 'deepseek', deepseekKey: '' },
    history: [],
  });
  console.log('结果:', r3);

  server.close();
});
