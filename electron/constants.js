// 全局常量：所有「改了要一起改」的数值集中在这里。
//
// 以前这些数散在 main.js / asr-worker.js / config.js / panel.js 里，同一件事
// （比如面板宽度 468、模糊上限 48）常常要改两三处，漏一处就出现「滑块能拖到 48，
// 但另一端按 40 算」这种不一致。渲染层需要的几个限值通过 preload 从这份导出。

module.exports = {
  // 面板窗口
  PANEL: {
    W: 468, // 收起态与展开态同宽：展开时只有「往下滑」一个动作，没有横向位移
    COLLAPSED_H: 38, // Windows 能给出的最小窗口高度，正好当收起条高度
    MAX_H_RATIO: 0.5, // 展开高度上限 = 工作区高度的一半，超出滚动
    MIN_H: 240, // 内容再少也不低于这个高度（否则展开像没展开）
    EDGE_PX: 2, // 鼠标必须顶到屏幕最上边这几 px 内，收起条才「活过来」
    FPS_EXPANDED: 12, // 展开时背景抓屏帧率
    FPS_COLLAPSED: 6, // 收起时只有一条小横条，降帧省 CPU
  },

  // 字幕窗口
  SUBTITLE: {
    CORNER_R: 14, // 窗口形状半径（squircle，和 CSS 的 border-radius 对齐）
    MAX_W_RATIO: 0.86, // 最大宽度占工作区的比例
    MAX_W_PX: 1100, // 再宽也不好读，给个绝对上限
    MIN_H: 56,
    MAX_H: 400,
    INIT_H: 120, // 创建时的初始高度，随后由渲染层量出来
    DEFAULT_OFFSET_Y: 96, // 距屏幕底部的默认距离（像素）
    FPS: 6, // 字幕条抓屏帧率（区域小，6 帧足够）
    FADE_MS: 4000, // 没有新内容多久后淡出
    EDGE_MARGIN: 8, // 离屏幕左右边缘至少留这么多，别贴死
  },

  // 自绘毛玻璃（面板与字幕共用同一组滑块）
  GLASS: {
    BLUR_MAX: 48,
    BLUR_DEFAULT: 10,
    TINT_MAX: 1,
    TINT_DEFAULT: 0.1,
  },

  // 字幕字号
  FONT: {
    SIZE_MIN: 20,
    SIZE_MAX: 80,
    SIZE_DEFAULT: 34,
  },

  // 识别
  ASR: {
    SAMPLE_RATE: 16000,
    CHUNK: 512, // silero 的窗口大小
    PARTIAL_EVERY_MS: 1200, // 滚动增量识别：多久重跑一次最近音频
    PARTIAL_MAX_SEC: 8, // 增量识别的音频窗口上限
    MIN_SEGMENT_SEC: 0.3, // 正式结果短于这个长度就当碎片丢掉
    SILENCE_FLUSH_MS: 1200, // 长时间没新音频但 VAD 仍判在语音中 → 强制收尾

    // 普通模式：留一次自然停顿（0.32s）再切；连续说话没有停顿，就攒到 5 秒强切
    VAD_NORMAL: {
      threshold: 0.45,
      minSilenceDuration: 0.32,
      minSpeechDuration: 0.25,
      maxSpeechDuration: 5,
    },
    // 音乐模式：唱歌没有停顿、气口极短，切得更碎（3.5s），让字幕跟得上节奏
    VAD_MUSIC: {
      threshold: 0.42,
      minSilenceDuration: 0.2,
      minSpeechDuration: 0.2,
      maxSpeechDuration: 3.5,
    },
  },
};
