# 网页 Live2D 看板娘

设置标签键为 `mascot`（位置位于「标签页显示」与「高级配置」之间）。功能默认关闭（`enabled: false`），不解码运行时代码、不创建 WebGL 画布。所有分析页面共用同一个浮动角色实例，默认停靠右下角（`right: 16px, bottom: 16px`），支持鼠标／触屏拖拽和键盘方向键微调，位置随视口夹紧并持久化。[虚拟代理协调器](../../analyzer/webui/mascot/coordinator.ts) · [浮动舞台](../../analyzer/webui/mascot/stage.ts) · [设置面板](../../analyzer/webui/mascot/settings-panel.tsx) · [页面模板](../../analyzer/webui/settings/mascot.html)

## 编译期开关与独立加密分片

`npm run build` 读取 [工程配置](../../config/build-options.json)。当 `mascot.enabled` 为 `"auto"` 时，普通本地环境默认编入 Live2D，GitHub Actions、GitLab CI 和其他设置了 `CI` 的服务器默认关闭。`GITHUB_ACTIONS`、`GITLAB_CI`、`CI` 的空值、0、false、off、no 不触发服务器模式。优先级从高到低是 `--with-mascot` 或 `--no-mascot`、`ANALYSIS_INCLUDE_MASCOT`、配置中的布尔值和自动识别。

