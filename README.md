# 字幕（Subtitle Catcher）

Windows 上的窗口级实时字幕：只抓**某个程序**的声音，本机识别，云端翻译，字幕贴在屏幕底部。

不占任务栏，只在托盘区；主体默认收起成屏幕顶部正中一条几乎全透明的小条，鼠标移上去变毛玻璃，点一下向下展开面板。

![](docs/screenshot-subtitle.png)

## 现在能做什么

- **只抓指定程序的声音**：用 WASAPI 进程级 loopback（Windows 10 2004+／Windows 11），把所选程序及其子进程的音频单独取出来，其他软件的声音不会混进来。音频来源是面板里的一个下拉：默认「自动选择」（除本软件外最上层窗口，每次开始识别时重新判断），也可以手动指定某个窗口，最小化的窗口同样列得出来。
- **浮层不算「窗口」**：输入法候选条、桌宠、悬浮球这类不进任务栏又抢不了焦点的小窗口（带 `WS_EX_NOACTIVATE` / `WS_EX_TOOLWINDOW`）在枚举阶段就被剔掉，下拉里看不到，自动选择也不会挑到它们。
- **本地识别**：SenseVoice Small（int8，约 230MB），中/英/日/韩/粤自动判语种，CPU 上 8 秒音频约 0.3 秒出字。
- **边说边出字（滚动增量识别）**：SenseVoice 是非流式模型，拿到完整一段才能解码。为了不让连续说话的人对着空白等，VAD 判定「正在说话」时会把最近几秒音频（上限 8 秒）每 1.2 秒重跑一次识别，把结果当临时字幕先顶上；VAD 判到句末再出正式结果。所以一直不停顿地说话也能 **1.2 秒内看到字**，而不是等满 5 秒上限才一口气吐出来。临时结果若比上一次短（模型改主意了）就丢弃，不往回跳。
- **翻译是「原文先上屏 + 流式逐字追加」**：识别出字的那一刻先把原文贴上去，别让人对着空白等；译文用 `stream: true` 边下边显示（实测首字 270ms、整句 400ms 左右，SSE 增量 35ms 节流上屏）。流式期间字幕条宽度钉在原文那句话的宽度上（`body.frozen`），文字在框里自己换行，不会一个字一个字把窗口往里外撑；定稿后再按译文长度收一次。一段里有多句时按句末标点切开，一句一条字幕，不会糊成一坨。
- **字幕会自己消失**：停止识别立刻清掉，说话停止后 4 秒也淡出（含毛玻璃那层，不会在桌面上留一块空的圆角矩形）；下一句开口再淡回来。
- **云端翻译**：DeepSeek 官方接口或任意 OpenAI 兼容接口，面板里切换、填 Key。
- **音乐模式**：唱歌、播客这类没有停顿的音频，切句上限从 5 秒压到 3.5 秒、静音阈值也放宽，字幕跟得上节奏（唱歌的识别率受限于本地语音模型，见「已知限制」）。
- **字幕样式**：底部居中、黑字白描边、毛玻璃背景（可关成纯透明）、字号 20–80px 滑杆实时调、最多 1–3 行、默认鼠标穿透（关掉穿透才能拖动位置）。
- **面板里的文字也带白色描边**：白度降到 10% 之后深灰字压在深色画面上会糊，所以「身下直接是窗口背景」的那些文字（标题、右上状态、各组小标题、说明、字号数值）都加了一圈白色细描边；卡片和控件本身有底板，不加。
- **毛玻璃是自绘的，面板和字幕条共用一套参数**：背后那块屏幕被实时截取（降到 1/4 分辨率），在 canvas 上按低分辨率做高斯模糊再贴回去。模糊 0–48px、白度 0–60% 两个滑块实时调（默认 10px / 10%），面板和字幕条同时生效；调到 0 就是完全透明。不用系统亚克力 —— 它的模糊半径写死在系统里、透明度也改不了。
- **形变动画**：展开/收起由渲染层用 `requestAnimationFrame` 逐帧改窗口尺寸驱动（实测 16.7ms/帧）。收起态和展开态宽度都是 468px，所以展开只有「往下滑出来」这一个动作，横向完全不位移；箭头淡出、内容淡入。背景快照按「完全展开」的尺寸固定抓取，动画期间只裁不换帧，所以整个过程背景一直是糊的，不会从透明突变。
- **收起态是「边缘触发」**：默认整条鼠标穿透，不会挡住全屏软件顶部的工具栏。玻璃只认「光标顶到屏幕最上边（2px 内）且横向落在收起条范围内」这一个条件 —— 光标没到顶时，就算进到这条横条里也一直是全透明的；到顶才变毛玻璃、箭头才可点；离开这个范围立刻恢复透明和穿透。
- **开关都在面板里，界面上不写废话**：说明文字能删的都删了（「只抓这个程序的声音」「开启时鼠标可穿过字幕」这类），下拉里也不堆副标题。
- **开始/停止是一对**：点「开始识别」后按钮文字变「识别中」并置灰不可再点，停止只能按右边那个方形键（圆环套实心块，两者不相接）。
- **面板紧贴屏幕顶边、上两角是直角**，下两角是连续曲率（squircle）而非圆弧；高度上限为屏幕高度的一半，内容超出就滚动。全界面（含字幕条）的圆角都是连续曲率。

