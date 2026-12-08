// 开发自检脚本集合：所有 --demo-* 的行为都在这里。
//
// 这些代码只在 `--demo` 下才需要，和正常启动流程无关，所以从 main.js 搬了出来。
// main.js 负责把窗口、管线、配置的访问入口作为一个 ctx 注进来（见 install 的入参），
// 这里只做「按时间轴调 API + 打印 + 抓图」，不持有任何状态。
const fs = require('fs');
const path = require('path');

const DOCS = path.join(__dirname, '..', 'docs');
const has = (flag) => process.argv.includes(flag);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function install(ctx) {
  // ------------------------------------------------------------ 小工具

  const savePng = (name, img) => {
    fs.mkdirSync(DOCS, { recursive: true });
    const out = path.join(DOCS, name);
    fs.writeFileSync(out, img.toPNG());
    console.log('[demo] 已保存', out, img.getSize());
    return out;
  };
  const shot = async (win, name) => savePng(name, await win.webContents.capturePage());
  const js = (win, code) => win.webContents.executeJavaScript(code);
  // 拖动面板里的滑块（走真实 input 事件，和用户拖一样）
  const setSlider = (win, id, v) =>
    js(win, `(()=>{const r=document.querySelector('#${id}');r.value=${v};r.dispatchEvent(new Event('input'));})()`);

  // ------------------------------------------------------------ 各条自检

  // 停止 → 再启动，看第二次还能不能拿到音频格式（nativeFormat 没重置的回归检查）
  const demos = {
    '--demo-restart': async () => {
      await wait(4000);
      console.log('[restart] 第一次启动 后 state=', ctx.state, 'err=', ctx.lastError);
      ctx.stopPipeline();
      await wait(600);
      console.log('[restart] 已停止 state=', ctx.state);
      await ctx.startPipeline().catch((e) => console.error('[restart]', e.message));
      await wait(5200);
      console.log('[restart] 第二次启动 后 state=', ctx.state, 'err=', ctx.lastError);
    },

    // 连续开合几次，看首次和后续展开的帧率差多少（不截图，避免干扰）
    '--demo-twice': () => {
      setTimeout(() => ctx.setExpanded(false), 3400);
      setTimeout(() => ctx.setExpanded(true), 4200);
      setTimeout(() => ctx.setExpanded(false), 5000);
      setTimeout(() => ctx.setExpanded(true), 5800);
      setTimeout(() => ctx.setExpanded(false), 6600);
    },

    // 收起态「边缘触发」是否真的把玻璃点亮 / 熄灭
    '--demo-hover': async () => {
      await wait(3400);
      ctx.setExpanded(false);
      await wait(900);
      ctx.stopEdgeWatch(); // 接管轮询，否则真实鼠标位置 55ms 后就会覆盖测试结果
      const b = ctx.panelWin.getBounds();
      const cx = b.x + b.width / 2;
      const probe = async (label, pt) => {
        ctx.pollEdge(pt);
        await wait(260);
        console.log(
          `[edge] ${label} pt=(${pt.x},${pt.y}) armed=${ctx.edgeArmed} ignore=${ctx.panelIgnoring} body=${await js(
            ctx.panelWin,
            'document.body.className'
          )}`
        );
      };
      await probe('屏幕顶正中', { x: cx, y: b.y });
      await probe('条内偏下', { x: cx, y: b.y + b.height - 2 });
      await probe('移出条外', { x: cx, y: b.y + 120 });
      await probe('顶边缘 2px 内', { x: cx, y: b.y + ctx.EDGE_PX });
      await probe('顶但超出横向范围', { x: b.x - 30, y: b.y });
      await probe('回到顶正中', { x: cx, y: b.y });
      await shot(ctx.panelWin, 'hover-probe.png');
      ctx.startEdgeWatch();
    },

    // 形变过程中背景是否一直是糊的
    '--demo-morph': async () => {
      await wait(3200);
      // 悬停玻璃由主进程的「边缘触发」驱动：这里用合成坐标走同一条判定路径
      // （不能直接 setPanelInteractive，否则 55ms 后就被真实鼠标位置覆盖掉）
      ctx.stopEdgeWatch();
      const hover = async (on) => {
        const b = ctx.panelWin.getBounds();
        ctx.pollEdge({ x: b.x + b.width / 2, y: on ? b.y : b.y + 200 });
        await wait(120);
      };

      ctx.setExpanded(false);
      await wait(800);
      await hover(false);
      await wait(300);
      await shot(ctx.panelWin, 'collapsed-38.png');
      // 收起 + 悬停：检查上两角是直角、下两角是连续曲率，且贴屏幕顶
      await hover(true);
      await wait(450);
      await shot(ctx.panelWin, 'collapsed-hover-38.png');
      // 箭头放大 2 倍，方便看双箭头的贴合与角度
      const barImg = await ctx.panelWin.webContents.capturePage({
        x: 0,
        y: 0,
        width: ctx.COLLAPSED.w,
        height: ctx.COLLAPSED.h,
      });
      savePng('bar-arrow-3x.png', barImg.resize({ width: ctx.COLLAPSED.w * 2, height: ctx.COLLAPSED.h * 2, quality: 'best' }));
      await hover(false);
      await wait(250);

      ctx.setExpanded(true);
      await wait(40);
      await shot(ctx.panelWin, 'morph-040.png');
      await wait(60);
      await shot(ctx.panelWin, 'morph-100.png');
      await wait(500);
      await shot(ctx.panelWin, 'morph-settled.png');
      const geo = await js(
        ctx.panelWin,
        `JSON.stringify({win:[innerWidth,innerHeight],footer:(r=>({top:Math.round(r.top),bottom:Math.round(r.bottom)}))(document.querySelector('footer').getBoundingClientRect()),body:(b=>({h:b.clientHeight,sh:b.scrollHeight}))(document.querySelector('.body'))})`
      );
      const dd = ctx.displayForPanel();
      console.log(
        '[demo] 几何',
        geo,
        'workArea',
        JSON.stringify(dd.workArea),
        'scale',
        dd.scaleFactor,
        'cap',
        ctx.maxPanelHeight(),
        'contentH',
        ctx.contentH
      );
      // 圆角放大 3 倍：看下两角是不是连续曲率、上两角是不是直角
      const settled = await ctx.panelWin.webContents.capturePage();
      const sz = settled.getSize();
      const zoom = (name, rect) =>
        savePng(
          name,
          settled.crop(rect).resize({ width: rect.width * 3, height: rect.height * 3, quality: 'best' })
        );
      zoom('corner-bottom-left.png', { x: 0, y: sz.height - 40, width: 90, height: 40 });
      zoom('corner-top-left.png', { x: 0, y: 0, width: 90, height: 40 });
      ctx.startEdgeWatch();
    },

    // 展开面板 → 点开音频来源下拉 → 抓图并打印列表项
    '--demo-menu': async () => {
      await wait(3200);
      const w = ctx.panelWin;
      await js(w, "document.querySelector('#srcCard').click()");
      await wait(900);
      await shot(w, 'panel-source-menu.png');
      const rows = await js(
        w,
        "JSON.stringify([...document.querySelectorAll('#srcList .mrow')].map((r) => r.querySelector('.mtitle').textContent))"
      );
      console.log('[demo] 下拉项', rows);

      // 选中第二个窗口，看卡片和图标有没有跟着变
      await js(w, "document.querySelectorAll('#srcList .mrow')[1].click()");
      await wait(700);
      await shot(w, 'panel-source-picked.png');
      console.log(
        '[demo] 选中后卡片',
        await js(
          w,
          "JSON.stringify({t:document.querySelector('#srcTitle').textContent,icon:!document.querySelector('#srcIcon').hidden})"
        )
      );

      // 再切回自动选择
      await js(w, "document.querySelector('#srcCard').click()");
      await wait(600);
      await js(w, "document.querySelectorAll('#srcList .mrow')[0].click()");
      await wait(600);
      console.log(
        '[demo] 切回自动后卡片',
        await js(w, "JSON.stringify({t:document.querySelector('#srcTitle').textContent})")
      );
    },

    // 抓面板窗口自身渲染结果（含自绘模糊层），用来判断玻璃观感
    '--demo-shot': async () => {
      await wait(3000);
      const w = ctx.panelWin;
      // 自检会改字号/质感滑块，跑完要还原，别把这些测试值留在用户配置里
      const before = JSON.parse(
        await js(w, 'api.hello().then((s) => JSON.stringify({fs: s.settings.fontSize, blur: s.settings.glassBlur, tint: s.settings.glassTint}))')
      );
      await shot(w, 'panel-capture.png');
      // 收起后鼠标移开：这里必须完全没有玻璃
      ctx.setExpanded(false);
      await wait(700);
      ctx.stopEdgeWatch();
      const pb = w.getBounds();
      const pcx = pb.x + pb.width / 2;
      ctx.pollEdge({ x: pcx, y: pb.y + 200 });
      await wait(500);
      await shot(w, 'panel-collapsed-idle.png');
      // 再模拟「顶到屏幕最上边」，应该出现玻璃
      ctx.pollEdge({ x: pcx, y: pb.y });
      await wait(400);
      await shot(w, 'panel-collapsed-hover.png');
      // 两个质感滑块拖到 0 与拖满，各抓一张，确认视觉上真的有差别
      await setSlider(w, 'blurRange', 48);
      await setSlider(w, 'tintRange', 55);
      await wait(500);
      await shot(w, 'panel-glass-max.png');
      await setSlider(w, 'blurRange', 0);
      await setSlider(w, 'tintRange', 0);
      await wait(500);
      await shot(w, 'panel-glass-zero.png');
      await setSlider(w, 'blurRange', 10);
      await setSlider(w, 'tintRange', 10);
      await wait(400);
      // 字号滑块是否真的驱动字幕：改数值后重新推一句（字幕 4 秒会自己淡出，
      // 这里必须重新给文字，否则抓到的是一片空窗口）
      await setSlider(w, 'sizeRange', 64);
      ctx.showSubtitle('字号 64 的示例字幕：黑字白描边。', { mode: 'dst', final: true });
      await wait(500);
      await shot(ctx.subWin, 'sub-size-64.png');
      await setSlider(w, 'sizeRange', 24);
      ctx.showSubtitle('字号 24 的示例字幕：黑字白描边。', { mode: 'dst', final: true });
      await wait(500);
      await shot(ctx.subWin, 'sub-size-24.png');
      // 还原滑块（也还原字幕字号，免得下次启动还是 24px）
      await js(
        w,
        `api.setSetting({fontSize: ${before.fs}, glassBlur: ${before.blur}, glassTint: ${before.tint}})`
      );
      // 第二轮：确认首次展开的顿挫是不是一次性的
      await wait(300);
      ctx.setExpanded(true);
      await wait(900);
      ctx.setExpanded(false);
    },

    // 字号放大后有没有把元素撑破 / 文字被裁
    '--demo-audit': async () => {
      await wait(3200);
      const w = ctx.panelWin;
      const code = `(() => {
        const out = { clipped: [], box: {}, fs: {} };
        const els = document.querySelectorAll('#glass *');
        for (const el of els) {
          if (el.children.length) continue;
          const t = (el.textContent || '').trim();
          if (!t) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) continue;
          const dy = el.scrollHeight - el.clientHeight;
          const dx = el.scrollWidth - el.clientWidth;
          if (dy > 1 || dx > 1) {
            out.clipped.push({
              cls: el.className || el.tagName.toLowerCase(),
              txt: t.slice(0, 14),
              dY: dy, dX: dx,
              h: Math.round(r.height), sh: el.scrollHeight, ch: el.clientHeight,
              lh: cs.lineHeight,
            });
          }
          if (el.id) out.fs[el.id] = cs.fontSize;
        }
        const g = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { t: Math.round(r.top), b: Math.round(r.bottom), h: Math.round(r.height), w: Math.round(r.width) };
        };
        out.box = { header: g('header'), body: g('.body'), footer: g('footer'), ttl: g('.brand .ttl'), hstat: g('.hstat') };
        out.bodyScroll = { h: document.querySelector('.body').clientHeight, sh: document.querySelector('.body').scrollHeight };
        return JSON.stringify(out);
      })()`;
      const r = JSON.parse(await js(w, code));
      console.log('[audit] 被裁元素', JSON.stringify(r.clipped, null, 0));
      console.log('[audit] 盒模型', JSON.stringify(r.box));
      console.log('[audit] 字号', JSON.stringify(r.fs));
      console.log('[audit] body 可滚', JSON.stringify(r.bodyScroll));
      console.log(
        '[audit] 按钮',
        await js(
          w,
          `JSON.stringify({main: document.querySelector('#mainBtn').textContent, stop: document.querySelector('#stopBtn').disabled, music: document.querySelector('#swMusic').classList.contains('on')})`
        )
      );
      // 滑块范围是否真的来自 constants（preload 注入的 window.LIMITS），而不是写死的兜底值
      console.log(
        '[audit] 滑块范围',
        await js(
          w,
          `JSON.stringify({limits: window.LIMITS, blurMax: document.querySelector('#blurRange').max, sizeMin: document.querySelector('#sizeRange').min, sizeMax: document.querySelector('#sizeRange').max})`
        )
      );

      // 右上角状态字放大 4 倍，确认放大字号后没有被裁 / 描边糊住
      const top = await w.webContents.capturePage({ x: 300, y: 0, width: 168, height: 50 });
      savePng('hstat-4x.png', top.resize({ width: 168 * 4, height: 50 * 4, quality: 'best' }));
      // 滚到底，检查两个质感滑块与下面的分区
      await js(w, "(()=>{const b=document.querySelector('.body');b.scrollTop=b.scrollHeight;})()");
      await wait(400);
      await shot(w, 'panel-scrolled.png');
      const rowShot = await w.webContents.capturePage({ x: 0, y: 160, width: 468, height: 80 });
      savePng('row-3x.png', rowShot.resize({ width: 468 * 3, height: 80 * 3, quality: 'best' }));
      // 把这一行的实际样式读回来，确认描边是否真的被撤掉了
      console.log(
        '[audit] 穿透行样式',
        await js(
          w,
          `(() => {
            const l = document.querySelector('.row .label');
            if (!l) return JSON.stringify({ none: true });
            const cs = getComputedStyle(l);
            return JSON.stringify({
              labelShadow: cs.textShadow.slice(0, 40),
              labelFs: cs.fontSize,
              rowBg: getComputedStyle(document.querySelector('.row')).backgroundColor,
            });
          })()`
        )
      );
    },

    // 字幕静音 4 秒后自己淡出（连玻璃层一起）
    '--demo-fade': async () => {
      await wait(2500);
      const s = ctx.subWin;
      const read = () =>
        js(
          s,
          `(() => { const g = getComputedStyle(document.getElementById('glass')).opacity,
             t = getComputedStyle(document.getElementById('box')).opacity;
             return document.body.className + ' | 玻璃=' + g + ' 文字=' + t; })()`
        );
      console.log('[fade] 显示中 body=', await read());
      await wait(4600);
      console.log('[fade] 4.6 秒后 body=', await read(), '(不该再有 show)');
      ctx.showSubtitle('再显示一句，然后立刻停止', { mode: 'dst', final: true });
      await wait(400);
      console.log('[fade] 重新显示 body=', await read());
      ctx.stopPipeline();
      await wait(400);
      console.log('[fade] 停止识别后 body=', await read());
    },

    // 流式译文逐字追加时，字幕条宽度是否钉住（不然会一个字一个字往里外撑）
    '--demo-stream': async () => {
      await wait(2500);
      const s = ctx.subWin;
      const probe = () =>
        js(
          s,
          `(() => { const r = document.getElementById('box').getBoundingClientRect();
             return { w: Math.round(r.width), h: Math.round(r.height),
               cls: document.body.className.replace('glass-on','').trim(),
               text: document.getElementById('text').textContent }; })()`
        );
      ctx.showSubtitle('Whether the subtitle appears immediately.', { mode: 'src', force: true });
      await wait(350);
      console.log('[stream] 原文', JSON.stringify(await probe()));
      const dst = '字幕是否立刻出现。';
      const widths = [];
      for (let i = 1; i <= dst.length; i++) {
        ctx.showSubtitle(dst.slice(0, i), { mode: 'dst' });
        await wait(110);
        const p = await probe();
        widths.push(p.w);
        console.log('[stream] 增量', i, JSON.stringify(p));
      }
      ctx.showSubtitle(dst, { mode: 'dst', final: true });
      await wait(350);
      const fin = await probe();
      console.log('[stream] 定稿', JSON.stringify(fin));
      console.log('[stream] 流式期间占用宽度集合 =', JSON.stringify([...new Set(widths)]), '定稿后 =', fin.w);
    },

    // 识别进程两个状态机 bug（ready 晚到 / 崩溃后重建）
    '--demo-worker': async () => {
      await wait(3000);
      // ready 晚到：捕获已超时（state=error）时不能把状态改回 listening
      ctx.setState('error');
      ctx.lastError = '假装捕获超时';
      ctx.onWorkerMessage({ type: 'ready' });
      await wait(200);
      console.log('[worker] 超时后收到 ready → state=', ctx.state, '(应为 error)');

      // 进程被杀之后 worker 必须被置空，下次启动才能重建
      if (!ctx.worker) ctx.forkWorker();
      await wait(400);
      console.log('[worker] fork 后 worker 非空=', !!ctx.worker);
      ctx.worker.kill('SIGKILL');
      await wait(500);
      console.log('[worker] 被 kill 后 worker=', ctx.worker, 'ready=', ctx.workerReady);
      // 走一遍 startPipeline 里「发 init」那段：进程没了就重建再发
      if (!ctx.worker) ctx.forkWorker();
      const sent = ctx.sendToWorker({
        type: 'init',
        modelDir: ctx.models.modelDir('sensevoice'),
        vadModel: ctx.models.vadPath(),
        music: false,
      });
      console.log('[worker] 重建后 send init =', sent, 'worker 非空=', !!ctx.worker);
      await wait(2500);
      console.log('[worker] 重建后 state=', ctx.state, 'workerReady=', ctx.workerReady, '(应为 error / true)');
    },

    // 退出流程：托盘「退出」走的就是这条，验证窗口销毁 + 抓屏进程收尾不报错
    '--demo-quit': async () => {
      await wait(2500);
      console.log('[quit] 销毁窗口并退出');
      ctx.quitApp();
    },

    // 设置写入的字段白名单与范围钳制（越界值要被夹住，未知字段要被丢掉）
    '--demo-settings': async () => {
      await wait(3000);
      const w = ctx.panelWin;
      const read = () =>
        js(w, 'api.hello().then((s) => JSON.stringify({fs: s.settings.fontSize, tint: s.settings.glassTint, lang: s.settings.targetLang}))');
      const before = JSON.parse(await read());
      console.log('[settings] 改之前', JSON.stringify(before));
      // 字号 999、白度 5、语言乱写、外加一个不存在的字段
      await js(w, "api.setSetting({fontSize: 999, glassTint: 5, targetLang: 'xx', nonsense: 1})");
      await wait(300);
      const after = JSON.parse(await read());
      console.log('[settings] 改之后', JSON.stringify(after), '(应 fs=80 tint=1 lang 不变)');
      // 还原，别把测试值留在真实配置里
      await js(
        w,
        `api.setSetting({fontSize: ${before.fs}, glassTint: ${before.tint}, targetLang: '${before.lang}'})`
      );
      await wait(300);
      console.log('[settings] 已还原', await read());
    },

    // 音乐模式切换（切句参数重建，不重载模型）
    '--demo-music': () => {
      setTimeout(() => {
        console.log('[music] 打开音乐模式');
        ctx.config.set({ musicMode: true });
        if (ctx.workerReady) ctx.sendToWorker({ type: 'vad', vad: { music: true } });
      }, 5000);
      setTimeout(() => {
        console.log('[music] 关掉音乐模式');
        ctx.config.set({ musicMode: false });
        if (ctx.workerReady) ctx.sendToWorker({ type: 'vad', vad: { music: false } });
      }, 8000);
    },

    // 字幕条的自绘玻璃（模糊 / 白度是否真的跟面板滑块走）
    '--demo-subglass': async () => {
      await wait(3600);
      const w = ctx.panelWin;
      const s = ctx.subWin;
      console.log('[subglass] 窗口 bounds', JSON.stringify(s.getBounds()), 'visible', s.isVisible());
      console.log(
        '[subglass] DOM',
        await js(
          s,
          `(() => {
            const box = document.querySelector('#box');
            const t = document.querySelector('#text');
            const g = document.querySelector('#glass');
            const c = document.querySelector('#bgl');
            const rb = box.getBoundingClientRect();
            return JSON.stringify({
              body: document.body.className,
              txt: t.textContent.slice(0, 20),
              boxRect: [Math.round(rb.width), Math.round(rb.height)],
              boxOpacity: getComputedStyle(box).opacity,
              glassOpacity: getComputedStyle(g).opacity,
              canvas: [c.width, c.height, c.style.width, c.style.height],
              tint: getComputedStyle(document.documentElement).getPropertyValue('--tint'),
            });
          })()`
        )
      );
      await shot(s, 'sub-glass-default.png');
      await setSlider(w, 'blurRange', 34);
      await setSlider(w, 'tintRange', 40);
      await wait(900);
      await shot(s, 'sub-glass-strong.png');
      await setSlider(w, 'blurRange', 0);
      await setSlider(w, 'tintRange', 0);
      await wait(900);
      await shot(s, 'sub-glass-zero.png');
      await setSlider(w, 'blurRange', 10);
      await setSlider(w, 'tintRange', 10);
    },
  };

  for (const [flag, run] of Object.entries(demos)) {
    if (!has(flag)) continue;
    Promise.resolve()
      .then(run)
      .catch((e) => console.error('[demo]', flag, '失败:', e && (e.stack || e.message)));
  }

  // ------------------------------------------------------------ 公共时间轴
  // 不管跑哪条自检，面板都要先亮出来（--demo-hover 只亮收起态）
  setTimeout(() => {
    ctx.panelWin.show();
    if (has('--demo-hover')) {
      ctx.setExpanded(false);
      setTimeout(() => ctx.setPanelInteractive(true), 400);
      return;
    }
    ctx.setExpanded(true);
  }, 2600);

  // 塞一句字幕，方便看排版
  setTimeout(() => {
    ctx.showSubtitle('这是一句用于检查排版的字幕：黑字白描边，背景跟着窗口做毛玻璃。', {
      mode: 'dst',
      final: true,
    });
  }, 1600);
}

module.exports = { install };
