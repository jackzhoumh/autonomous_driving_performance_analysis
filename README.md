# 自动驾驶性能分析

开发约束、功能口径与变更验收要求见本地指南 `docs/AGENTS.md`。

按功能分析或维护时，可从界面名称、v1 标签键或问题关键词找到对应的 Markdown 文件。每页给出数据来源、处理规则、源码入口和回归用例。[功能设计索引](docs/features/README.md)

使用桌面 Chrome 或 Edge 打开根目录或 `dist/` 的离线成品。单个文件内嵌访问控制、加密的分析界面、录包解码器、Worker、诊断字典与 ACADO WebAssembly。英文界面标题为 **Autonomous Driving Performance Analysis**。本版网页和设置均免密，启动自检通过后直接进入工作区。可从本地文件、HTTPS 或普通局域网 HTTP 打开。默认优先使用浏览器原生 Web Crypto，缺少所需能力时自动使用 HTML 内置的 JavaScript 密码库。[index.html](index.html) · [dist/index.html](dist/index.html) · [项目同名 HTML](dist/autonomous_driving_performance_analysis.html)

页头、设置、数据转换和全屏图表的「帮助」可直接查看当前任务的操作说明。在搜索框输入中英文曲线名、逻辑键或字段路径，例如 `station_error`，即可定位信号定义和计算方法。帮助随正式 HTML 离线发布。[帮助入口与操作](docs/features/help.md)