**公开版**通过 `npm run build:no-mascot` 显式生成。该命令用无看板娘的网页替换两份 `dist/` 成品，双免密时同步更新公开根首页。Pages 重建时显式关闭看板娘，已登记的含角色版本也不能直接复用。项目的 Apache-2.0 许可不覆盖 [Core](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_cn.html)、[Framework](https://www.live2d.com/eula/live2d-open-software-license-agreement_cn.html) 或用户素材。

**本地启用版**使用自行取得使用权限的 [官方 Web SDK](https://www.live2d.com/en/sdk/download/web/)。本工程不会为公开版从镜像下载 Core。支持外部模型导入的应用应先核实[可扩展性应用程序发行条件](https://www.live2d.com/zh-CHS/sdk/license/expandable/)。目前未确认发行授权，不要将本地启用版、专有 Core 或示例素材上传到 Git、Pages 或下载区。

1. 设置 `LIVE2D_CORE_DIR` 指向已获许可的官方 SDK 的 Core 目录。直接读取并校验其中的 `live2dcubismcore.min.js`，无须复制。也可按 [Core 固定清单](../../third_party/live2d-cubism-core/source.json) 将 06.00.0001 的 `live2dcubismcore.min.js`、`live2dcubismcore.d.ts`、`LICENSE.md`、`RedistributableFiles.txt`、`CHANGELOG.md` 原样放入 `third_party/live2d-cubism-core/distfiles/`。
2. 本地构建在确认 Core 后准备 [Framework 5-r.5](../../third_party/live2d-cubism-web-framework/README.md)。首次使用从 Live2D 官方源取得锁定归档。离线环境可将 `LIVE2D_FRAMEWORK_ARCHIVE` 指向原始 tar.gz，也兼容原有本地归档位置。验证 SHA-256 后缓存在 `out/vendor-cache/source-archives/`，后续可离线复用。仓库和分发包不携带此归档。公开构建无需 SDK 或角色素材。
3. 本地运行 `npm run build` 或显式执行 `npm run build:local-mascot`。打开 `dist/index.html` 或 `dist/autonomous_driving_performance_analysis.html`，两份文件均含相同的看板娘功能，默认不显示角色。`dist/` 受 Git 忽略，根首页不变。含看板娘的构建禁止写入根首页、Pages 或同步到 Century。缺少 SDK 或版本不符时终止。[交付文件与临时测试](../BUILD.md#发布口令与输出文件)
4. 打开本地版的设置，导入有权使用的角色文件夹或 ZIP，选中后启用并应用。没有角色时显示导入提示。删除正在使用的角色时停止渲染，其他模型与设置保留。

本地版先按需加载面板，启用时再加载渲染运行时。`Release.mascot` 使用 `importOnly: true` 和空的模型表，面板和运行时各为独立分片。旧格式缺少模型表或未标记的空表仍判为无效。[构建入口](../../build/build.mjs) · [格式检查](../../components/security/format.ts)

## 内置角色与外部模型库

角色开关、当前模型、显示参数和拖拽位置保存在统一设置仓储的 `mascot` 组。「配置管理」显示它们能保留多久。外部导入的模型资源由模型库管理。[设置缓存](configuration.md#当前缓存位置) · [偏好提交](../../analyzer/webui/mascot/coordinator.ts)

引擎采用官方 Live2D Cubism Web SDK（`5-r.5` + Core `06.00.0001`），完整支持 **Cubism 3 / 4 / 5 / 6（`.model3.json` + `.moc3`）**，不兼容旧版 Cubism 2（`.moc` / `.model.json` / `index.json`，导入时给出明确双语提示并拒绝）。

- **外部导入与本地模型库**：支持拖放或选择本地模型文件夹、纯离线 ZIP 压缩包（基于浏览器原生 `DecompressionStream('deflate-raw')`，支持 UTF-8/GBK/Shift-JIS 文件名，校验路径越界、符号链接和解压上限）以及参考 `live2d-widget` 的 `model_list.json` 多模型合集包。外部模型保存在浏览器本地 IndexedDB（Dexie `adpa-mascot-models-v1`），受限环境下自动降级为当前会话内存存储。[ZIP 解码](../../components/mascot/zip-reader.ts) · [模型包校验](../../components/mascot/model-package.ts) · [本地模型库](../../components/mascot/model-store.ts)

### 模型导入容量与超限处理

打开「设置 → 看板娘」，把一个或多个 `.zip` 或 `.ZIP` 文件拖到设置窗口。看到虚线边框后即可在标题栏、标签导航、正文、空白处或底部操作栏松开。也可在「模型库管理」中用键盘激活「导入 ZIP 压缩包」并多选。拖出窗口、关闭设置或切换标签会收起提示，打开帮助或退出确认框时暂停接收文件。

拖放支持同时选择 ZIP 和模型散文件。请保留 `.model3.json` 引用的 `.moc3`、贴图及其他资源的相对路径。资源分布在多个子目录时请使用「导入模型文件夹」。编辑工程需先导出为运行模型。直接拖入或多选 ZIP 不会改变上次记住的文件夹。

「导入模型文件夹」递归查找普通模型，同时展开选定目录第一层的所有 `.zip` 文件，扩展名不区分大小写。比如选中 `Models/` 时，`Models/A.zip` 和 `Models/B/B.model3.json` 都会加载，`Models/B/C.zip` 会跳过。每个压缩包独立解析清单及相对路径，压缩包中的 ZIP 不会再展开。

| 导入方式 | 单个文件 | 每批累计 | 检查时机 |
| --- | --- | --- | --- |
| 选择或拖入一个或多个 ZIP，可混合拖入散文件 | ZIP 内每项最高 128 MiB，散文件无单项限制 | **整批最高 512 MiB** | 先累加各包声明的解压大小和散文件大小，再逐项解压并核对输出长度。每包最多 2,048 项。 |
| 选择模型文件夹 | 普通文件无单项限制，ZIP 内每项最高 128 MiB | **整批最高 512 MiB** | 累加普通文件的 `File.size` 与各根目录 ZIP 通过预检的条目解压大小。每包最多 2,048 项，ZIP 自身压缩大小不重复计入。 |
| 拖入多个散文件 | 无单独上限 | 最高 512 MiB | 先累加文件大小，通过后再逐个读取。 |

1 MiB 等于 1,048,576 字节。等于上限时允许导入。ZIP 按文件从压缩包中取出后的大小计量，例如贴图按 PNG 文件字节数计算。目录、符号链接和已识别的 macOS 元数据计入 ZIP 条目数，跳过这些条目时不计入解压字节数。其他文件即使未被模型引用也计入预算。空条目的输出长度同样必须与声明一致。[容量常量](../../components/mascot/import-limits.ts) · [ZIP 读取](../../components/mascot/zip-reader.ts) · [文件夹读取](../../components/mascot/model-package.ts)

合计超限会在读取文件内容或解压前拒绝整批，提示触发文件、累计大小及上限。可移除无关文件或按完整模型拆分合集。单个 ZIP 加密、损坏、单项超限或模型格式不兼容时，其他有效来源可以继续导入。直接导入后在当前视窗顶部查看新增、重复、跳过及失败数量，展开「查看未加载的文件」核对文件名和原因。压缩包仅支持 ZIP，遇到 RAR 或 7z 时请先解压。单个贴图过大可先在本地解压，再选择模型目录。合计预检早于内容去重，重复副本也占用本次导入预算。模型库占用、浏览器可用存储和 WebGL 纹理内存另计。

导入期间两个导入按钮暂时禁用，重复拖放不会再启动任务。面板与舞台按需共用同一会话仓储。导入批次在一个 IndexedDB 事务内提交，内存模式先准备全批数据再复核授权。超限时保留原模型库。网页或设置到期会取消解析或中止事务，重新认证后可重试。导入成功后查看外部角色列表，选中模型并开启「启用网页 Live2D 看板娘」，点击「应用并保存」查看角色。[仓储与提交](../../components/mascot/model-store.ts) · [解析与事务回归](../../analyzer/test/browser/mascot.mjs)

### 记住文件夹与刷新同步

1. 点击「导入模型文件夹」，在系统选择器中允许只读访问。至少一个模型通过校验且事务成功后，网页立即记住最近一次选择的目录。全部失败、取消选择和单独导入 ZIP 均不替换上次目录。
2. 选中角色并开启看板娘，应用并保存。下次刷新或重新打开时先显示缓存角色，再检查网页、设置和目录读取权限。均有效时自动扫描一次，关闭看板娘时不自动扫描。扫描结果按新增、更新、重复、跳过和失败分别计数。
3. 点击「重新加载」手动检查文件变化。浏览器要求确认时点击「重新授权」。目录移动、删除或权限不可用时保留模型库，可重选目录。仅支持普通文件夹选择的环境可手动导入，无法在刷新后自动读取磁盘。IndexedDB 不可用时模型和目录仅在当前页面有效。
4. 点击「忘记文件夹」停止自动加载并移除网页保存的目录记录，已导入的模型和磁盘文件保持不变。仅删除角色或清空模型库会保留目录。删除当前角色会同时关闭看板娘，之后可手动重新加载，或在再次启用后的下次刷新补齐磁盘上仍存在的模型。

目录句柄和统计保存在当前浏览器的 `adpa-mascot-models-v1` 数据库中，Dexie 结构版本 2 新增 `state` 表，沿用原有模型及资源表。目录句柄不写入可导出的配置。读取权限由浏览器管理，自动扫描不发起授权弹窗。[文件夹读取](../../components/mascot/model-directory.ts) · [模型库](../../components/mascot/model-store.ts)

同一目录以 ZIP 相对路径和清单路径区分来源。按清单与引用资源的相对路径和内容计算 SHA-256 摘要，旧记录按需补算。相同内容只显示一次，来源内容分化后分开保存。同一来源更新时复用模型标识和自定义名称，当前角色更新后重新加载资源，磁盘移除的模型保留缓存。其他标签页先提交的修改会使旧扫描失效，此时请重新加载。[内容合并](../../components/mascot/model-merge.ts) · [目录恢复回归](../../analyzer/test/browser/mascot-directory.mjs)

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
