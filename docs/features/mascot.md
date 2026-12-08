# 网页 Live2D 看板娘

设置标签键为 `mascot`（位置位于「标签页显示」与「高级配置」之间）。功能默认关闭（`enabled: false`），不解码运行时代码、不创建 WebGL 画布。所有十二个分析页面共用同一个浮动角色实例，默认停靠右下角（`right: 16px, bottom: 16px`），支持鼠标／触屏拖拽和键盘方向键微调，位置随视口夹紧并持久化。[虚拟代理协调器](../../analyzer/webui/mascot/coordinator.ts) · [浮动舞台](../../analyzer/webui/mascot/stage.ts) · [设置面板](../../analyzer/webui/mascot/settings-panel.tsx) · [页面模板](../../analyzer/webui/settings/mascot.html)

## 编译期开关与独立加密分片

看板娘面板、运行时及内置模型分片共用当前网页选定的解密实现和各自的附加认证数据。普通 HTTP 可使用内置 JavaScript 解密，页面锁定时释放内容密钥。[解锁与授权](access.md)

构建配置默认打包看板娘，也可在编译期完全剔除。优先级依次为命令行参数（`--no-mascot` / `--with-mascot`）、环境变量 `ANALYSIS_INCLUDE_MASCOT`（`0|1|false|true`）和 [构建配置文件](../../config/build-options.json)（`mascot.enabled` 默认 `true`）。选择不打包时，构建不嵌入 Live2D SDK、内置模型、独立脚本 CSP 哈希与许可文本，设置恢复为 7 个标签页，成品保持约 13.4 MB；在 `--no-mascot` 成品中导入带 `mascot` 字段的 v1 配置 JSON 时可安全忽略该字段。[编译选项解析](../../build/build-config.mjs) · [资源插件](../../build/mascot-assets.mjs) · [构建封装](../../build/protect-build.mjs)

开启打包时，看板娘相关载荷不放进主业务包，而是以独立 AES-256-GCM + XZ/LZMA2 6 级分片保存在 `Release.mascot` 中，每个分片使用独立槽位 AAD（`panel`、`runtime`、`model:<id>`）并共用页面认证后的内容密钥：

- **默认关闭冷启动**：仅常驻轻量的 `MascotHostCoordinator`，零解密、零解压、零 WebGL 上下文。
- **阶段 1（关闭态打开「设置 → 看板娘」）**：按需解密并执行 `entry/mascot-panel` 与内置角色元数据目录，可浏览、导入、重命名、查看详情和删除外部模型，仍不创建 `<canvas>` 或 WebGL。
- **阶段 2（应用并开启开关）**：按需解密并执行 `entry/mascot-runtime`（含官方 Live2D Cubism Web Framework `5-r.5` 与 Cubism Core `06.00.0001`，全部 13 份官方 WebGL 着色器内联）及**当前唯一激活内置角色**的独立分片，随后创建 WebGL 画布并启动渲染循环。[安全格式](../../components/security/format.ts) · [载荷编解码](../../components/security/release-payload.ts) · [认证门控](../../analyzer/app/gate.ts)

## 内置角色与外部模型库

角色开关、当前模型、显示参数和拖拽位置保存在统一设置仓储的 `mascot` 组。「配置管理」显示它们能保留多久。外部导入的模型资源由模型库管理。[设置缓存](configuration.md#当前缓存位置) · [偏好提交](../../analyzer/webui/mascot/coordinator.ts)

引擎采用官方 Live2D Cubism Web SDK（`5-r.5` + Core `06.00.0001`），完整支持 **Cubism 3 / 4 / 5 / 6（`.model3.json` + `.moc3`）**，不兼容旧版 Cubism 2（`.moc` / `.model.json` / `index.json`，导入时给出明确双语提示并拒绝）。

- **8 个官方内置角色**：随构建归档 `Live2D/CubismWebSamples@5-r.5` 的全部 8 个官方角色（`Hiyori` 默认、`Haru`、`Mao`、`Mark`、`Natori`、`Ren`（moc3 v6）、`Rice`、`Wanko`），分别按独立分片按需解密。
- **外部导入与本地模型库**：支持拖放或选择本地模型文件夹、纯离线 ZIP 压缩包（基于浏览器原生 `DecompressionStream('deflate-raw')`，支持 UTF-8/GBK/Shift-JIS 文件名，校验路径越界、符号链接和解压上限）以及参考 `live2d-widget` 的 `model_list.json` 多模型合集包。外部模型保存在浏览器本地 IndexedDB（Dexie `adpa-mascot-models-v1`），受限环境下自动降级为当前会话内存存储。[ZIP 解码](../../components/mascot/zip-reader.ts) · [模型包校验](../../components/mascot/model-package.ts) · [本地模型库](../../components/mascot/model-store.ts)

面板与舞台按需共用同一会话仓储。ZIP 文件按区段读取目录与载荷，字节数组入口使用同一校验。最多 2,048 项，每项实际输出最多 32 MiB，累计最多 128 MiB，空条目的声明长度也必须吻合。导入批次在一个 IndexedDB 事务内提交，内存模式先准备全批数据再复核授权。网页或设置到期会取消解析或中止事务，重新认证后可重试。[仓储与提交](../../components/mascot/model-store.ts) · [解析与事务回归](../../analyzer/test/browser/mascot.mjs)

## 差异化待机动画策略

渲染适配器采用策略模式区分两类来源的待机表现：[待机策略](../../components/mascot/idle-strategy.ts) · [Cubism 适配器](../../components/mascot/cubism-web-adapter.ts)

- **内置角色（`NativeBreathBlinkStrategy`）**：不打包 `.motion3.json` / `.wav`，严格依据每个 `.moc3` 的实际参数表驱动自身呼吸与眨眼参数，兼容标准驼峰（`ParamBreath` / `ParamEyeLOpen`）、`Wanko` 的大写下划线（`PARAM_BREATH` / `PARAM_EYE_L_OPEN`）以及不含 `ParamBreath` 的 `Rice`（驱动其现有姿态与眨眼参数）。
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

复核可执行单元测试（配置归一化、ZIP 安全边界、模型解析与 Cubism 2 拒绝、两类待机策略、生命周期状态机、编译开关、加密分片）及双模式离线浏览器回归（默认含 8 角色成品与 `--no-mascot` 成品）。[看板娘单测](../../components/mascot/mascot.test.ts) · [编译开关单测](../../build/build-config.test.ts) · [加密分片单测](../../components/security/security.test.ts) · [离线浏览器回归](../../analyzer/test/browser/mascot.mjs) · [功能索引](README.md)

浏览器回归可通过 `MASCOT_EXCLUDED_HTML` 指定精简成品，通过 `MASCOT_LOCKED_HTML` 和 `MASCOT_TEST_SETTINGS_PASSWORD` 指定启用设置口令的临时成品。口令用例在正常文件读取和真实 IndexedDB 事务中分别推进测试时钟，检查撤销、库内计数及再次导入。