如果页面一直显示「正在打开网页…」，可展开「无法打开？」。在腾讯文档小程序中，请单独导入 `index.html`，再从文件列表直接打开该附件，或下载后用系统浏览器打开。看到可操作的「添加录包」后即可导入录包。[启动进度与故障处理](docs/features/access.md#启动进度与故障处理)

## 静态站点托管

GitHub Pages 和 GitLab Pages 默认复用根目录的双免密 `index.html`。流水线核对登记的构建输入 SHA-256 和 HTML SHA-512，通过后原样发布。成品或清单缺失、过期或校验失败时，流水线通过常规构建生成 `out/pages/index.html`，启用普通网页的 `full` 校验。录包仍在访问者的浏览器内处理。[发布清单](deploy/pages/manifest.json) · [发布准备脚本](tools/pages/release.mjs)

- **GitHub Pages**　在仓库的「Settings → Pages」中将发布来源设为「GitHub Actions」。推送到默认分支 `main` 后自动发布，也可在「Actions → Deploy GitHub Pages」选择 `main` 手动运行。站点地址显示在 `github-pages` 部署环境。PR 独立校验依赖锁、类型和发布相关测试。[发布工作流](.github/workflows/pages.yml) · [PR 检查](.github/workflows/validate.yml)
- **GitLab Pages**　在项目启用 Pages，并绑定可运行 Ubuntu 24.04 镜像的 Linux x86-64 Runner。默认分支推送后自动发布，也可在「Build → Pipelines」选择默认分支运行流水线，随后从「Deploy → Pages」打开站点。自管实例需 GitLab 17.10 或以上版本。[流水线](.gitlab-ci.yml)

要复用本机构建的成品，先用普通浏览器打开它并验证能进入工作区，再将对应构建输入加入 Git 暂存区。执行下列命令登记根目录 `index.html`，随后一并提交该 HTML 和发布清单。

```sh
node --import tsx tools/pages/release.mjs register
node tools/pages/release.mjs prepare
```

`prepare` 可以在本地预演。`out/pages/` 仅包含发布首页，可直接作为静态站点根目录。用对应流水线日志中的 SHA-512 核对站点下载的文件。仅更新根 README、`docs/` 或流水线配置时，匹配的成品可继续复用。

托管版本的访问范围由各平台 Pages 设置控制。通过 GitHub Actions Secrets 或 GitLab CI/CD Variables 配置 `CONTROL_ANALYSIS_PAGE_PASSWORD` 和 `CONTROL_ANALYSIS_SETTINGS_PASSWORD`。任一口令非空时，流水线按本次提供的口令生成待部署文件。[口令与文件校验](docs/features/access.md)

## 可复用的 Ant Design 网页模板

双击[录包清单模板](docs/examples/antd/index.html)即可离线使用。页面用六条示例数据演示格式筛选、搜索、详情抽屉和筛选结果 JSON 下载，可切换中英文及明暗主题。

- **换数据**　复制成品 HTML，用文本编辑器修改开头 `id="recordings"` 的 JSON，保存后刷新即可。用相对文件路径 `file` 区分每一行。`duration_s` 的单位是秒，`null` 显示「未记录」，`0` 显示为零。
- **改页面**　在 React 源码的 `labels` 中改文案，在 `Catalog` 的 `columns` 中改表格列。在工程根目录执行 `node build/antd-template.mjs`，即可用锁定的本地依赖重新生成示例。构建会从 HTML 母版读取数据与样式。[React 源码](docs/examples/antd/workbench.tsx) · [HTML 母版](docs/examples/antd/template.html) · [Ant Design 组件目录](https://ant.design/components/overview/)

## 源码目录与参考

界面开发使用 React 和 [Ant Design](https://github.com/ant-design/ant-design)。通用界面优先复用官方组件。专业曲线、主时间轴事件层与 UML 图的选型和验收约定见本地指南 `docs/AGENTS.md`。所有运行资源在构建时归档，录包始终在本机处理。

本工程的实体目录采用 Chromium 的产品层、独立组件、基础层和第三方源码划分。DeepSeek Harness 补充领域分组和原生实现的组织方式。[Chromium](https://github.com/chromium/chromium) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) · [工程架构与构建目标](docs/ARCHITECTURE.md)

| 目录 | 用途 |
| --- | --- |
| `analyzer/app/`、`analyzer/session/`、`analyzer/workers/` | 发布入口、数据集和单周期编排、分析与转换及日志 Worker |
| `analyzer/webui/` | 十二个分析页、八个设置页（含可选看板娘页）、主时间轴、转换、日志与看板娘浮窗 |
| `components/` | 录包、转换、九个分析域、日志、看板娘及安全组件，原生桥接归属 MPC 和日志组件 |
| `base/`、`ui/` | 基础算法、双语词条、CSV 编码以及共用绘图和交互 |
| `third_party/` | 按版本归档的外部库、工具链、安装制品、许可证和独立构建记录 |
| `build/`、`buildtools/`、`tools/` | 单目标与整编、宿主自举、依赖维护、字典生成和代码审查 |
| `testing/`、`analyzer/test/`、`docs/` | 夹具与测试框架、浏览器和实包回归、开发约束与交付验收 |

工程采用 Google 语言风格、OMG UML 和适用的软件设计模式。代码审查覆盖源码、依赖、工具链及生成物，按目标检查编码规则和系统过程证据。每次变更同步维护本 README、本地开发指南与对应验收记录。[审查标准及发布机构原始链接](tools/review/standards.json)

## Ant Design 工作区与模型登记

正式离线工具默认铺满浏览器可用宽度。页头、录包拖放区、时间轴和工作区左右贴边，超宽屏也使用整行。卡片与按钮保留内部间距。桌面采用左侧标签。全宽时间轴下方，左栏切换十二个分析页，右侧「本页快速跳转」定位当前页的图表。设置弹窗有自己的左栏，各设置页共用固定标题和操作区，表单在中间独立滚动。工作区和弹窗各自按可用宽度切换，达到 992 CSS px 时显示 184 px 左栏，较窄时改用顶部标签。被遮住的标签可从「更多」选择，也可横向滑动。焦点在纵向标签上时用上下键，横向标签用左右键，Home 和 End 定位首尾。Esc 关闭展开的「更多」菜单。[Ant Design 布局案例](https://ant.design/components/layout/)

离线入口使用 React、Ant Design 的默认浅色或暗色主题。分析标签、设置标签、表单、表格、树、弹窗、拖放区和时间轴共用现有会话。UML 状态图按图框净宽纵向排列，长图随页面滚动，状态标题至少 12 CSS px。曲线使用 Ant Design Charts 的 G2 SVG 渲染器，AEB 和重规划事件轨使用 ECharts，状态机使用 Ant Design X Mermaid。密集的有序样本按像素列保留首尾与极值，悬停通过 D3 从原始样本取值，导出 SVG 从全精度数据重新绘制。

设置中的标签排序支持拖拽手柄和上下移按钮。日志使用新版 Dexie 数据库，首次打开从空历史开始，页面授权票据、分析配置和标签布局各自沿用原存储范围。数据转换优先使用 OPFS 暂存，环境缺少同步文件句柄时使用 Dexie 按二进制块暂存，最终用 libzip 生成一个 ZIP。工作区 HTML、解锁表单、库与模型均在本地运行。

MPC 页先显示录包结果。选择 `century-4ws` 后，「重新计算」运行 acados/HPIPM。勾选「同时计算 ACADO 对照」会用相同有效输入运行 ACADO/qpOASES。模型可单独登记状态和控制通道、单位、时间网格、录包路径以及验收上限。状态比较逐节点取最大绝对差，周期角取最短角差，控制比较首节点。目标差上限为 `absolute + relative × |A|`。缺少同模型参考或逐量上限时显示「未验证」。登记的第二个模型 `double-integrator` 有两个状态、一个控制量和八个预测区间。其参数表和结果列按模型清单生成。

开发环境可以从两类 acados 输入和 ACADO 生成器构建模型。以下命令从工程根目录执行。模型脚本从环境变量 `ADPA_MODEL_OUTPUT` 取得输出目录，并在其中生成 C/H 源码和 `model.json`。已有 C/H 源码可用清单中的 `acados.description` 指定其生成描述文件。ACADO C++ 入口在独立临时目录编译和执行，`acado.exportDirectory` 指向它在该目录的输出。可用 `--emcc`、`--python`、`--renderer`、`--wasm-sdk` 指定现有工具或已编译的 HPIPM SDK。

```sh
npm run build:model -- --manifest components/analysis/mpc/models/century-4ws/model.json --backend both --toolkit-source /path/to/ACADOtoolkit
npm run build:model -- --manifest components/analysis/mpc/models/century-4ws/model.json --backend acados --generated-dir /path/to/exported-c --framework-source /path/to/acados
npm run build:model -- --manifest components/analysis/mpc/models/double-integrator/model.json --backend acados
npm run build
```

构建成功后，新模型的源码与产物摘要写入 `out/<平台>/release/models/<模型标识>/`。常规 HTML 构建读取登记结果和随工程归档的模型。生产四轮转向 ACADO 生成器来源于用户提供的 `mpc_4ws.cpp`，SHA-256 为 `0a436fa53b786d94a19596f6958b22c5a7076754a27e1f3c1148fe23f7b7ddba`。[模型清单和来源](components/analysis/mpc/models/century-4ws/model.json) · [ACADO 代码生成](https://acado.github.io/cgt_overview.html) · [acados 代码生成](https://docs.acados.org/embedded_workflow/)

### 从旧页面逐项复核的组件缺口

Ant Design 和 Material UI 都能提供这些页面的导航、表单、表格和操作反馈。完整的分析工具还需要录包语义、工程坐标、事件关联和求解器。本工程统一使用 Ant Design，按原页面逐项对照下表中的专用实现。[Ant Design 组件目录](https://ant.design/components/overview/) · [Material UI 组件目录](https://mui.com/material-ui/all-components/)

| 原页面或操作 | 本次使用的组件或开源项目 | 工程仍需负责的功能 |
| --- | --- | --- |
| 障碍物目标、事件与俯视图 | Ant Design Table、Form 和 G2 多边形、折线，配图 ZIP 使用已有 libzip。 | 场景适配器处理感知帧、跨包证据、等米视野、目标聚焦及前帧轮廓。俯视图按实录底盘档位显示方向和默认视野，可手动扩边适配当前帧目标。用同一感知帧核对图表、数字和 PNG。 [障碍物信息](docs/features/obstacles.md) |
| 文件、标签、设置、日志、故障与耗时表 | Ant Design 的 Upload.Dragger、Tabs、Dropdown、Form、Modal、Card、Table、Tree、Anchor、Alert 和 Progress。标签排序另用 [dnd-kit](https://github.com/clauderic/dnd-kit)。 | 顶层目录部分成功、导入区收起、触屏「更多」按横向可见范围更新、切页时保护草稿、长表刷新时保留阅读位置。 |
| 轨迹、航向、速度与统计图 | [Ant Design Charts / G2](https://github.com/ant-design/ant-design-charts) 绘线，[D3 quadtree](https://github.com/d3/d3-quadtree) 查找原始悬停样本。 | 自车等比例坐标、横向总宽下限 0.01 m、首点与 `|t| < 0.05 s` 最小误差零时刻节点、单轴还原、峰谷抽稀和全精度 SVG 导出。 |
| 主时间轴与运行状态 | Ant Design Slider、[ECharts](https://github.com/apache/echarts) 事件图层、[Ant Design X](https://github.com/ant-design/x) 的 Mermaid、[XState](https://github.com/statelyai/xstate)。 | 按录包时间选最近周期、重叠事件候选、AEB 等级变化、组件消息实际消费关系和 UML 转移证据。 |
| 录包读取、转换、统计与导出 | [Buf](https://github.com/bufbuild/protobuf-es)、[protocompile](https://github.com/bufbuild/protocompile)、[DuckDB-Wasm](https://github.com/duckdb/duckdb-wasm)、[libzip](https://github.com/nih-at/libzip)。 | record 分块、旧字段映射、来源关联、候选描述符核验、失败话题跨分片剔除及 CSV/JSON 输出口径。 |
| MPC 录包与数值复算 | Ant Design 展示参数和差值。[acados / HPIPM](https://github.com/acados/acados) 复算，[ACADO](https://github.com/acado/acado) 对照。 | 指定车辆模型、几何与约束、逐节点输入来源、角度周期差及项目批准的物理量上限。 |
| 双域授权与单 HTML | Ant Design 解锁表单、浏览器 Web Crypto、本地资源封装，以及内嵌的 [@noble/hashes 2.4.0](third_party/noble-hashes/README.md) 和 [@noble/ciphers 2.4.0](third_party/noble-ciphers/README.md)。 | 网页和设置分别授权、锁屏恢复、整页自检和离线交付。 |
| 网页 Live2D 看板娘 | 官方 [Live2D Cubism Web Framework](https://github.com/Live2D/CubismWebFramework)（`5-r.5`）与 Cubism Core（`06.00.0001`）、Ant Design 设置控件、Dexie 与 XState。 | 双阶段按需解密加载、8 个官方内置角色独立分片、离线文件夹／ZIP／`model_list.json` 导入并拒绝 Cubism 2、内置原生呼吸眨眼与导入 `Idle` 优先策略、10 分析页单实例拖拽、后台／锁屏暂停、关闭释放 WebGL 及编译期 `--no-mascot` 剔除。 |

上述业务能力在旧版有可对照的行为。迁移用相同录包、周期和输入核对计算，用交付 HTML 核对主题、语言和操作。传统页面中直接绑定原生 select、复选框和折叠区的部分仍使用原生事件接口。新增同类控制优先使用 Ant Design 的受控组件。[旧版快照](artifacts/ant-design-baseline/baseline.json) · [验收记录](docs/VALIDATION.md)

使用 `npm run test:workflow -- 旧版.html 当前版.html artifacts/workflow-performance /path/to/20261123174725` 可复测整段操作。准备同名的 record 和 MCAP，最后一个参数省略扩展名。脚本在离线 Edge 中交替运行五轮，核对周期索引和查询摘要，记录首次打开、刷新、导入到首周期、全包查询、切周期、缩放及双向转换到 ZIP 下载完成的耗时。各轮数据及汇总按两版 SHA-512 分目录保存。

`npm run test:migration` 从根目录和 `dist/` 的 HTML 遍历十二个分析页、默认八个设置页及两种维度的模型。`npm run test:equivalence -- <旧版HTML> --migration` 对照页面、所选周期和 CSV。`npm run test:performance -- <旧版HTML> 5 --migration` 记录冷启动、内存、索引、查询、交互耗时以及逐字段浮点差异。模型生成另有三个宿主的 Python 3.12 wheel 清单，每个平台固定 16 个包，生成时按摘要以离线模式安装。[模型生成依赖](third_party/model-python.json) · [发布回归](artifacts/ant-design-validation/browser.json)

## 密码、到期与文件校验

[构建配置](config/build-options.json) 中的 `webCrypto.enabled` 默认为 `true`。默认构建按浏览器能力选取实现。运行 `npm run build -- --no-web-crypto` 可生成强制使用内置 JavaScript 密码算法的版本。显式启用使用 `--with-web-crypto`。命令行优先于 `ANALYSIS_USE_WEB_CRYPTO=0|1` 和配置文件，可与 `--no-mascot` 组合，旧配置缺少新字段时按开启处理。两种构建均保留 SHA-512 自检、资源加密及独立的网页和设置口令。

完整性检查的编译配置为 `integrity.checks`，默认值为 `["full", "feishu", "kdocs"]`。三项分别对应完整检查、飞书内嵌网页检查和金山文档小程序检查，任一已启用项独立通过即可加载。可选择任意非空组合。临时构建用 `--integrity-checks` 指定逗号分隔的列表，优先级高于环境变量 `ANALYSIS_INTEGRITY_CHECKS` 和配置文件。[完整性检查编译选项](docs/features/access.md#完整性检查编译选项)

```sh
# 仅允许原始浏览器页面通过
npm run build -- --integrity-checks=full

# 仅允许已登记的飞书和金山预览通过
npm run build -- --integrity-checks=feishu,kdocs
```

默认只显示简短等待提示。要查看详细启动阶段和飞书、金山预览提示，进入「设置 → 高级配置 → 启动诊断与预览提示」，选择「显示」并应用保存。预览提示在当前页面随保存结果更新，启动阶段在下次打开或刷新时显示。用 `npm run build -- --with-startup-diagnostics` 可将成品的默认值设为显示。浏览器保存的选择优先于构建默认值。[设置与编译选项](docs/features/access.md#启动诊断的显示设置)

1. 启动依次执行页面校验、加载认证入口、网页授权、资源解密解压和工作区初始化。整页 SHA-512 在取得快照后计算。摘要不一致时重新获取可信文件。页面校验通过后若组件未启动，按错误提示处理。网页和设置分别使用各自的构建口令。空字符串表示该入口可直接使用，持有免密网页文件即可打开分析工作区。设置免密时，页头「设置」和「配置模式信号」直接打开对应设置页。仅一处配置非空口令时，仅该处弹出密码框。
2. 非空口令的每次授权最多保留 **168 小时**，到期点按输入口令的时间固定。网页到期锁定录包并取消导出，重新验证后恢复时间轴、叠加与视图。设置到期时可在重新验证后继续编辑草稿。离线计时使用本机时钟，检测到回拨时重新验证。使用 JavaScript 认证或浏览器授权存储不可用时，非空口令的授权限当前页面，刷新或重新打开后需再次输入。
3. 构建使用独立 32 字节盐、220,000 次 PBKDF2-HMAC-SHA-512 和完整 64 字节验证值。网页口令在独立的 HKDF 用途中派生封装密钥，业务体以每版随机密钥经 AES-256-GCM 加密。各发布入口的自有 JS 共用 javascript-obfuscator，覆盖启动自检、认证、工作区、图表渲染器、看板娘、分析与转换及日志 Worker，以及它们使用的 DOM 辅助代码。构建压紧 HTML 与 CSS，并统一缩短成品的 DOM ID、CSS 类和对应引用。原生认证模式使用浏览器生成的不可导出设备密钥加密 IndexedDB 中的授权记录。改一处口令只使新版对应授权失效。持有文件的人可以离线尝试口令，初始口令容易被猜中。[OWASP 密码存储建议](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#pbkdf2) · [Web Crypto](https://www.w3.org/TR/webcrypto/)
4. 默认构建开启三个独立的启动检查。任一已启用检查单独通过即可自动继续。启用启动诊断时，解锁页与工作区显示适用的飞书或金山预览提示。当前页面没有通过任何已启用的检查时，显示文件校验失败并停止加载。整份文件与内嵌基准一起被替换时，通过可信渠道核对成品的**完整文件 SHA-512**。成品指纹见 [验收记录](docs/VALIDATION.md)。
5. 预览环境限制 WebAssembly 时，启动器自动使用内嵌的 JavaScript 解压器。宿主允许 Worker 时可直接打开录包和转换数据。宿主拒绝 Worker 或限制其读取本地文件时，对应操作将说明原因，并提示改用支持该操作的浏览器。[校验条件与宿主采样](docs/features/access.md#三种启动检查)
6. SSO 当前为预留接口 `SsoUnlockProvider`。约定输入应用和发布包标识，返回企业主体、认证及到期时间，以及限本版使用的内容密钥。后续 HTTPS 对接可使用企业 OIDC 授权码与 PKCE，由已分配本应用的账号领取解密材料，网页密码与 SSO 可选，设置仍单独验证。[接口定义](components/security/access.ts) · [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1)

## 使用

1. 打开 `index.html` 或 `dist/index.html`。点击页头或空载录包拖放框里的「添加录包」，可多选 MCAP、record 和数字分片，或选择一个文件夹。未加载数据时向下滚动，加载框底部和「添加录包」会固定在分析标签栏上方，回到页首可查看完整加载框。两个入口共用「包含子文件夹」选项，默认读取本层，勾选后递归读取。也可直接拖入录包文件。再次添加会保留现有来源编号、当前周期和固定对比。同名且内容相同的文件会跳过，读取失败会列出文件名和原因。要从头分析另一组录包，在同一按钮内选择「更换数据集」。取消或新录包全部读取失败时可继续使用原数据集。
2. 点击或轻触时间轴任意位置，立即选择录包相对时间最近的控制周期。等距时选择较早周期。也可拖动滑块、输入时间或 Control 序号后直接按回车（或点击定位按钮）跳转。首次打开网页时选中“轨迹预览”，可在「设置 → 标签页显示」选择其他启动页。各标签页共享主选周期，方向键逐周期切换。在全包统计或读取耗时期间也可定位周期。连续拖动后显示最后选中的周期，切换标签会显示该周期的数据。
3. 默认使用自车坐标，也可在菜单中切换到地图坐标。缺少自车原点的周期使用地图坐标。多周期叠加统一使用主选周期的自车原点。规划原生采用自车坐标时，需配置 `planningAnchorX`、`planningAnchorY` 和 `planningAnchorHeading`。
4. “设置”默认有八个标签页，依次为配置管理、消息源与时间关联、信号映射、标签页显示、看板娘、高级配置、日志和第三方组件与许可（使用 `npm run build:no-mascot` 编译时不含看板娘页，共七个标签页）。「消息源与时间关联」的角色列至少容纳五个等宽字母，完整角色名最多分两行。窄屏可横滚表格查看其余字段。「第三方组件与许可」按组件和版本分别显示标题、许可正文和分隔线。逻辑来源角色固定，Topic 可配置。配置支持 JSON 导入、导出和浏览器本地保存。复制 HTML 后若浏览器未继承本地设置，可重新导入 JSON。
5. 时间轴下方一行依次显示数据加载状态、周期、录包时间、控制序号、控制状态、求解时间、轨迹模式、重规划和来源。窄屏可横向滚动到末尾查看来源文件名。控制状态取自主选控制报文，与「运行状态」控制卡片共用当前定义。缺失时显示「未记录」，未匹配的值直接显示录包原值。将鼠标移到「控制状态」「轨迹模式」或「重规划」胶囊上，或用 Tab 聚焦，即可查看信号来源、原始值和对应的配置按钮。同一时间仅展开一个浮层。可将鼠标移入浮层操作，移出后自动收起，也可按 Esc 收起。「重规划」按是、否、未知分别显示琥珀色、绿色、灰色。默认用规划的 `need_diagonal` 显示普通或斜行，用 `is_replan` 显示重规划是或否。字段缺失、类型错误或时间关联失效时显示「未知」。
6. 页头显示「自动驾驶性能分析」标题，右侧分组提供业务操作、中英文选择及纯图标明暗主题切换按钮（移除「夜间模式」常驻文字，悬停或键盘聚焦显示切换提示）。首次打开使用中文和浅色，选择保存在当前浏览器中。信号标识、字段、位号、单位、消息类型及自定义信号显示名按原值显示。
7. 在「设置 → 消息源与时间关联」可选择项目 `.proto` 目录。目录留空时使用录包描述符。应用后刷新当前录包，新增项目字段可在「信号映射」查看和绑定。浏览器可记忆只读授权时会保存目录，授权失效时可在设置中重新授权。

每次切换时刻，「周期」前先显示琥珀色的「数据加载中」。所有选中文件完成索引，当前周期和可见页面所需的数据都已显示后，文字转为绿色「数据加载完成」。读取失败显示红色「数据加载失败」，手动取消区间查询显示「数据加载已取消」。成功读取但没有可绘制样本时，页面显示空结果，加载状态仍为完成。

点击设置框外、右上角 ×、底部「取消」或按 Esc 可退出设置。退出或切换设置标签时，如果有未保存的修改，选择「保存」会应用修改并完成原操作，「取消」会留在原页继续编辑，「放弃」会恢复上次应用的值并完成原操作。确认框默认选中「取消」，按 Esc 也可继续编辑。改回原值后可直接退出或切页。

手动编辑高级 JSON 后，要保存这段文本请勾选「应用时使用此 JSON 内容」。忘记勾选、配置校验失败或录包重新解析失败时，当前设置页保留输入并显示原因。

### AEB 时刻与重规划时刻

主时间轴依次提供「AEB 时刻」和「重规划时刻」。按钮显示选中周期所属的段号与位置。AEB 同时显示当前告警等级，遇到切换时显示方向和前后等级，例如「AEB 时刻 · 第 1 段 · 段中 · 升级 LOW → HIGH」。打开列表时，单次、首尾或等级切换帧对应的行标「当前」。处于其他段中帧时，首尾标「当前段」。两类事件可同时标识。长列表会直接打开到当前项所在批，长文件名可点按或用键盘聚焦以展开。

AEB 取结果话题 `/century/planning/planning_aeb` 的 `AebResult.warning_level`。连续的 LOW、MEDIUM、HIGH 共用一个段号。每次升档或降档都在新等级首次出现的那一帧列出。例如 LOW → HIGH → LOW → MEDIUM 有三次切换。段尾恰好切换时，两种含义合为一行。重规划取规划的 `is_replan`。两类事件各自在同文件、同通道的相邻消息中分段。恢复正常、等级或标志缺失无效、不可读、录包时间不递增、已录数值序号断号都会截断连续段。在「设置 → 消息源与时间关联」可配置话题及有效期，在「信号映射」可查看或修改 `aebWarningLevel`、`consumedAeb` 和 `planningReplan`。

时间轴上青绿色表示 AEB，紫色表示重规划。菱形表示单次，向右、向左的三角形表示段首、段尾。青绿色向上、向下的三角形分别表示升级、降级。段尾与切换同帧时，两个图形并排，共用一个点击区。图形高 8 px，每行点击区高 16 px。两行图形之间、最下方图形与圆形滑块之间均留 4 px。鼠标、触屏或键盘均可定位，重叠标记打开候选列表。

列表给出来源与控制双方的序号、纳秒精度录包相对时间及关联方式。跳转优先选首次实际消费该帧的控制周期，缺少消费头时可用首次有效时间关联。各次重复消费都指向同一行。纯 AEB、纯规划及无关联事件均可查来源原时刻。[时间轴操作](analyzer/webui/timeline/timeline.ts) · [录包关联](analyzer/session/engine.ts)

### 网页 Live2D 看板娘与编译选项

看板娘默认关闭，不产生 WebGL 与运行时开销。在「设置 → 看板娘」中可在关闭状态下提前整理内置 8 个官方 Cubism 角色（`Hiyori`、`Haru`、`Mao`、`Mark`、`Natori`、`Ren`、`Rice`、`Wanko`）与离线导入的外部 Cubism 3 / 4 / 5 / 6（`.model3.json` / `.moc3`）文件夹、ZIP 或 `model_list.json` 合集包（不支持旧版 Cubism 2 `.moc`），包括重命名、查看参数详情和删除。开启并应用后全部分析页共用一个右下角可拖拽实例，内置角色采用原生呼吸与眨眼参数，导入模型优先播放自带待机动作。页面进入后台或锁屏时自动暂停渲染，关闭开关即释放 WebGL 上下文并移除画布。

构建默认打包看板娘（[config/build-options.json](config/build-options.json)），可通过环境变量 `ANALYSIS_INCLUDE_MASCOT=0` 或命令 `npm run build:no-mascot` 生成不含看板娘的精简离线成品（约 13.4 MB，设置保持 7 页）。[设计文档](docs/features/mascot.md) · [成品回归](analyzer/test/browser/mascot.mjs)

模型 ZIP 分段读取，最多 2,048 项，单项最多 32 MiB，实际提取的总量最多 128 MiB。浏览器限制 IndexedDB 时，已导入的模型在同一标签页仍可选用。网页或设置授权到期会取消正在进行的导入，重新认证后可以重试。

### 查看与导出运行日志

打开「设置 → 日志」即可查看自本次工作区启动以来的记录。点击「浮出日志窗口」可同时操作主时间轴。浮窗与设置页共用一份日志和阅读范围。向上滚动可停留在旧记录，回到底部或点击「最新日志」继续跟随。窄屏在每条记录的时间、等级和来源下方显示完整消息。

按钮性能以 `INFO` 写入日志。记录显示实际按钮名称、结束状态和毫秒数。同步操作计到处理结束，打开录包、周期切换、区间分析、MPC 复算、数据转换和导出会等待关联的计算、读取或结果提交。使用 Enter、空格或已有导航快捷键时，可查看对应的功能键。文件选择窗口的等待时间单列在 `pickerWaitMs`，包含在总耗时 `durationMs` 内。需要核对后台开销时，用同一 `actionId` 对照分析或转换 Worker 的任务记录。导出按钮自身的完成记录可在随后一次导出中查看。

在「显示等级」勾选一个或多个等级即可立即筛选。例如，只勾选 `WARNING` 和 `ERROR` 可同时查看警告与错误。「更早日志」按同一选择向前查找历史记录。设置页和浮窗共享勾选状态，刷新网页后默认全选。缓存占用和记录总数按全部已保留日志统计。

「最低诊断等级」默认 `INFO`，可选 `WARNING`、`ERROR` 或 `FATAL`。应用后只采集达到阈值的新事件。例如，录包索引完成记为 `INFO`，转换跳过话题记为 `WARNING`，操作失败记为 `ERROR`，业务 Worker 异常终止记为 `FATAL`。浮窗关闭后继续采集，选中周期和视图可继续使用。

会话与历史日志均按块 gzip 压缩，默认容量 **100 MiB**。默认仅保留本次会话，刷新网页开启新会话。「本机跨会话保留」从应用时开始将新记录写入当前浏览器的 IndexedDB。「保留天数」和「保留会话数」可分别填写或同时使用，留空表示该项不限。达到任一限制时从最旧的历史清理，单个会话超过容量时滚动淘汰最早块。切回「仅本次会话」即停止新增历史，既有历史仍可查看和手动清理。

在「查看范围」选择当前会话、某次历史或全部会话。导出和清理均覆盖所选会话内的全部等级。UTF-8 `.log` 和 `.jsonl` 都包含时间、等级、来源、会话和消息。`.jsonl` 还保留可供脚本读取的任务号、文件名或控制序号等上下文。清理前会显示确认。设置授权到期时浮窗收起、在途导出取消。[成品回归](analyzer/test/browser/runtime-logs.mjs)

## 数据转换

页头的「数据转换」可在打开网页后直接使用。分析页成功打开的录包默认全选。分析页换包时，转换窗口替换来自分析页的条目，保留手动添加的文件、目录及其勾选。从分析页追加的录包按文件或目录来源加入转换清单，已有条目保留原勾选状态。

1. 在转换窗口点击「添加文件」或「添加文件夹」，可多次追加，也可把文件或文件夹拖入转换窗口。文件夹默认选取本层的 `.record` 和数字分片，勾选「包含子文件夹」后再选择目录即可递归读取。列表显示原始名称、格式和来源。
   一次拖入多个项目时，每个顶层文件夹在所有匹配分段通过文件头识别后一起加入。若某个分段读不到，其他可读文件和目录仍可转换。列表下方显示本次加入数量、失败目录和首个出错路径。修正文件或读取权限后，点击「添加文件夹」补选该顶层目录即可。独立的 MCAP 使用「添加文件」或直接拖入文件。
2. 一个 record 可转为 MCAP 或筛选后另存为 record。一个 MCAP 可转为 record。多个 record 可分别转换为 MCAP。勾选项全部按文件添加，或全部来自文件夹时，还可拼接为一个 MCAP。同时勾选两类来源时，取消勾选其中一类即可恢复拼接。
3. 展开「筛选与高级选项」可搜索并勾选录包中的话题，按相对秒或绝对纳秒筛选。「清除设置」可恢复话题和手填时间的默认值。相对时间以本次勾选输入的最早消息为零，两端都包含。拼接默认保留重复，并选择能覆盖旧版的已录消息定义。可勾选「跨文件精确去重」「严格消息定义」或要求有效的 record 索引。
4. 点击「开始转换」后可查看读取、筛除、跳过、去重和写出条数。某个话题的类型无法恢复、严格模式发现定义冲突，或所选时间内有消息解码失败时，窗口会显示输出名、话题、出错的输入文件和原因。每个输出对同一话题只列一条警告。拼接时从所有分片移除这个话题，逐文件转换时只从出错的文件移除。全部所选话题均被忽略时仍可下载有效的空录包。文件截断、块校验失败或写盘失败会中止本次转换。
5. 点击「下载 ZIP 压缩包」一次下载本次全部结果。单个输出如 `a.mcap` 下载为 `a.mcap.zip`，多个输出下载为 `conversion-results.zip`。解压后保留文件名、数字分片和相对目录，例如 `run/a.00001.mcap`。打包可取消并重试。「保存到目录」可将原始转换结果直接写入选定目录，已有同名目标会提示冲突。
6. 如果同一分片内有多版候选，成功转换后可展开「描述符恢复明细」。每个话题列出选中定义的 SHA-256、判定方法、原始消息数、证据话题及样本数、各候选版本及其来源。设置的「日志」页与日志浮窗可查看对应的 INFO 记录，导出日志也包含完整明细。另存为 record 时同样可查看这两处。
7. 「清除全部数据」取消当前转换，清掉转换列表、恢复明细、话题警告、临时结果和下载入口。分析页的录包、周期、叠加及图轴由分析会话独立管理。同一数据集下再次打开转换窗口仍可从空列表开始。

record 频道缺少 Protobuf 定义时，先从当前分片查找同类型频道及其他频道内嵌的定义。仍缺失的 `century.planning.V2xInfo`、`BorrowResponse`、`BlockingAreaResponse`、`PassStackerResponse` 使用随工具封存的四个根定义，直接和传递依赖均取自当前分片。成功恢复的零消息频道也会保留在 MCAP 中。单文件 MCAP 的频道元数据和拼接 MCAP 的分片元数据均记录采用的根文件名。[参考源码与类型来源](third_party/cyber-record/src/README.md)

同一优先级有多版定义时，工具用当前分片中该原始话题的全部消息逐条核验，只有一个候选能完整解释这些消息才采用。时间窗口只控制导出范围。空话题可以复用本分片所有非空同类型频道共同确认的版本，即使只勾选该空话题也能取证。没有一致结果的空话题计一条警告，跳过消息数为 0。单文件和逐文件 MCAP 将依据保存在频道元数据 `cyber_record.descriptor_resolution`，拼接 MCAP 保存在 `cyber_record.merge.v1` 的 `sources[].descriptor_resolutions`。

转换在浏览器的专用 Worker 内分块执行，首次打开转换窗口时用已授权的内嵌资源创建转换 Worker。临时输出优先写入 OPFS，缺少同步文件句柄时由 Dexie 写入本机 IndexedDB。MCAP 输出采用 ZSTD。record 输出采用未压缩的 1.x 格式并生成索引。消息载荷保留原始字节。MCAP 转 record 使用录包时间 `log_time`，单独的发布时间、消息序号、附件和自定义元数据受目标格式限制。TypeScript 编排文件、通道和索引，C++/WASM 按 `cyber_record` 的语义读写 ChunkBody，并校核候选描述符的逐消息证据。[转换实现](components/conversion/convert.ts) · [许可](third_party/notices/cyber_record.txt)

ZIP 在点击下载时由本地转换 Worker 逐项使用 DEFLATE 压缩，支持 UTF-8 路径和 ZIP64 大文件。libzip 和 zlib 均已内嵌。[打包实现](components/conversion/conversion-zip.ts) · [libzip](https://github.com/nih-at/libzip)

### 网页设置缓存

「设置 → 配置管理」在配置名称下显示当前缓存位置。分析配置（含积分起点和日志设置）、标签布局、语言、主题及看板娘偏好优先写入 IndexedDB。浏览器保留站点数据时，重新打开同一离线入口即可恢复。写入受限时自动使用标签页缓存（`sessionStorage`），同一标签页刷新可恢复。两处均受限时使用页面内存，刷新或关闭后会丢失本次修改。旧版浏览器设置按组自动迁移。[配置缓存与恢复](docs/features/configuration.md)

### 配置文件校验

在「设置 → 配置管理」导出或导入分析配置和标签布局。新 JSON 保留 v1 分析字段，并附带 SHA-512 摘要。导入时先检查摘要，再解析分析配置。调整缩进或对象键顺序仍可通过校验。历史无摘要 v1 文件可直接导入，窗口会标记为旧版。免口令摘要可发现损坏和未更新摘要的修改，能够重算摘要的人也能生成有效文件。

文件损坏、配置结构无效或校验失败时，窗口显示原因和默认配置草稿。点击「应用并保存」才生效，也可放弃草稿继续使用上次配置。转换输入和目录授权分别由各自会话管理。[文件格式](analyzer/common/profile-file.ts)

## 障碍物信息

打开 record 或 MCAP 后选择「障碍物信息」。可按录包时间或采样时间跟随主轴，也可在原包内输入感知帧号后按回车。目标表和等比例俯视图共用当前帧。障碍物图的 X 轴竖直向上，Y 轴水平向左。自车视图车头在上，地图、全屏和配图均使用相同轴向。只有感知数据的录包也支持浏览。首次进入自动运行七类检查。点击事件可切换证据帧、放大目标，再导出筛选内逐帧 Markdown 或附当前视窗 PNG 的 ZIP。参数可在本次试算，点击「保存为默认」后随 v1 配置迁移。[字段、阈值与操作](docs/features/obstacles.md)

## 内置工具

| 标签页 | 功能 |
|---|---|
| 轨迹预览 | 选择框依次为显示完整规划、规划期望轨迹、控制参考轨迹、控制目标轨迹，并显示主选周期的数据来源。完整规划按全部规划点判断可用性。两个及以上周期可见时，页末按同类轨迹比较位置偏差。预览图常规画布为 1200 × 460。自车图车头朝右、车左在上，屏幕横轴为前向 x，纵轴为横向 y。纵轴按可见轨迹适配，总跨度至少 0.01 m。CSV 按物理 x、y 导出 |
| 轨迹序列 | 比较当前周期的规划输出、规划积分、控制参考和控制目标的坐标。平面叠加图采用与轨迹预览相同的坐标范围规则，并与 X、Y 时间曲线共用四个开关和来源卡片 |
| 航向序列 | 规划输出、规划积分、控制参考及控制目标 × 车身和轨迹航向。地图坐标按规划发布方向，自车坐标以车头为正。八条曲线可独立开关、查看及导出原始字段 |
| 速度序列 | 对比同一周期的规划输出、规划积分、控制参考和控制目标自车车速（m/s）。默认从规划起始点积分，也可选时间匹配点或位置匹配点。CSV 导出全部四条序列，SVG 导出当前可见曲线 |
| 控制误差 | 全宽指标表和 m、deg、mps、degps 四组趋势。13 项误差逐项对照整行时序与并排分布。可切换 MPC 候选或最终指令，导出逐周期 CSV 和含指标表的宽幅 SVG。[指标与操作](docs/features/control-errors.md) |
| 故障列表 | 按槽位展示完整控制清单。选中控制来源且筛选结果包含阻断故障时，诊断表首行显示「汇总阻断状态」和数量。筛选行右侧可导出当前周期或全包 CSV / JSON。 |
| 统计分析 | 当前预测域偏差、区间内 16 项误差统计、按单位分组的时序曲线、规划更新事件和频谱。车身参考、求解初始状态和定位航向共用主选周期的自车原点，各图可独立适配范围 |
| 运行状态 | 在「组件」中多选后，各卡片按勾选顺序从上到下显示 UML 状态图、录包原始值和跳转表。图中状态纵排，节点按可用宽度换行，长图随页面滚动。内置控制与规划源码架构，每个组件可独立导入状态机文件，按进入状态或具体转移条件定位至命中时刻 |
| 运行耗时 | 组件总耗时与计时报告、规划和控制内部计时。页面末尾支持按组件分图和同图对比 |
| CiLQR分析 | 跟随主时间轴比较同一规划帧的初始解、每轮保留解与 13 项加权代价，支持按本轮值和变化量排序。 |
| MPC分析 | 自动查看选中控制周期的录包求解结果和目标轨迹。修改权重或约束后点击「重新计算」，可同页对照录包结果、各轮复算代价和航向。 |

CSV、JSON、SVG 导出均在浏览器完成。航向 CSV 包含全部八条序列，SVG 使用当前语言和主题绘制可见曲线。规划输出用紫色，规划积分用两种深浅的橙色，控制参考与下发命令用红色，控制预测与复算结果用绿色，定位及底盘实测用蓝色。图例用色阶和线型区分同一色系的曲线。

密集时间曲线按当前视口的像素宽度保留首末点和峰谷，放大后可见更多细节。悬停显示原始绘图样本，SVG 导出当前范围和可见曲线的完整绘图点集。统计与 CSV、JSON 导出使用全部有效样本。展开“相邻周期的规划更新事件”时按原顺序分批显示明细。故障原始消息树和设置信号预览按需读取所选来源。

八条航向曲线使用固定名称。选择项、图例及 SVG 随界面语言切换，CSV 使用内置中文名称和稳定的 `series_key`。旧配置中的自定义曲线名称在载入时恢复为内置值，导出的 v1 配置保留这八个名称以兼容旧版工具。

航向选择区默认每行四项。第一行是亮色的车身航向，第二行是深色的轨迹航向，每行依次排列规划输出、规划积分、控制参考和控制目标。悬停两条规划积分曲线的选择项可查看信号来源、初值、公式和断点处理。积分对带符号的车速与曲率乘积按节点时间做梯形累积，斜行时延续段首航向差。

轨迹序列选择「规划起始点」时使用同一规划消息的 CILQR 优化器 `x0`。从与初始位置相符的零里程节点起算，固定初始加速度和曲率变化率，随时间积分车速和航向得到平面坐标。斜行沿用起点的轨迹航向偏移。积分起点之前留空，录包缺少必要输入时卡片显示“不可用”。使用时间或位置匹配点时，坐标从对应点的地图位置和行进方向起算，初始曲率变化率由起点所在规划段的曲率差除以时间差得到。可在「设置 → 信号映射」用 `cilqrInitialState` 修改规划起始点路径。

将鼠标停在控件或曲线勾选项上，或用单指持续按住，严格超过默认 1.0 秒后显示说明。曲线图例提供当前录包来源或离线计算方法。可在「设置 → 高级配置 → 悬停与长按提示阈值」用竖向滑块或数值框调节。采用 0 秒时即时显示，触屏短按仍执行。

**三类积分分别记住起点。** 在「设置 → 高级配置」可以分别设置坐标、航向角和车速。每个下拉框都依次显示「规划起始点」「时间匹配点」「位置匹配点」，首次使用均选「规划起始点」。高级配置和悬停窗口采用紧凑下拉框，标签与选框相距 12 px。鼠标移入积分卡片或用键盘、触屏打开 ⓘ 后，可直接切换起点。两条航向积分共用航向角选择。切换立即重绘并保存，当前周期、勾选及缩放保留。已有配置明确保存的选择会继续使用，三项均可随配置 JSON 迁移。

速度积分从所选起点向前递推。每段按实际时长 `Δt` 计算 `v₁ = v₀ + a₀Δt + ½jΔt²` 和 `a₁ = a₀ + jΔt`。首段优先取规划起始点的 `x0.jerk` 或匹配点的 `jerk_mps3`，后续取段首规划点的 `da`。缺少时用相邻规划点的加速度差除以时间差，显式零有效。起点缺失会显示原因，途中无法继续时保留已算出的节点。倒挡采用负车速。每个 CSV 节点附带来源，积分节点还列出起点与该段加加速度的取法。[速度计算](components/analysis/speed/speed-sequence.ts)

图中有可绘制的曲线时，右上方依次显示五个图标按钮：「开启缩放」「还原横轴」「还原纵轴」「还原图表」「全屏显示」。向下滚动时，按钮停在正文上方固定控件的下沿，滚过本图底部后随图离开。尚未打开录包、当前图缺少有效数据或关闭了全部曲线时，图标自动隐藏（全屏模式下空图仍保留「退出全屏」）。重新显示任一条有效曲线后，图标随之出现。横向双箭头「还原横轴」、纵向双箭头「还原纵轴」分别恢复该轴的适配范围；四角图标「还原图表」同时恢复两轴，自车平面图恢复横向适配范围，地图平面图恢复等比例。悬停图标或用 Tab 聚焦可查看说明，用 Enter 或空格可执行。

所有曲线图默认禁止缩放（滚动页面经过图表时不会误触缩放，悬停仍可查看坐标和数值）。点击单张图「还原横轴」左侧的「开启缩放」后，仅对该图启用缩放与平移：在轴线、刻度或轴名上滚动只缩放该轴、单击还原该轴，在绘图区内滚动同时缩放两轴、拖动平移、双击还原整图。点击「关闭缩放」会保留当前视窗。仍可用工具栏还原指定轴或整图。切换语言或主题保留视窗，切换控制周期后按新数据适配，两种操作均保留本图的缩放开关状态。点击「还原图表」右侧的「全屏显示」可将单张曲线图扩展至整个网页空间，顶部保留精简时间轴（隐藏 AEB／重规划小图标、故障条及冗余信息，保留翻页、回车跳转、滑块、坐标切换和核心状态），底部显示紧凑图例和悬停读数；点击「退出全屏」或按 Esc 恢复常规视图及原滚动位置。常规和全屏模式下所有曲线图尺寸均不超过预留时间轴后的全屏区域。轨迹序列页标题旁的叠层图标随曲线显隐，可一次还原本页三张图。

在两张自车平面图中，纵轴以可见轨迹的横向偏移 y 的最大值和最小值的中点为中心，总跨度取 0.01 m 和实际横向跨度的 1.09 倍中的较大值。转弯或叠加时自动容纳可见轨迹，手动缩放可查看小于 0.01 m 的局部。

轨迹预览、轨迹序列三图、航向、速度及 MPC 航向对比图用 1.75 倍的图标标出每条可见预测曲线当前绘制范围的首个有效点（首点）以及满足 `|t| < 0.05 s` 且误差最小的唯一预测零时刻节点（等距取早）。圆点半径和估算菱形半对角线保持表示数据质量，并在悬停提示与导出 SVG 中注明「首点」「0时刻点」或「首点 · 0时刻点」。未勾选完整规划时的预测域裁剪会保留 0 时刻前 `|t| < 0.05 s` 内误差最小的紧邻规划节点，确保完整规划、裁剪规划与各页 0 时刻节点一致；叠加周期各自判断。

切换到不同控制周期后，更新的曲线图自动把横轴和纵轴还原到新数据的完整显示范围。手动勾选的叠加轨迹也计入范围。暂未显示的图在打开对应标签时适配。再次定位到当前周期，或继续查看同一固定区间的统计与耗时曲线时，可以保留手动缩放。

载入录包后，时间轴固定在顶部。点选另一个分析标签，宽屏正文对齐时间轴下方，窄屏正文对齐横向标签下方。再次点击当前标签可继续在原处阅读。

宽屏右侧的「本页快速跳转」列出当前分析页或设置页的图表、表格和表单。可点击条目，或用 Tab 选中后按 Enter。运行状态按组件列出状态图和转移明细，运行耗时随勾选项目更新分图，第三方许可可按组件定位。「返回顶部」在分析页回到产品标题，在设置中回到本页表单开头。扣除可见左栏后，分析区可用宽度小于 1100 px、设置正文小于 900 px，或视口高度小于 600 px 时，对应正文使用全部宽度。

统计页的初始区间为录包相对时间 0～10 s。选择 0.1、0.3、1、3 或 10 s 快捷窗口时，窗口以当前周期为中心，前后各取所选总时长的一半。移动时间轴会自动重算，靠近所选数据源边界时显示实际覆盖的区间。直接修改起止时间即切回自定义模式。

在「设置 → 标签页显示」中，拖动行首手柄，或用「上移」「下移」调整十二个分析页的顺序。窄屏使用上下箭头，键盘和读屏名称包含方向与标签名。勾选框控制显隐，隐藏页也能排序。用「启动页」选择下次打开网页时进入的页面，默认是「轨迹预览」。新布局把「速度序列」放在「航向序列」之后，旧版已保存的顺序在末尾补入新页。点击「应用并保存」后，分析导航采用新顺序，当前仍可见的页面、选中周期、叠加和缩放均保留。隐藏当前页或打开网页时启动页已隐藏，都会进入新顺序中的第一个可见页。全部隐藏后可从设置重新开启。

布局保存在配置管理显示的缓存位置。要迁移到另一台电脑，在「设置 → 配置管理」导出 JSON，在新电脑导入并点击「应用并保存」。文件中的 `tabLayout` 保存顺序、显隐和启动页。导入缺少这一项的旧配置时，沿用设置中正在编辑的布局。「恢复 Century 默认配置」也会将布局草稿恢复为内置顺序、全部可见和「轨迹预览」启动。

控制参考优先使用实录节点。从规划重建还需要确认当前控制实际消费的规划、匹配模式及其时基。录包明确标记来源或模式不可用时，来源卡片给出原因。精确命中的规划点保留已有坐标与零值。统计在同一文件、同一控制通道内比较相邻规划序号。同一纳秒的多个控制周期按物理位置排序，修改挡位映射后当前录包立即重算方向。[控制参考口径](docs/features/trajectory-preview.md) · [统计与导出](docs/features/statistics.md)

### 多周期轨迹一致性

在「轨迹预览」选定一个控制周期并点击「加入当前周期」，再移动时间轴。页末会出现「轨迹一致性比较」。继续加入周期即可对比更多轨迹。每行以当前时间轴周期为基准，与一个可见叠加周期的同类轨迹比较。「显示完整规划」决定规划轨迹是否包含历史拼接段。

表格按同一实际时刻计算地图平面位置差，显示两侧数据质量、有效重叠时长、有效时刻数、按时长加权的 RMS 和最大距离，距离单位为米。节点间按直线插值。坐标缺口将比较区间分段，完整重合显示零。只有一个共同时刻时可读到该点距离，RMS 显示「—」。无法对齐时，来源质量下方给出原因。窄屏可横向滚动表格查看数值。

### 运行状态与状态机文件

打开「运行状态」后，默认勾选「控制」，来源显示为「默认控制组件状态机」。展开「组件」菜单可以同时勾选规划、底盘、定位、规划 CILQR 或其他已配置来源。每个组件有自己的状态读数、状态图和转移明细，各卡片共用所选控制周期。每张卡片独占一行，新勾选的组件追加到底部。取消勾选后再选中，该组件带着原来的文件和子图回到队尾。桌面和窄屏中的状态都从上向下排列，图框占满卡片净宽。用整页滚动即可读到末节点和转移明细，图框内没有滚动条。

| 内置组件 | UML 架构与录包字段 |
| --- | --- |
| 控制 | 按 Century 当前 `MPCControllerStateMachine` 源码快照（SHA-256 前缀 `d64eca21580f`）展示六个状态、含复位在内的 18 个方向。节点可查看匹配策略和挡位动作，转移明细列出本地到站、停车、再起步及近端换挡条件。控制状态取录包字段 `debug.simple_mpc_debug.controller_state` 的枚举名或数值 0～5。[控制定义](components/analysis/runtime_state/mpc-state-machine.ts) |
| 规划 | 「默认规划组件状态机」为 `OverTakeFsm` 超车决策。按 `ADCTrajectory.overtake_state` 匹配八个枚举状态或数值 0～7。状态内列出驻留动作，源码中四条恒假守卫标为 `[false]`。录包缺少 `overtake_state` 时仍可查看完整架构。[规划定义](components/analysis/runtime_state/planning-state-machine.ts) |

「控制 → 转移明细」采用对应源码版本的默认标定。运动末点指当前外部规划最后一点的速度有限且绝对值大于 0.01 m/s。下表的距离是规划末点与位置匹配点的里程差绝对值。

| 规划末点 | 正常 → 停车中，按距离触发 | 停车中 → 启动中，同挡且其他条件满足 |
| --- | --- | --- |
| 有运动请求 | 距离 < 0.9 m | 距离 ≥ 1.0 m，连续两次可区分的有效规划发布请求同一 D/R 挡 |
| 无运动请求 | 距离 < 1.5 m | 距离 ≥ 1.6 m |

重复消费同一规划帧只计一次。近端换挡会先在「停车中」保持反馈挡位，确认静止后经「静止」请求目标挡。换挡获准后，同向运动请求持续有效时可在距离回落后继续换挡。状态明细另列挡位反馈、转角对齐和超时条件。[运行状态设计](docs/features/runtime-state.md)

UML 状态图使用实心圆表示起点，带外圈的实心圆表示终点。圆角框显示状态和可用活动。箭头上的 `T01` 等编号对应转移明细，恒假条件同时标注 `[false]`。悬停、聚焦或点按节点可查看完整名称、状态标识、枚举值和全部活动。点击或按 Enter、空格可选择该状态的进入事件。[UML 2.5.1 状态机记法，第 14 章](https://www.omg.org/spec/UML/2.5.1/PDF)

组件状态字段可在「设置 → 信号映射」修改。控制沿用 `state`，规划使用 `planningState`。底盘、定位和 CILQR 的默认字段分别是 `driving_mode`、`status_type` 和 `optimization.result_status`，监控来源初始留空。来源为「录包观测的状态与跳转」时，图中只列实际出现的状态及同文件、同通道、时间递增的相邻消息间观察到的变化。双方均有数值序号时还须连续。较大的观测图可按需展开。控制卡片显示当前控制状态，每张卡片的跳转显示对应组件的消息序号。

在对应组件卡片点击「选择状态机文件」即可载入自定义架构。文件、所选子图及错误提示在本次页面会话中独立保留。控制与规划卡片可「恢复内置状态机」，其他卡片可「清除自定义状态机」以恢复录包观测图。刷新网页后重新选择文件。

支持 `.mmd`、`.mermaid` 的平面 `stateDiagram-v2`，以及 `.md`、`.markdown` 中的 Mermaid 状态图代码块。状态集合相同的图合并转移，不同集合可从下拉列表分别查看。显示序列号对应的观测跳转时，转移表同步显示文件中该方向的条件。

JSON 使用 `id` 定义状态，可在 `label` 中填写名称、在 `values` 中填写录包枚举名或数值。可选的 `actions` 字符串数组支持 `entry / …`、`do / …` 和 `exit / …`。图框净宽小于 900 CSS px 或完整内容超出可用宽度时，框内显示完整名称和首条 UML 活动。长名称可换行，缺少活动时只显示名称。其余宽度在框内显示全部说明。转移包含 `from`、`to` 和可选 `label`，可用 `[*]` 表示起点或终点。

```json
{
  "title": "控制状态机示例",
  "states": [
    {"id": "STARTING", "label": "起步", "values": [2]},
    {"id": "NORMAL", "label": "正常", "values": [3]}
  ],
  "transitions": [
    {"from": "STARTING", "to": "NORMAL", "label": "起步条件收敛"}
  ]
}
```

### 状态快速跳转

在组件卡片的「查找事件」中选择状态，或在 UML 图上点击节点，然后用「上一次」「下一次」从当前控制周期向前或向后定位。展开「命中时刻」可直接点击任一控制序号。状态筛选只列从其他状态进入的时刻。首条记录、断档后首条和连续驻留均不计入。

按条件查找时，点击箭头或转移明细中的条件。一条边包含多个分支时，先选择具体分支。列表同时显示文件、组件原始序号和纳秒精度的录包相对时间。多个控制周期消费同一组件消息时，按钮定位到首个有效关联周期。「无关联控制周期」的事件保留在列表中。各组件分别记住筛选，跳转会更新主时间轴和所有卡片。

「录包确认」表示该次调度记录了实际执行的分支。「按定义复判」可展开查看用于判定的源码版本、字段和数值。只有状态记录时仍可按进入时刻定位，条件栏显示「具体条件未知」。例如 `STARTING → NORMAL` 有最长驻留和误差持续收敛两个原因，持续处于同一状态也不足以判断执行过自环。

**给状态机 JSON 添加条件证据。** 下例供含自定义调度记录的组件使用。将版本、路径、枚举值换成该录包实际记录的内容。`branchPath` 指向本条消息中实际执行的分支。布尔假和数值零均可作为 `guardValue`。已有 JSON 和 Mermaid 文件继续用于状态进入和拓扑显示。

```json
{
  "states": [{"id":"WAIT","values":[0]}, {"id":"RUN","values":[1]}],
  "transitions": [
    {"from":"WAIT","to":"RUN","label":"等待超时","guardId":"timeout"},
    {"from":"WAIT","to":"RUN","label":"已就绪","guardId":"ready"}
  ],
  "evidence": {
    "revision":"example-v1",
    "revisionPath":"debug.scheduler.revision",
    "branchPath":"debug.scheduler.executed_guard"
  }
}
```

- 若包内缺少版本字段，可用 `evidence.recordings` 列出已确认使用该版本的文件，例如 `[{"name":"sample.mcap","size":123456}]`。同时提供录包清单和版本字段时两者均须匹配。同名同大小的多个输入文件不能单凭清单区分。
- 复判可在 `evidence.inputs` 中把输入名映射到当前组件消息的原始字段，在 `parameters` 中填写录制时标定。每个转移的可选 `when` 数组表示全部条件同时成立，例如 `[{"input":"elapsed","op":"ge","parameter":"timeoutSec"}]`。支持 `eq/lt/le/gt/ge/absLt`，比较右侧用 `value` 或数值参数 `parameter`。同一方向的分支按源码优先级排列。缺失值、类型不符或证据冲突会显示未知。
- 若使用内置图，在 JSON 顶层写 `"preset":"control"` 或 `"preset":"planning"`，并附 `evidence`。转移明细中条件按钮的提示给出稳定的守卫 ID。可选 `guards` 按该 ID 补充录包分支值或当前定义的判据。内置 MPC 起步完成的两个 ID 为 `STARTING.NORMAL.maximum_duration` 和 `STARTING.NORMAL.errors_confirmed`。
- MPC 证据文件的 `revision` 使用 `controller/mpc_controller.cc` 的 SHA-256。当前工作区快照为 `d64eca21580fbf6dfca544d69d28b7a99c918c5af529faad2893cfa32fe3fab8`。提交 `801d3b53f` 的快照 `0e4ccb1d9602488ce0ac81abe5c1c117e9b97262f8a3009ac62aa211ce670f9f` 使用非运动末点 ≤ 1.5 m 停车、> 1.6 m 再起步。旧文件指定 `414c1a46384b0c3e0a9e6951c498108bd3d85b618aaca6951e2b33c58cd5fa4a` 时，网页加载该版本的单一停车距离判据和原有守卫 ID。
- 复判起步完成时，映射调度时钟 `clock`，以及收敛分支的 `stationError`、`stationErrorValid`、`speedError`、`speedErrorValid`、`referenceUsable`、`feedbackUsable`、`speedValid`、`speed`、`stopped`。时间参数 `minimumDuration`、`maximumDuration`、`confirmationDuration` 用秒，`stationThreshold` 用米，`speedThreshold` 用 m/s。新版按终点距离判定停车还需映射调度时的布尔量 `terminalMotionRequested`，按末点类型提供实际标定 `movingStoppingDistance` 或 `stoppingDistance`（米）。表中的默认值仅供读图。缺少当次判定所需的原始值时显示「具体条件未知」。[条件定义与同方向优先级](components/analysis/runtime_state/state-evidence.ts)

### CiLQR分析

选择控制周期后，页签显示该周期实际消费的规划帧，默认选最后一次尝试。同一规划帧被多个控制周期消费时保留所选轮次。下拉菜单只列本帧实际尝试的轮次，有初始代价时另列「0 · 初始解」。例如实际尝试 6 轮时，菜单列到第 6 轮。次数缺失时按已记录的原编号列出，线搜索未接受候选和反向求解失败的轮次保留原编号。

表格显示整条轨迹的加权代价。「较上一轮」按本轮减上一轮计算，正值表示该项增加。选择「变化量绝对值降序」可同时看到推动总值上升和下降的分项。有效的零显示为 0，缺少本轮或上一轮数据时，对应数值显示「无数据」。

新版规划消息用 `debug.cilqr_data.optimizer_frame_sequence_num` 关联 `/century/planning/cilqr_debug` 的优化器帧序号。旧包在同一文件的规划发布窗口内匹配调试消息。有可比的轨迹起点时核对六维状态，缺少起点时标注「按时间关联」。候选冲突时显示原因。旧包仍可查看已录总值，帧级最终代价单独标注。[录包关联与代价字段](components/analysis/cilqr/cost.ts)

### 运行耗时

运行耗时默认读取主时间轴选中时刻附近 1 s，也可读取自定义区间或全包。所有数值统一为毫秒。组件页读录包中的通用计时记录、组件耗时报告及各消息明确提供的组件总耗时。缺少耗时记录的组件显示“本时窗未记录耗时”。规划内部显示规划任务及 CILQR 计时，控制内部显示控制器调用顺序及 MPC 准备、反馈与优化计时。

在耗时表格勾选要绘制的项目。页底默认按组件分图，可将所选曲线叠加到同一张图上对比。每张组件图和对比图均可独立还原横轴、纵轴或整图。

切换控制周期时，可以继续查看当前的表或图。查询提示会列出屏幕上这份结果的时窗和来源。最新结果到达时就地更新，保留表内滚动位置，并以等待期间最后浏览的位置为准。如果正在看的组件图在新时窗没有曲线，就近显示其他组件图。全部曲线消失时，原区域显示对应提示。

计时报告在图上以各报告均值绘制，表格按报告的调用次数加权计算均值，最大值来自报告的最大耗时。调用级样本才计算 P95。分阶段计时可能重叠。图中长序列保留峰谷供浏览，表格统计使用全部有效样本。

在“设置”的高级配置中可用 `timingSignals` 追加录包中已有的耗时字段。每项包含 `topic`、`path`、`label`、`component`、`group`、`unit`。分类可选 `component`、`planning`、`control`，单位可选 `s`、`ms`、`us`、`ns`。

里程、横向、加速度和两轴控制参考转角误差取自控制器发布的诊断。分轴车速误差采用第 2、3 轴指令幅值分别减对应驱动轴实测速率幅值。执行指令转角误差采用第 1、4 轴最终命令分别减该轴左右轮实测角均值。两组变化率误差分别使用首节点参考变化率和最终指令变化率，与底盘实测角变化率比较。指令和底盘分别按本来源消息头的实际时间间隔计算相邻两帧的后向差分。缺测、重复时间和超过来源有效期的差分留空。

故障列表按录包的故障槽位、信息槽位展示全部项目，未触发项也可查看。勾选「控制」且当前筛选命中至少一条明确阻断的控制诊断时，诊断表首行显示「汇总阻断状态」为「是」，并给出命中数量。选择「是否阻断 → 是」可查看这些故障的字段、位号和已录原因。原始值栏同时显示 64 位整字和该槽位的 0 或 1。

| 本周期逐项记录 | 是否阻断 |
| --- | --- |
| 错误位图中置位 | 是 |
| 警告位图中置位、已记录的信息项，或错误位明确为零 | 否 |
| 缺少逐项阻断依据，或同一故障的警告位和错误位同时置位 | 未知 |

旧版 `mpc_fault_debug` 的 `has_blocking_fault` 记录整周期结论，可在原始消息树和完整导出中查看。旧故障位只记录异常，逐项阻断均显示“未知”。Monitor 自报等级与求解状态按各自来源显示。分级录包带有 `fault_description` 时，具体故障同时展示录包中的原因、详情、开始时间、持续时间和发生次数。

来源行支持多选、全选和清空。下方筛选行左侧是状态、是否阻断、关键词和条数，右侧是导出范围、应用当前筛选以及 CSV、JSON 按钮。窄屏自动换行，导出操作靠右排列。导出时可在同一组控件查看进度和取消。“当前周期诊断”按原始诊断记录导出全部分页，默认应用当前筛选。“完整诊断”默认按原始消息导出所有已配置来源和全部控制槽位，也可勾选“应用当前筛选”。全包可流式写入，导出期间可切换周期或取消。JSON 的 `blocking` 为 `true`、`false` 或 `null`，CSV 对应为 `true`、`false` 或空值。配置的 `dictionaries.physical` 支持按字段和位号覆盖物理说明，例如 `control.debug.mpc_diagnostic_debug.error_flags_low#18`。时间戳使用纳秒十进制文本。

悬停或用键盘聚焦分析曲线的图例、勾选项，可查看当前录包文件、实际话题、原始字段、单位和计算方法。全屏图例使用相同来源，积分卡片可同时查看算法和更换起点。控制误差的直方图按有符号误差分箱，累计分布给出绝对误差不超过阈值的有效周期比例。[曲线交互](docs/features/chart-interaction.md) · [控制误差](docs/features/control-errors.md)

## 数据口径与支持范围

- 支持 Century/Apollo record 1.x 的无压缩、BZ2、ZSTD（含 Century 8 字节原始长度前缀）；MCAP 支持无压缩、ZSTD、LZ4。Protobuf 优先使用录包描述符，可用可兼容的项目定义补充。其他编码、压缩或损坏块会明确报告。
- 无索引/未完成文件扫描可恢复的完整块；不将部分恢复结果标为完整。原始文件不修改。
- `uint64` 时间与故障位使用 BigInt/十进制字符串。缺失、非法和有效零值分别处理。
- 周期索引包括未求解与失败周期。消费关系优先使用记录中的消息头；CILQR/Monitor 上下文按不晚于当前 Control **录包时间**的最近消息关联，避免用未来发布的消息解释过去。消息头时间与录包时间均保留。
- 控制参考优先读取配置的完整参考字段，否则按匹配模式和可确认的规划重建。历史恢复来源没有完整参考时不以当前规划替代。
- 控制参考轨迹航向优先用同周期 ACADO 的 `y` 和 `yN`。控制目标优先读取已录优化航向，或从 `y + Dy`、`yN + DyN` 和优化状态重建。缺失节点默认留空，勾选“用平面轨迹切线补齐缺失节点”后显示估算点及来源。
- 预测域偏差按同一节点的控制参考减控制目标。纵、横位置按求解起点的自车坐标轴分解，速度和加速度保留求解器符号。开启 XY 补点后，轮角误差单列含模型估算的结果和点数。
- 航向序列、MPC 对比图和统计航向图共用坐标选择。地图角按规划发布方向显示，自车角以主选周期求解起始车头为零。倒挡时，规划发布的两个航向都旋转 180° 后转入自车坐标，MPC 和定位车头方向转入地图时反向换算。航向图按段连续展开，CSV 的 `heading_deg` 与屏幕一致，`raw_heading_deg`、`raw_frame`、`raw_field` 保留单一原始字段的值（度）、原生坐标及路径。v1 信号映射中的倒档偏移继续用于既有计算接口。[角度换算](components/analysis/heading/display.ts) · [逐点验收](analyzer/test/browser/reverse-headings.mjs)
- 统计范围按录包时间选择，频谱按 SolveTime 重采样。PSD 为线性去趋势、Hann 窗 FFT；带内分量为 Butterworth N=4 的 5～20 Hz 双向滤波，使用前后各 5 s 可用上下文和 27 点奇对称延拓。与 SciPy 对照过。采样率不足、重复时间、明显缺口或超长频谱区间会报告，不跨无效数据伪造频谱。
- 重采样网格从上下文首个 SolveTime 开始，步长采用记录的中位周期，实际采样频率和网格随 JSON 导出。因此与固定 50 Hz、固定网格起点的旧脚本不必逐值一致。多包时间重叠时，可在统计页选择单一来源。
- 分级 MPC 诊断按每个文件和通道自带的 Proto 枚举解释位号，字典按枚举名称补充信号和单位。生成字典记录控制协议、信号注册表及控制器实现的 SHA-256。旧汇总协议使用配置中的历史字典，未映射置位保留原始位号。
- 文件分块读取，数据块缓存预算可配置。Zstandard 备用解码逐帧检查历史窗口和实际输出长度，单块上限为 1 GiB。索引仍占用浏览器内存；实际验证样本包括约 1.09 GB record 和 0.47 GB MCAP，不能据此承诺无限文件规模。

### MPC分析的录包结果与参数复算

加载录包并选择一个控制周期，进入「MPC分析」即可查看该消息的求解状态、目标函数、KKT、准备及反馈返回码、耗时和优化轨迹。「求解尝试次数」含重试，QP 工作集重算次数来自 qpOASES 的 NWSR。成功求解时 NWSR 可以为 0。仅有周期汇总时，下拉框显示「录包最终结果」。录包里的目标函数或 KKT 为 100 时，页面标注「可能已限幅」。

「代价分项分析」的录包列按同一条控制消息的 ACADO 快照计算。每项覆盖整个预测域并使用各节点自己的权重。终端只计 10 个状态输出项。完整分项合计按快照打印精度与发布目标函数核对。缺少分项证据时显示「无数据」，已录总值和有效的零仍可查看。页末航向图标注录包、快照或重建参考的来源。

展开「权重与约束」修改指定通道，或在「高级 JSON」中编辑同一份覆盖配置。Q 的 10 项依次是纵向位置、横向位置、车身航向、侧偏角、速度、加速度、前轮角、后轮角、共同转角和差动转角。R 的 3 项是加加速度、前轮变化率及后轮变化率。空字段、`q/r: null` 或数组中的 `null` 继承本周期的值，数值 0 是有效权重。同一录包内切换周期时，手改项保留，其余项随当前周期更新。换包或点击「恢复录包参数」会清空覆盖。

点击「重新计算」后，右列显示本次离线实验。代价表默认选末轮，可回看零控制前向积分得到的初始解和每个实际迭代。「复算较上一轮」是相邻复算轮次之差。「复算减录包」在复算末轮显示，按参考、权重及相关模型输入逐项核对口径，整套目标一致且实录总值可比时才计算总代价差。两次成本值恰好相近也需要同样的依据。JSON 可单独导出录包结果，运行后还包含实验各轮、实际输入以及比较依据。SVG 导出当前读包或叠加曲线。[录包解析](components/analysis/mpc/recorded.ts) · [复算实现](components/analysis/mpc/solver.ts)

## 复算边界

内置模型为 7 个状态、3 个控制量、0.1 s × 30 个区间。完整快照提供初始状态、在线几何、逐节点及终端参考与权重、控制界和路径界。覆盖一个通道时只替换其对应值。输入不完整时使用同周期结构化初始状态、首节点 Q/R 和控制界，按现有方法重建参考，其余边界使用页面标注的默认值。其他模型或缺少必要输入的周期仍可查看录包结果。复算页分别标明收敛、达到迭代上限和求解失败，失败时保留当轮返回码及可用数值。

控制参考与统计专项回归可运行 `CENTURY_ROOT=/path/to/century node --import tsx analyzer/test/browser/reference-reconstruction.mjs`，可在命令末尾指定修复前的冻结 HTML 做同包对照。[专项成品回归](analyzer/test/browser/reference-reconstruction.mjs)

## 单文件压缩

发布构建固定使用 **XZ 容器、LZMA2 标准 6 级、8 MiB 字典和 CRC32**。最小 HTML 壳执行 SHA-512 自检，随后用内嵌解码器展开认证代码。网页授权通过后，工作区首先解密主页面、样式、交互脚本和日志资源。分析与转换 Worker、G2 图表、Mermaid 状态图及各项 WASM 以独立加密分片保存。录包导入时并行准备 DuckDB 和扫描文件，项目 Proto、求解器和 ZIP 模块在首次使用时读取。按内容摘要登记的二进制可在同一授权页面复用。各段在 HTML 中采用 basE91 文本编码，双击打开即可使用。工程源码保留原名，公开配置、Protobuf 信号与导出字段沿用原值。[构建入口](build/build.mjs) · [资源组装](build/release-assets.mjs) · [XZ 参数](https://tukaani.org/xz/man/xz.1.html) · [离线解码器许可](third_party/notices/xz-decompress.txt)

## 构建与验证（仅开发时需要）

模块构建、离线全量编译、平台验收和代码审查分别使用 `build:target`、`build:all`、`validate:platform` 和 `review`。全量入口先检查源码与编译依赖的可追溯性，当前放行状态见[重构验收](docs/VALIDATION.md#工程架构重构验收)。[目标目录与命令](docs/ARCHITECTURE.md) · [独立审查记录](docs/review/README.md)

跨平台编译验证默认关闭。在 Linux x86-64 上运行 `npm run build -- --with-cross-platform-validation` 可在发布前执行完整 Docker 验证，`--no-cross-platform-validation` 可单次关闭。命令行优先于环境变量 `ANALYSIS_CROSS_PLATFORM_VALIDATION=0|1` 和 `crossPlatformValidation.enabled`。首次启用时按需准备镜像和校验过的工具链，随后在断网容器内编译三个目标，并执行 Linux 与 Windows Wine 的求解器回放和独立网页构建。[构建配置](config/build-options.json) · [Docker 验证说明](testing/docker/README.md) · [验收记录](docs/VALIDATION.md#跨平台编译验证开关)

在项目根目录使用 Node.js 22.15 或更高的 22.x、npm 和 CPython 3.12（含 venv）。`npm run build` 首次运行时按锁定摘要准备所需依赖，并展开目标需要的源码包。完整浏览器验收使用 Playwright 和主机上的 Microsoft Edge。附件预览回放也支持通过 `--executable` 指定本机的 Playwright WebKit。[依赖清单](package.json) · [锁定版本](package-lock.json)

有离线依赖包时，可按下列顺序执行验收。联网首次发布可直接运行 `npm run build`。

```bash
npm run deps:offline
npm run check
npm test
npm run build
npm run test:auth
npm run test:preview
npm run test:startup -- chromium
npm run test:proto
npm run test:conversion
npm run test:logs
node --import tsx analyzer/test/browser/chart-display-controls.mjs
```

本机和构建服务器共用 `package-lock.json`，归档地址以工程根目录为基准，使用 `file:third_party/…`。在干净检出目录中只安装 npm 依赖时，可先核对锁和清单，再按清单准备归档，最后离线安装。

```sh
node tools/vendor/offline-deps.mjs --verify-npm-lock
python3 -B tools/vendor/build-inputs.py npm
npm ci --offline --include=dev --include=optional
```

图表专项用五个控制周期的合成 MCAP 测试缩放、全屏、时间轴回车定位和状态浮层，覆盖有曲线与空图两种情况。命令末尾可追加 `20261123174725.record` 的路径，在 `dist/` 英文夜间窄屏入口逐张测量七幅预测图、九幅统计图、两幅组件耗时图和一幅耗时对比图。实测尺寸与成品摘要见验收记录。[图表专项](analyzer/test/browser/chart-display-controls.mjs) · [验收记录](docs/VALIDATION.md)

每个库使用 `third_party/<库>/`，清单和构建目标 ID 记录唯一版本。小于 90 MiB 的源码归档可随 Git 交付。需要大型归档时，构建复用已校验缓存，缺件时优先按锁定 URL 联网下载至 `out/vendor-cache/`。联网失败可回退到 `ANALYSIS_DEPS_BUNDLE` 指定的离线包或默认的 `out/vendor-inputs.tar.gz`。用 `npm run vendor:bundle` 导出经过校验的依赖包，用 `npm run deps:offline` 验证离线安装。更新依赖时同步维护锁文件、摘要、配方和许可。[第三方清单](third_party/manifest.json) · [构建输入准备](tools/vendor/build-inputs.py)

发布脚本为业务逻辑保留 0.75 的字符串抽取概率。公开英文词典也经过 obfuscator，词条字符串由模块直接保存。分析和转换 Worker 在构建时生成完整脚本，第一条消息提供二进制，随即安装业务消息处理器。设置的「第三方组件与许可」按这次实际打入的 npm 包和版本列出直接及传递库，页内目录可定位同名库的具体版本。[混淆配置](build/protect-build.mjs) · [Worker 启动](analyzer/workers/worker-bootstrap.ts) · [资源与许可组装](build/release-assets.mjs)

`npm run build` 在交互终端分别读取网页和设置口令，输入时关闭回显。直接回车即将该入口设为免密。非交互构建可通过 `CONTROL_ANALYSIS_PAGE_PASSWORD` 和 `CONTROL_ANALYSIS_SETTINGS_PASSWORD` 提供口令。变量未设置时，有效的免密记录及无记录的新检出默认使用空值，已登记非空口令的入口要求显式提供对应变量。构建将盐与验证值保存在 Git 忽略的 `out/auth-credentials.json`，用于同一口令的后续构建。

双免密构建生成逐字节相同的 `index.html`、`dist/index.html` 和 `dist/autonomous_driving_performance_analysis.html`。任一口令非空时，本机构建输出到 Git 忽略的 `dist/`，也可通过 `--out` 指定交付文件。仓库根目录的 `index.html` 专用于双免密版本，登记发布前会验证两个授权域。

`npm test` 检查生产默认参数、XZ 头和 CRC32、文本及二进制往返和损坏输入。独立运行 **`npm run test:compression`** 可比较 gzip、bzip2、Brotli、Zstandard、XZ 和 LZMA1 的 19 组参数。基准冻结一次混淆输入，默认每组运行三轮，临时生成可启动的加密 HTML。终端列出完整文件字节数、载荷节省率、压缩 CPU 时间及占用、进程峰值 RSS、浏览器解压及启动时间、Linux 渲染进程 PSS 增量。机器和依赖版本、样本摘要及逐轮数据保存到 `artifacts/compression-benchmark.json`。正式构建固定运行 XZ 6。提供上版成品给 `npm run test:conversion -- /path/to/previous-release.html` 可交替测量两版各五轮冷启动和首次转换激活，结果写入 `artifacts/compression-startup.json`。[基准测试](analyzer/test/integration/compression-benchmark.mjs) · [成品测量](docs/VALIDATION.md)

迁移目录或变更依赖后，运行 `npm run test:standalone`，在临时目录中先检查缺失和损坏的归档，再用独立缓存和 Python 环境完成离线安装、类型检查、单测、构建及密码回归。支持用户网络命名空间的 Linux 可用 `unshare -Urn npm run test:standalone` 复验全程断网。该测试使用随机的临时口令。提供与工程锁定修订一致的 `ANALYSIS_EMCC` 后，从随附源码重编对应原生组件，按编译器版本及修订逐字节核对生成的 JS 与 WASM。

独立目录可直接用随源码提供的诊断字典、许可文本和已编译的 WASM 构建。需要刷新 Century 来源或使用真实录包时，指定源码检出目录。以下命令中，`test:records` 还会生成 `test:solver` 所需的周期快照。

```bash
export CENTURY_ROOT=/path/to/century
npm run catalog:refresh
npm run test:records
npm run test:solver
npm run test:browser
```

浏览器回归从 `CENTURY_ROOT/data` 依次查找 `20261116153634.mcap` 和 `20261123174725.mcap`，使用对应录包的周期、时间和指标校验值。也可直接指定其中一份文件，例如 `npm run test:browser -- /path/to/century/data/20261123174725.mcap`。桌面与窄屏的耗时阅读位置另外用多组件样例核对。[浏览器回归](analyzer/test/browser/browser-upgrade.mjs) · [耗时与导航回归](analyzer/test/browser/timing-navigation.mjs)

设置好 `CENTURY_ROOT` 后，运行 `node --import tsx analyzer/test/browser/trajectory-view.mjs` 可用同名的 `20261123174725.mcap` 和 record 核对七张预测图。最后可追加冻结版 HTML 的路径。脚本按各版轴名识别车辆横向，逐点核对控制目标的物理坐标、横向跨度和地图等比例，比较轨迹与速度 CSV 的完整摘要，并列出航向 CSV 的摘要。[轨迹视野与零时刻节点回归](analyzer/test/browser/trajectory-view.mjs)

性能对照使用上一个已发布的 HTML。设置好 `CENTURY_ROOT` 后运行 `npm run test:performance -- /path/to/previous-release.html 5`。脚本交替测试两个版本，保存输入到页面显示的耗时、未缓存周期跳转和缩放的延迟，以及 Linux 渲染进程 PSS 采样。逐轮结果和两个成品的 SHA-512 保存在 `artifacts/performance-validation.json`。对两份发布版本单独采样时，可在轮数后加 `--measure` 输出 `artifacts/release-comparison.json`。该模式仍核对查询摘要和两份文件指纹，原性能优化专项的目标单独列在报告中。

从独立目录运行 `npm run build:century` 会把同一次加密生成的 HTML 同步到 Century 工具目录及其 `dist/` 中原有的产品同名文件，以及既有的两个分析入口。在 Century 原工具目录构建时也会同步这些入口。[构建脚本](build/build.mjs)

日志 WASM 使用项目统一的 Emscripten 7.0.0 SDK 和 Google glog 0.7.1。运行 `npm run build:logging` 可从源码重建，`npm run test:logs` 可检查成品的日志与压缩缓存。若提供 `ANALYSIS_EMCC`，构建会核对 Emscripten、LLVM 和 Binaryen 修订。[构建来源和哈希](components/logging/prebuilt/provenance.json) · [原生许可](third_party/notices/glog.txt)

源码包带有重建求解器所需的 ACADO 生成源码、桥接层及 qpOASES 源码。重编时安装 Emscripten，可用 `ANALYSIS_EMCC` 指定 `emcc`。

```bash
npm run build:solver
npm run build
```

本版求解器 WASM 使用 Emscripten 7.0.0 和工程相对路径构建。迁移前 Century 的 `modules/control/controller/acado/` 对应本工程的 `components/analysis/mpc/native/acado/`，`third_party/qpoases/` 对应 `third_party/qpoases/src/`，工具桥接文件对应 `components/analysis/mpc/native/solver_bridge.cpp`。迁移时已核对全部 13 个编译单元的 SHA-256。[原生构建记录](components/analysis/mpc/prebuilt/provenance.json)

本次验收结果见 [docs/VALIDATION.md](docs/VALIDATION.md)。验证产物位于忽略跟踪的 `artifacts/`，浏览器截图位于 `output/playwright/`。根目录与 46 个功能子模块分别提供 `.gitignore` 过滤本域编译与调试临时文件，同时保留离线归档与预构建资源可跟踪（单测见 [gitignore.test.ts](tools/review/gitignore.test.ts)）。测试使用临时浏览器配置，不接触个人浏览器资料。该工具独立构建；没有以工具测试替代车辆控制模块的全量测试或闭环验证。

第三方组件包括 React、Ant Design、G2、ECharts、Google glog、MCAP、Buf、protobuf.js、DuckDB、libzip、acados、HPIPM、BLASFEO、@foxglove/wasm-zstd（内嵌 Zstandard 1.5.4）、fzstd、lz4js、seek-bzip、Buffer、ACADO 生成代码及 qpOASES。其许可信息可在“设置”的“第三方组件与许可”标签页查看。浏览器使用锁定版本的解码模块，Zstandard 的 BSD 许可随源码和 HTML 一同交付。[Zstandard 许可](third_party/notices/Zstandard.txt)

从真实录包复验转换时，可运行 `npm run test:conversion:records -- /path/to/base [分段一.record 分段二.record]`，其中 `base` 对应同名的 record 和 MCAP。额外的分段会同时交给网页和参考命令行做精确去重拼接。只有分片时，可运行 `npm run test:conversion:records -- --merge-only /path/to/segments/*.record` 按默认设置拼接。验收逐条比较话题、纳秒时间、消息原始字节与顺序，并核对全部频道、描述符、分片计数、补全来源和跳过话题。有多候选恢复结果时，另将 MCAP、转换窗口和 INFO 日志逐项对照，并检验单文件、逐文件及空话题另存为 record。参考读取器默认取随工程封存的 `cyber-record 0.1.13+local.20260929`，拼接使用 `.venv` 中同版 CLI。设置 `CYBER_RECORD_ROOT` 可与指定参考目录及其 `dist/cyber_record` 对照。向 `npm run test:conversion -- /path/to/previous.html` 传入旧成品可测量前后两版的离线冷启动。旧成品路径后可再指定 JSON 报告路径，分别归档每次对照的逐轮数据。

完整项目依赖固定在 `package-lock.json`。
