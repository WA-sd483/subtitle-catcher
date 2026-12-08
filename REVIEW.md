# 字幕（Subtitle Catcher）项目评审与改进方案

- 评审日期：2026-12-08
- 评审范围：`electron/`、`renderer/`、`native/`、`scripts/`、`test/`、`README.md`、`package.json`（全部读过一遍，未运行应用本身）
- 行号以评审当天的文件内容为准，后续改动后可能偏移

## 一、总体结论

| 维度 | 完成度 | 说明 |
|---|---|---|
| 核心功能链路 | 高 | 抓取指定进程音频 → 断句识别（含 1.2 秒一次的临时字幕）→ 流式翻译 → 字幕显示与淡出，每一环都有实测记录 |
| 界面与交互 | 高 | 面板、托盘、桌面快捷方式、自绘毛玻璃、展开动画、模型下载都已完成 |
| 工程化（可复现、可测试、可分发） | 低 | 依赖未声明、无版本管理、无一键测试、无打包配置 |
| 尚未实现的功能 | — | 打包安装包、开机自启、全局快捷键、字幕导出（后三项在开发记录中标注为第一版不做） |

实际运行过的验证只有一个：`node test/translate-test.js`（本地假接口，不需要真 Key）。500 重试、同语种跳过、缺 Key 提示三项均通过。其余测试需要启动应用或真实进程，本次未运行。

## 二、需要修的问题（会出错）

### 2.1 依赖没有声明（最优先）

- **现象**：`electron/asr-worker.js` 第 4 行 `require('sherpa-onnx-node')`，但 `package.json` 和 `package-lock.json` 里都没有这个包，README 也从未提到它。
- **原因**：本机 `node_modules/sherpa-onnx-node`（2.0.3）是当时单独装进去的，没有写进依赖清单。
- **后果**：换一台机器按 README 执行 `npm install`，装不上这个包，识别进程启动时会报「找不到模块」，整个识别功能不可用。
- **修法**：执行 `npm install sherpa-onnx-node`（会同时写入 `package.json` 和 lock 文件），在 README「跑起来」一节补上这一步。

### 2.2 状态可能误显示「正在识别」

- **位置**：`electron/main.js` 第 641–644 行，`onWorkerMessage` 中收到 `ready` 时。
- **现象**：识别进程一加载完模型，就把状态设为 `listening`，不检查录音是否还在进行。
- **触发场景**：
  1. 点「开始识别」后，音频捕获 4 秒超时，状态变为 `error`；
  2. 模型随后加载完成，回包 `ready`；
  3. 状态被改成「正在识别」，但此时并没有在录音。
  用户已点「停止」之后模型才加载完，也会出现同样的问题。
- **修法**：收到 `ready` 时只在当前状态为 `starting`（或录音仍在运行）时才切到 `listening`，否则只记下「模型已就绪」。

### 2.3 识别进程崩溃后无法恢复

- **位置**：`electron/main.js` 第 631–637 行（`worker.on('exit')`）与第 889–896 行（`startPipeline` 中向识别进程发 `init`）。
- **现象**：
  - 进程退出后只把 `workerReady` 置为 false，`worker` 变量没有置空；
  - 没有监听进程的 `error` 事件。
- **后果**：进程崩溃后再点「开始识别」，代码判断 `worker` 非空就不会重新创建，而是向已退出的进程发消息，这一步可能抛出未捕获的错误。
- **修法**：`exit` 回调里把 `worker` 置为 `null`；补一个 `error` 监听；`startPipeline` 里对发消息的调用加 `try/catch`，失败则重建进程。

## 三、可以改进的地方

### 3.1 `electron/main.js` 过大

- 共 1717 行，其中第 1265–1703 行约 440 行是 `--demo-*` 自检代码（`--demo-twice`、`--demo-morph`、`--demo-menu`、`--demo-shot`、`--demo-audit`、`--demo-fade`、`--demo-stream`、`--demo-music`、`--demo-subglass` 等），和正常启动流程混在同一个回调里。

### 3.2 死代码

| 位置 | 内容 | 状态 |
|---|---|---|
| `electron/main.js` 第 73–85 行 | `applyGlass`、`removeGlass` | 没有任何调用 |
| `electron/glass.js` | `setGlass`、`setGlassRaw`、`clearGlass` | 只有 `scripts/glass-lab.js`（实验脚本）在用，主程序只用 `setRound` |
| `native/audiocap.cpp` 第 74–174 行 | `ApplyGlass`、`Serve` 中的 `glass` / `off` 命令 | 调用未公开系统接口的毛玻璃代码，约 100 行，已无主程序调用 |
| `electron/main.js` 与 `preload-panel.js` | `ui:test-translate`、`ui:quit`、`ui:hide-subtitle`、`sub:moved`、`sub:want-open-panel`、`ui:expanded` | 6 个通信通道没有对应的调用方 |
| `renderer/panel/panel.js` 第 355–364 行 | `flash()` | 「测试翻译」那行输出删掉后就没再用过 |
| `renderer/panel/index.html` 第 15 行 | `<img id="bgsrc" hidden />` | 实际用的是脚本里 `new Image()` 创建的对象 |
| `renderer/panel/panel.css` | `.testout`、`.row-inline`、`.src-sub`、`.hint` | 页面里没有对应元素 |
| `electron/main.js` 第 621 行 | `droppedWhileBusy` | 只声明、从未使用 |
| `electron/asr-worker.js` 第 119–121 行 | `emotion`、`event`、`decodeMs` | 每次都发，但主进程不使用（`decodeMs` 固定为 0） |

