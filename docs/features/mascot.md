# 网页 Live2D 看板娘

设置标签键为 `mascot`（位置位于「标签页显示」与「高级配置」之间）。功能默认关闭（`enabled: false`），不解码运行时代码、不创建 WebGL 画布。所有分析页面共用同一个浮动角色实例，默认停靠右下角（`right: 16px, bottom: 16px`），支持鼠标／触屏拖拽和键盘方向键微调，位置随视口夹紧并持久化。[虚拟代理协调器](../../analyzer/webui/mascot/coordinator.ts) · [浮动舞台](../../analyzer/webui/mascot/stage.ts) · [设置面板](../../analyzer/webui/mascot/settings-panel.tsx) · [页面模板](../../analyzer/webui/settings/mascot.html)

## 编译期开关与独立加密分片

`npm run build` 读取 [工程配置](../../config/build-options.json)。当 `mascot.enabled` 为 `"auto"` 时，普通本地环境默认编入 Live2D，GitHub Actions、GitLab CI 和其他设置了 `CI` 的服务器默认关闭。`GITHUB_ACTIONS`、`GITLAB_CI`、`CI` 的空值、0、false、off、no 不触发服务器模式。优先级从高到低是 `--with-mascot` 或 `--no-mascot`、`ANALYSIS_INCLUDE_MASCOT`、配置中的布尔值和自动识别。