## 打开软件

**双击桌面上的「字幕」快捷方式**（图标是托盘小图标）。启动后不会弹控制台窗口，也不会出现在任务栏：

- 屏幕顶部正中会出现一条几乎全透明的小横条 —— 那就是收起态。把鼠标推到屏幕最上边（横向落在横条范围内），它会变成毛玻璃、箭头可以点；点一下向下滑出面板。鼠标不在最上边时整条是穿透的，不影响全屏软件。
- 托盘区（隐藏的图标栏里）有一个同名图标，左键点它 = 展开/收起，右键有「开始识别 / 暂停识别 / 清空字幕 / 退出」。

**退出**：托盘图标右键 → 退出。关掉面板不等于退出，程序会在托盘里待着。

也可以在终端里跑（效果一样，会占一个命令行窗口）：

```bash
npm start
```

> 快捷方式记的是绝对路径。如果把 `proj_subtitles` 文件夹挪了位置，重新跑一次
> `node_modules\electron\dist\electron.exe scripts\make-shortcut.js "<桌面目录>"` 生成新的即可
> （参数换成你实际的桌面目录）。

## 跑起来（从源码搭一遍）

```bash
npm install            # 含 sherpa-onnx-node（识别用的推理库，会拉预编译二进制，不需要本机编译）
npm run build:native   # 编译 native/audiocap.exe 和 native/screengrab.exe（需要 MSVC + Windows SDK）
npm start
```

`sherpa-onnx-node` 是识别进程（`electron/asr-worker.js`）依赖的推理库，已经在 `dependencies` 里，
`npm install` 会一并装好；它自带各平台的预编译二进制，只支持 CPU 推理。

首次启动如果 `models/` 里没有模型，面板顶部会出现「下载」按钮，点一下从镜像拉（约 240MB）。

然后在面板里：音频来源（默认自动）→ 选翻译语言 → 填 API Key → 点「开始识别」。

## 目录结构

```
native/audiocap.cpp      原生助手：窗口枚举 + 进程级音频捕获 + DWM 圆角
native/screengrab.cpp    原生助手：只抓窗口背后那一小块屏幕（GDI，降到 1/4 分辨率）
electron/main.js         主进程入口：启动、托盘、IPC 通道、把下面三块接起来
electron/panel-window.js 面板窗口：创建、展开收起形变、边缘触发、背景抓屏供给
electron/subtitle-window.js 字幕窗口：定位、样式、自绘玻璃的抓屏供给、淡出
electron/pipeline.js     识别管线：音频捕获 → VAD/识别进程 → 翻译 → 推字幕
electron/asr-worker.js   独立进程跑 VAD + SenseVoice（不阻塞界面）
electron/translate.js    DeepSeek / OpenAI 兼容翻译（含 SSE 流式）
electron/audio.js        窗口枚举 + 进程级音频捕获的封装
electron/config.js       配置持久化（userData/config.json，API Key 走 safeStorage）
electron/constants.js    所有共享数值（尺寸、帧率、模糊上限、VAD 参数…）
electron/flags.js        运行时开关（--demo / SUB_CAPTURABLE / --demo-asr）
electron/models.js       模型定位与下载
electron/glass.js        只负责给窗口设 DWM 圆角（毛玻璃已改自绘）
electron/bgfeed.js       背景快照供给：喂 cfg、起进程、给出帧文件路径
electron/preload-panel.js     面板预加载：暴露 window.api / window.LIMITS
electron/preload-subtitle.js  字幕预加载：暴露 window.sub / window.LIMITS
renderer/common/glass.js      两个页面共用的自绘毛玻璃绘制
renderer/panel           展开面板（音频来源下拉、语言、样式、设置、毛玻璃层）
renderer/subtitle        字幕层（自适应尺寸、穿透/拖动/流式宽度冻结）
scripts/start.js         启动器（清掉 ELECTRON_RUN_AS_NODE 再拉起 Electron）
scripts/demo.js          全部 --demo-* 自检逻辑
scripts/selftest.js      一键自检入口（npm run selftest）
scripts/build-native.js  编译 native/ 下的两个 exe
test/                    需要单独跑的验证脚本（抓音、识别、翻译、流式耗时）
```

## 已知限制

