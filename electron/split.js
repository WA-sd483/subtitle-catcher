// 把一段识别结果切成单句。
//
// 单独成文件是为了能脱离 Electron 直接单测（test/split-test.js）：
// 独立进程的识别结果经常一次给好几句话（连续说话时 VAD 攒到上限才切），
// 一句一条字幕读起来才不累；但英文的句点不能见一个切一个。
//
// 规则：
//   1. 中文/全角标点（。！？；．）和换行：一律断句；
//   2. 半角 . ! ? 只有当后面是空白、引号、括号或结尾时，才可能是句末；
//      后面紧跟着字符（3.5、example.com、v1.2）说明还在词里，不切；
//   3. 再看前面：常见缩写（Dr. / Mr. / e.g. …）和单字母缩写（U.S. 的 S.）不切。

const ABBR = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|Inc|Ltd|No|Fig|a\.m|p\.m|e\.g|i\.e)\.$/i;

function splitSentences(text) {
  const s = String(text || '').replace(/\r/g, '');
  const out = [];
  let buf = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\n') {
      if (buf.trim()) out.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
    // 中文标点：直接断句
    if ('。！？；．'.indexOf(ch) > -1) {
      out.push(buf);
      buf = '';
      continue;
    }
    if (ch === '!' || ch === '?') {
      // 感叹号/问号本身几乎没有歧义，紧跟字母也照切（识别结果常常不留空格）
      out.push(buf);
      buf = '';
      continue;
    }
    if (ch !== '.') continue;

    const next = s[i + 1];
    // 后面既不是空白也不是引号/括号/结尾 → 还在词里（小数、域名、版本号）
    if (next && !/[\s"'”’）)]/.test(next)) continue;
    if (ABBR.test(buf)) continue; // Dr. / e.g. 之类
    // 字母缩写后面接小写（The U.S. economy）：这是缩写，不是句末
    if (/\b[A-Z]\.$/.test(buf) && /^\s*[a-z]/.test(s.slice(i + 1))) continue;
    if (/\b[A-Za-z]\.$/.test(buf) && buf.length <= 4) continue; // U.S. 里的 S.
    out.push(buf);
    buf = '';
  }
  if (buf.trim()) out.push(buf);

  const parts = out
    .map((x) => x.trim())
    .filter((x) => x && /[^\s.。,，、·—~～"']/.test(x)); // 纯标点丢掉
  return parts.length ? parts : [s.trim()];
}

module.exports = { splitSentences };