**公开版**通过 `npm run build:no-mascot` 显式生成。根首页、dist 与 Pages 不附带 Cubism 运行时和示例角色。Pages 重建时显式关闭看板娘，已登记的含角色版本也不能直接复用。项目的 Apache-2.0 许可不覆盖 [Core](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_cn.html)、[Framework](https://www.live2d.com/eula/live2d-open-software-license-agreement_cn.html) 或用户素材。

**本地启用版**使用自行取得使用权限的 [官方 Web SDK](https://www.live2d.com/en/sdk/download/web/)。本工程不会为公开版从镜像下载 Core。支持外部模型导入的应用应先核实[可扩展性应用程序发行条件](https://www.live2d.com/zh-CHS/sdk/license/expandable/)。目前未确认发行授权，不要将本地启用版、专有 Core 或示例素材上传到 Git、Pages 或下载区。

1. 设置 `LIVE2D_CORE_DIR` 指向已获许可的官方 SDK 的 Core 目录。直接读取并校验其中的 `live2dcubismcore.min.js`，无须复制。也可按 [Core 固定清单](../../third_party/live2d-cubism-core/source.json) 将 06.00.0001 的 `live2dcubismcore.min.js`、`live2dcubismcore.d.ts`、`LICENSE.md`、`RedistributableFiles.txt`、`CHANGELOG.md` 原样放入 `third_party/live2d-cubism-core/distfiles/`。
2. 本地构建在确认 Core 后准备 [Framework 5-r.5](../../third_party/live2d-cubism-web-framework/README.md)。首次使用从 Live2D 官方源取得锁定归档。离线环境可将 `LIVE2D_FRAMEWORK_ARCHIVE` 指向原始 tar.gz，也兼容原有本地归档位置。验证 SHA-256 后缓存在 `out/vendor-cache/source-archives/`，后续可离线复用。仓库和分发包不携带此归档。公开构建无需 SDK 或角色素材。
3. 本地运行 `npm run build` 或显式执行 `npm run build:local-mascot`。产物位于 `out/local-mascot/autonomous_driving_performance_analysis.html`。该目录受 Git 忽略，不覆盖公开首页。缺少 SDK、版本不符或指定公开输出目录时终止。原 `--with-mascot` 和 `ANALYSIS_INCLUDE_MASCOT=1` 也受此限制。
4. 打开本地版的设置，导入有权使用的角色文件夹或 ZIP，选中后启用并应用。没有角色时显示导入提示。删除正在使用的角色时停止渲染，其他模型与设置保留。

本地版先按需加载面板，启用时再加载渲染运行时。`Release.mascot` 使用 `importOnly: true` 和空的模型表，面板和运行时各为独立分片。旧格式缺少模型表或未标记的空表仍判为无效。[构建入口](../../build/build.mjs) · [格式检查](../../components/security/format.ts)

## 内置角色与外部模型库

角色开关、当前模型、显示参数和拖拽位置保存在统一设置仓储的 `mascot` 组。「配置管理」显示它们能保留多久。外部导入的模型资源由模型库管理。[设置缓存](configuration.md#当前缓存位置) · [偏好提交](../../analyzer/webui/mascot/coordinator.ts)

引擎采用官方 Live2D Cubism Web SDK（`5-r.5` + Core `06.00.0001`），完整支持 **Cubism 3 / 4 / 5 / 6（`.model3.json` + `.moc3`）**，不兼容旧版 Cubism 2（`.moc` / `.model.json` / `index.json`，导入时给出明确双语提示并拒绝）。

- **外部导入与本地模型库**：支持拖放或选择本地模型文件夹、纯离线 ZIP 压缩包（基于浏览器原生 `DecompressionStream('deflate-raw')`，支持 UTF-8/GBK/Shift-JIS 文件名，校验路径越界、符号链接和解压上限）以及参考 `live2d-widget` 的 `model_list.json` 多模型合集包。外部模型保存在浏览器本地 IndexedDB（Dexie `adpa-mascot-models-v1`），受限环境下自动降级为当前会话内存存储。[ZIP 解码](../../components/mascot/zip-reader.ts) · [模型包校验](../../components/mascot/model-package.ts) · [本地模型库](../../components/mascot/model-store.ts)

面板与舞台按需共用同一会话仓储。ZIP 文件按区段读取目录与载荷，字节数组入口使用同一校验。最多 2,048 项，每项实际输出最多 32 MiB，累计最多 128 MiB，空条目的声明长度也必须吻合。导入批次在一个 IndexedDB 事务内提交，内存模式先准备全批数据再复核授权。网页或设置到期会取消解析或中止事务，重新认证后可重试。[仓储与提交](../../components/mascot/model-store.ts) · [解析与事务回归](../../analyzer/test/browser/mascot.mjs)

## 差异化待机动画策略

渲染适配器采用策略模式区分两类来源的待机表现：[待机策略](../../components/mascot/idle-strategy.ts) · [Cubism 适配器](../../components/mascot/cubism-web-adapter.ts)

- **旧版内置角色的兼容策略（`NativeBreathBlinkStrategy`）**：不打包 `.motion3.json` / `.wav`，严格依据每个 `.moc3` 的实际参数表驱动自身呼吸与眨眼参数，兼容标准驼峰（`ParamBreath` / `ParamEyeLOpen`）、`Wanko` 的大写下划线（`PARAM_BREATH` / `PARAM_EYE_L_OPEN`）以及不含 `ParamBreath` 的 `Rice`（驱动其现有姿态与眨眼参数）。
- **外部导入模型（`MotionFirstIdleStrategy`）**：优先循环播放模型自带的待机动作组（优先匹配 `Idle` 或用户在设置中为该模型指定的动作组）；当导入模型无待机动作组或用户关闭优先选项时，自动回退至模型自身的呼吸与眨眼参数。

## 生命周期状态机、暂停与资源释放

生命周期由 XState v5 状态机驱动，符合 OMG UML 状态机语义：[状态机实现](../../components/mascot/lifecycle.ts)

```mermaid
stateDiagram-v2
  [*] --> unloaded
  unloaded --> settingsOnly : OPEN_SETTINGS
  unloaded --> loadingRuntime : ENABLE
  settingsOnly --> loadingRuntime : ENABLE
  loadingRuntime --> running : RUNTIME_READY
  loadingRuntime --> disposing : DISABLE / RUNTIME_FAILED
  running --> paused : PAUSE(background | locked | contextLost)
  paused --> running : RESUME(pauseReasons.size == 0)
  running --> loadingRuntime : SWITCH_MODEL
  paused --> loadingRuntime : SWITCH_MODEL
  running --> disposing : DISABLE
  paused --> disposing : DISABLE
  disposing --> settingsOnly : DISPOSED
```

- **后台与锁屏暂停**：监听 `visibilitychange`、`pagehide`、`freeze`、`window.centuryAccess.onLock('page')` 与 `webglcontextlost`。多个暂停原因独立计数，仅当全部原因解除后才恢复 `requestAnimationFrame` 并重置帧时间基准（防止 `dt` 跳变）；网页锁屏期间同步隐藏 `#mascotStage` 并在解锁后恢复。
- **关闭即彻底释放**：在设置中关闭开关或点击角色悬浮工具栏关闭按钮后，取消 `requestAnimationFrame`、卸载全部指针与键盘事件、销毁模型与全部 WebGL 纹理／缓冲／着色器、调用 `WEBGL_lose_context.loseContext()` 主动回收 GPU 上下文、移除 `<canvas>` 并隐藏 `#mascotStage`。

复核可执行单元测试（配置归一化、ZIP 安全边界、模型解析与 Cubism 2 拒绝、两类待机策略、生命周期状态机、编译开关、加密分片）及双模式离线浏览器回归（自备角色本地版与公开版）。[看板娘单测](../../components/mascot/mascot.test.ts) · [编译开关单测](../../build/build-config.test.ts) · [加密分片单测](../../components/security/security.test.ts) · [离线浏览器回归](../../analyzer/test/browser/mascot.mjs) · [功能索引](README.md)

公开环境的单元测试使用合成清单。`npm run test:mascot` 需先构建本地版，并由测试者在 `MASCOT_TEST_RESOURCES` 指定具备使用权限的测试素材目录（含 Mark 子目录）。浏览器回归可通过 `MASCOT_EXCLUDED_HTML` 指定精简成品，通过 `MASCOT_LOCKED_HTML` 和 `MASCOT_TEST_SETTINGS_PASSWORD` 指定启用设置口令的临时成品。口令用例在正常文件读取和真实 IndexedDB 事务中分别推进测试时钟，检查撤销、库内计数及再次导入。
