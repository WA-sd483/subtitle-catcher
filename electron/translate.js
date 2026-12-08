// 翻译层：DeepSeek 官方 / 任意 OpenAI 兼容接口
const LANG_NAME = {
  'zh-Hans': '简体中文',
  'zh-Hant': '繁體中文',
  en: 'English',
  ja: '日本語',
};

// SenseVoice 给出的语种标记 -> 我们的语言键
const SRC_MAP = {
  zh: 'zh-Hans',
  yue: 'zh-Hant',
  en: 'en',
  ja: 'ja',
  ko: 'ko',
};

const SYSTEM_PROMPT = (targetName) =>
  [
    `你是专业的影视字幕译者。用户会给你一句待翻译的字幕文本，你把它翻译成${targetName}。`,
    '硬性要求：',
    '1. 只输出译文本身，不要解释、不要加引号、不要加语言标注、不要重复原文；',
    '2. 译文要像字幕：口语化、简洁，不擅自增补原文没有的信息；',
    '3. 人名、作品名保留原文或通用译名，不要音译；',
    '4. 如果原文只有语气词、笑声、吸气声等，译成对应的语气词；',
    '5. 如果原文已经是目标语言，原样输出。',
  ].join('\n');

function resolveTarget(langKey) {
  return LANG_NAME[langKey] || '简体中文';
}

function endpointOf(settings) {
  if (settings.provider === 'custom') {
    const base = (settings.customBaseUrl || '').trim().replace(/\/+$/, '');
    if (!base) throw new Error('还没填自定义接口地址');
    const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
    return {
      url,
      key: settings.customKey,
      model: settings.customModel || 'gpt-4o-mini',
    };
  }
  return {
    url: 'https://api.deepseek.com/chat/completions',
    key: settings.deepseekKey,
    model: settings.deepseekModel || 'deepseek-chat',
  };
}

async function postJson(url, key, body, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + key,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const raw = await res.text();
    let json = null;
    try {
      json = JSON.parse(raw);
    } catch (e) {}
    if (!res.ok) {
      const msg = (json && json.error && json.error.message) || raw.slice(0, 200) || 'HTTP ' + res.status;
      throw new Error(`接口返回 ${res.status}：${msg}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {string} text 原文
 * @param {object} opts {sourceLang, targetLang, settings, history}
 * @returns {Promise<{ok:boolean, text:string, error?:string}>}
 */
async function translate(text, opts) {
  const { sourceLang, targetLang, settings, history } = opts;
  const src = SRC_MAP[sourceLang] || sourceLang;
  if (src && src === targetLang) return { ok: true, text, skipped: true };

  const { url, key, model } = endpointOf(settings);
  if (!key) return { ok: false, text, error: '未配置 API Key' };

  const body = buildBody(text, opts, model);

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const json = await postJson(url, key, body);
      let out = json && json.choices && json.choices[0] && json.choices[0].message
        ? json.choices[0].message.content
        : '';
      out = cleanOut(out);
      if (!out) throw new Error('空译文');
      return { ok: true, text: out };
    } catch (e) {
      lastErr = e;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 350));
    }
  }
  return { ok: false, text, error: lastErr ? lastErr.message : '翻译失败' };
}

/**
 * 流式翻译：每收到一段增量就回调一次，让字幕能边下边显示。
 * 首字通常在 200–500ms 就到，比等整句生成完（1–2s）快一个数量级。
 *
 * @param {(partial: string) => void} onDelta 收到增量时回调（已做去引号/换行处理）
 */
async function translateStream(text, opts, onDelta) {
  const { sourceLang, targetLang, settings } = opts;
  const src = SRC_MAP[sourceLang] || sourceLang;
  if (src && src === targetLang) return { ok: true, text, skipped: true };

  const { url, key, model } = endpointOf(settings);
  if (!key) return { ok: false, text, error: '未配置 API Key' };

  const body = Object.assign(buildBody(text, opts, model), { stream: true });
  const ctrl = new AbortController();
  // 流式可能持续得久一些：首包慢、后面一直有增量都算正常
  const timer = setTimeout(() => ctrl.abort(), 20000);

  let out = '';
  let lastPush = 0;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const raw = await res.text();
      let msg = raw.slice(0, 200);
      try {
        const j = JSON.parse(raw);
        msg = (j.error && j.error.message) || msg;
      } catch (e) {}
      throw new Error(`接口返回 ${res.status}：${msg}`);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const j = JSON.parse(payload);
          const d = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
          if (!d) continue;
          out += d;
          // 35ms 推一次：够快，看起来就是「一个字一个字往外冒」；
          // 再快意义不大（一帧最多 16.7ms），只会把窗口刷新频率顶满
          const now = Date.now();
          if (now - lastPush >= 35) {
            lastPush = now;
            onDelta(cleanOut(out));
          }
        } catch (e) {
          /* 半包/心跳，忽略 */
        }
      }
    }
  } catch (e) {
    return { ok: false, text, error: e.name === 'AbortError' ? '翻译超时' : e.message };
  } finally {
    clearTimeout(timer);
  }

  out = cleanOut(out);
  if (!out) return { ok: false, text, error: '空译文' };
  return { ok: true, text: out };
}

function buildBody(text, opts, model) {
  const { targetLang, history } = opts;
  const ctx = (history || [])
    .slice(-3)
    .map((h) => `前文：${h.src}\n译文：${h.dst}`)
    .join('\n');
  const userContent = (ctx ? ctx + '\n\n' : '') + `待翻译：${text}`;
  return {
    model,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT(resolveTarget(targetLang)) },
      { role: 'user', content: userContent },
    ],
    temperature: 0.2,
    max_tokens: 512,
    stream: false,
  };
}

function cleanOut(s) {
  return String(s || '')
    .replace(/\r/g, '')
    .replace(/\n+/g, ' ')
    .replace(/^["“「『]+|["”」』]+$/g, '')
    .trim();
}

module.exports = { translate, translateStream, LANG_NAME, SRC_MAP };
