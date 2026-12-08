// 切句规则单测：node test/split-test.js（纯 Node，不需要 Electron）
const path = require('path');
const { splitSentences } = require(path.resolve(__dirname, '..', 'electron', 'split.js'));

let fail = 0;
function eq(input, want, note) {
  const got = splitSentences(input);
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + (note || ''));
  if (!ok) {
    console.log('   输入:', JSON.stringify(input));
    console.log('   期望:', JSON.stringify(want));
    console.log('   实际:', JSON.stringify(got));
  }
}

// 普通多句
eq('Hello there. This is a test.', ['Hello there.', 'This is a test.'], '英文两句');

// 中文标点
eq('你好。今天天气不错！', ['你好。', '今天天气不错！'], '中文句号+感叹号');

// 小数不能被切开
eq('The price is 3.5 dollars. Next sentence.', ['The price is 3.5 dollars.', 'Next sentence.'], '小数 3.5');

// 常见缩写不能被切开
eq('Dr. Smith went home.', ['Dr. Smith went home.'], 'Dr. 缩写');

// 字母缩写（U.S.）
eq('The U.S. economy is growing.', ['The U.S. economy is growing.'], 'U.S. 缩写');

// 很短的纯字母 + 点（如 e.g.）也不切
eq('Use e.g. this one.', ['Use e.g. this one.'], 'e.g. 缩写');

// 问号 / 感叹号后面没空格也能断（识别结果常见）
eq('Really?Yes!', ['Really?', 'Yes!'], '问号感叹号紧跟');

// 换行分段
eq('first line\nsecond line', ['first line', 'second line'], '换行断句');

// 纯标点丢弃
eq('...', ['...'], '纯标点整体保留一条');

// 空串
eq('', [''], '空输入');

// 中英混排
eq('这是 test。Second one.', ['这是 test。', 'Second one.'], '中英混排');

console.log(fail ? `\n${fail} 项失败` : '\n全部通过');
process.exit(fail ? 1 : 0);