### 3.3 重复代码

- `renderer/panel/panel.js` 第 36–113 行与 `renderer/subtitle/subtitle.js` 第 13–84 行的毛玻璃绘制逻辑（`paintFrame`、`loadFrame`、`startFrames`/`startBgFrames`、`stopFrames`/`stopBgFrames`、`applyGlassVars`）几乎逐行相同，两边的取值范围、默认值也是各写一份。

### 3.4 注释与文档过期

- `electron/main.js` 第 29 行：写着模糊 10px、白度 10%「不开放调节」，实际已有两个可调滑块。
- `electron/main.js` 第 70–71 行：写着「只有字幕条还在用系统亚克力」，实际字幕条也已改成自绘。
- `electron/main.js` 第 191 行、第 271 行：仍提到收起态 30px、展开前宽度 212，实际分别是 38 和 468。
- `README.md`「目录结构」一节缺少 `electron/config.js`、`electron/preload-panel.js`、`electron/preload-subtitle.js`、`scripts/`、`test/`。
- `README.md`「跑起来」一节缺少 `sherpa-onnx-node` 的安装说明（见 2.1）。

### 3.5 目录里的杂物

| 位置 | 内容 | 建议 |
|---|---|---|
| `docs/` | 34 张截图，共 4.4MB，README 只引用 `screenshot-subtitle.png` 一张 | 只保留被引用的，其余是自检输出，加入忽略规则 |
| `native/obj/` | 编译中间文件，另有一个旧布局遗留的 `native/obj/audiocap.obj` | 删除，加入忽略规则 |
| `test/shot.log` | 一份旧的报错日志 | 删除 |
| `.gitignore` | 没有忽略 `native/obj/`、`native/*.exe` | 补上 |

### 3.6 测试无法一条命令运行

- `package.json` 没有 `test` 脚本。
- `test/` 下的 7 个脚本都要手动运行，其中 5 个需要 Electron 环境、TTS 进程或真实 Key。
- 目前真正能自动验证的只有 `test/translate-test.js`。

### 3.7 较小的隐患

- **设置写入没有字段白名单**：`ui:set-setting`（`electron/main.js` 第 1082 行）把界面传来的任意字段直接合并进配置，也没有对数值做范围检查。
- **多显示器下字幕定位不一致**：`positionSubtitle`（第 493 行起）按主显示器计算，拖动结束时的保存（第 471 行起）按最近的显示器计算，多屏且分辨率或缩放不同时字幕位置可能偏移。
- **按句号切句过于简单**：`splitSentences`（第 710 行）在每个 `.` 处切分，会切断缩写（如 `Dr.`）和小数（如 `3.5`）。
- **托盘图标尺寸写死为 16×16**：没有按屏幕缩放比例调整，高分屏上会模糊。

## 四、改进方案：改动一半代码且不影响功能

原则是「先建保护，再搬和删，最后才动结构」。每一步单独提交，每一步做完都跑一遍自检，确认行为没变再进行下一步。

| 步骤 | 内容 | 风险 |
|---|---|---|
| 1. 建立版本管理和自检入口 | 目录目前不是 Git 仓库，先初始化并提交当前状态作为基线；把现有的 `--demo-*` 自检和 `test/translate-test.js` 整理成一条命令（如 `npm run selftest`、`npm test`），作为后续每一步的回归检查 | 低 |
| 2. 搬出自检代码 | 把 `main.js` 中约 440 行 `--demo-*` 代码移到 `scripts/` 下，主进程只保留一个入口；`main.js` 预计可减到 300 行左右 | 低 |
| 3. 拆分 `main.js` | 按职责拆成三块：识别流程（音频捕获、识别进程、翻译与字幕调度）、面板窗口（创建、展开收起、边缘触发）、字幕窗口（定位、样式、淡出）；主进程只负责启动、托盘和通信入口 | 中 |
| 4. 删除死代码、更正注释和文档 | 按 3.2 的清单逐项删除；按 3.4 更正过期注释与 README | 低 |
| 5. 合并重复的毛玻璃逻辑 | 从 `panel.js` 和 `subtitle.js` 中抽出一份共用脚本（如 `renderer/common/glass.js`），两个页面引用同一份 | 低 |
| 6. 集中常量 | 把散落的数值（VAD 两套参数、临时字幕间隔 1200ms、字幕淡出 4000ms、面板宽度 468、收起高度 38 等）收拢到一处，避免修改时漏改 | 低 |
| 7. 清理杂物 | 删除编译中间文件和旧日志，精简 `docs/`，补充忽略规则 | 低 |

按手写代码行数估算，以上步骤合计会改动大约一半代码，其中第 2、4、5 步风险最低，可以先做。

## 五、实施顺序建议

1. **先修第二节的三项**。它们会改变行为，属于修复而不是重构，建议单独提交，不与重构混在一起。
2. **再做第四节第 1 步**，有了基线和自检命令之后再动结构。
3. **按第 2 → 4 → 5 → 6 → 7 → 3 的顺序重构**，把风险最高的拆分 `main.js` 放在最后。
4. 第三节里 3.7 的几项隐患可以穿插处理，也可以留到重构完成之后。