- **DRM 内容抓不到**：Netflix、部分流媒体客户端会在驱动层屏蔽录制，这类窗口只会得到静音。
- **同一程序的所有窗口会一起被抓**：捕获按进程（含子进程）走，浏览器里所有标签页的声音都会进来。
- **面板和字幕条对截图/录屏都是隐身的**：自绘毛玻璃要求窗口不被自己的抓屏拍到（否则会把自己糊进去，
  越糊越糊），所以两个窗口都调了 `setContentProtection(true)`（= WDA_EXCLUDEFROMCAPTURE）。
  副作用是它们不会出现在任何截图和录屏里 —— 用 OBS 录屏时看不到字幕。
  自己要看效果时用 `SUB_CAPTURABLE=1` 启动即可关掉（代价是玻璃背景里会出现自己的重影）。
- **唱歌的识别率受限于本地模型**：SenseVoice 是语音模型，带伴奏的唱歌本来就弱。音乐模式只是把
  切句改碎、让它别把半句歌词混成一段，识别准确率本身不会变。要真正解决得换云端 ASR
  （Whisper small/medium 的中文错误率比 SenseVoice 高 3 倍左右，换过去是降级，不推荐）。
- **自绘毛玻璃有常驻开销**：抓屏进程按 12fps 跑，面板大小的一块区域约占 5% 单核；
  收起态降到 6fps 且区域只有那条小横条，字幕条按 6fps 抓自己的小区域，基本可以忽略。
- **第一次展开会有一次约 100ms 的顿挫**：面板第一次被拉到满尺寸时的窗口/合成开销，
  启动时已经做过一次离屏预热，但消不干净；第二次起都是满 60fps。
- **面板展开时会把焦点从当前程序抢走** —— 看视频时点开面板，视频可能暂停。

## 开发自检

```bash
npm test                        # 翻译层 + 切句规则单测（纯 Node，不需要 Key）
npm run selftest                # 一键跑 8 条界面/管线自检，逐条判定通过与否（约 1 分半）
npm run selftest -- --demo-fade # 只跑其中一条
```

`selftest` 覆盖：字幕淡出、流式宽度冻结、收起态边缘触发、形变帧率、排版审计、
字幕自绘玻璃、设置写入的字段白名单与钳制、识别进程崩溃后重建。
它们跑的就是 `scripts/demo.js` 里对应的 `--demo-*`。

需要真实音频源的几条（要有一个正在出声的程序）：

```bash
node scripts/start.js --demo --demo-asr <pid> --demo-restart
                                              # 抓指定进程音频跑完整链路，中途停止再启动一次
node scripts/start.js --demo --demo-asr <pid> --demo-music
                                              # 音乐模式开关：打印切换前后的 VAD 参数
node test/capture-test.js       # 抓 TTS 进程音频，验证进程级捕获
node test/asr-test.js           # 用抓到的音频跑 VAD + 识别
electron test/stream-test.js    # 用真 Key 量流式翻译的首字与总耗时（对比非流式）
```

外观抓图（都往 `docs/` 写 PNG，生成后自己看）：

```bash
node scripts/start.js --demo --demo-twice     # 连开合三次，对比首次/后续展开的帧间隔
node scripts/start.js --demo --demo-morph     # 收起悬停、展开中、稳定后各抓一张 + 圆角放大 3 倍
node scripts/start.js --demo --demo-shot      # 悬停态、质感滑块 0/满、字号 24/64 的字幕窗口
node scripts/start.js --demo --demo-audit     # 排版审计：哪些元素被裁 + 右上角状态字放大 4 倍
node scripts/start.js --demo --demo-menu      # 打开音频来源下拉并抓图
node scripts/start.js --demo --demo-hover     # 边缘触发（注入假光标坐标，打印 armed/ignore）
node scripts/start.js --demo --demo-subglass  # 字幕条自绘玻璃：默认/糊满/全透明各抓一张
node scripts/start.js --demo --demo-fade      # 淡出：显示 → 静音 4.6s 清空 → 再显示 → 停止立刻清空
node scripts/start.js --demo --demo-stream    # 流式逐字追加：打印每一步的宽高，验证宽度被钉住
node scripts/start.js --demo --demo-worker    # 识别进程：ready 晚到不改状态 / 崩溃后能重建
node scripts/start.js --demo --demo-settings  # 设置写入：越界值被夹住、未知字段被丢掉
node scripts/start.js --demo --demo-quit      # 退出流程：窗口销毁 + 抓屏进程收尾，无残留进程
```

面板相关的实验脚本（都要用 electron 跑）：

```bash
electron scripts/glass-lab.js       # 五种毛玻璃后端在同一背景下的对比图
electron scripts/anim-bench.js      # 四种展开策略的帧间隔 / 卡顿 / CPU 基准
electron test/video-capture-test.js # 验证 GDI 能不能截到硬解视频（自绘方案的前提）
electron test/wda-test.js           # 验证 setContentProtection 能让窗口对抓屏隐身
electron scripts/backdrop-window.js # 铺一张全屏彩色背景，配合看毛玻璃观感
```

`npm run dev -- --demo-menu` 打开音频来源下拉并抓图；`-- --demo-hover` 看收起态悬停效果；
`-- --demo-shot` 会把面板、收起态、悬停态连同字幕字号前后对比一起抓成图放到 `docs/`。
