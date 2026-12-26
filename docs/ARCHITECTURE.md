# 自动驾驶性能分析工程架构

产品入口、周期编排和离线页面位于 `analyzer/`。公共组件可以单独构建，模块标识与设置 JSON、浏览器偏好、CSV 和 Worker 协议中的公开键分别维护。目录以 Chromium 的产品层、可复用组件和第三方边界为主要参考。[Chromium 目录说明](https://www.chromium.org/developers/how-tos/getting-around-the-chrome-source-code/) · [组件归属](https://chromium.googlesource.com/chromium/src/+/main/components/README.md) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

```text
analyzer/
  app/                         完整性引导、独立授权和主入口
  common/                      v1 配置、网页设置仓储、标签布局与 Worker 消息协议
  session/                     AnalysisEngine、跨域周期组装
  webui/
    pages/                     trajectory_preview、localization_pose、trajectory_sequence、heading、speed、
                               control_errors、faults、obstacles、statistics、runtime_state、timing、cilqr、mpc
    settings/                  八个设置页模板与设置草稿、保存事务（含可选看板娘页）
    mascot/                    看板娘虚拟代理、浮动舞台、按需设置面板与运行时入口
    timeline/  conversion/  logging/  resources/
  workers/                     analysis、conversion、logging 及二进制初始化
  test/                        browser、integration
base/                          数值、帧类型、双语词典、CSV、Worker 二进制
components/
  contracts/  recording/  conversion/  security/  logging/  mascot/
  analysis/                    trajectory、localization、heading、speed、faults、obstacles、statistics、
                               runtime_state、timing、cilqr、mpc
    mpc/native/generated/      生产 ACADO 生成源码
    mpc/prebuilt/              已验证的 JS、WASM 和来源记录
  logging/native/  logging/prebuilt/
ui/                            图表、表格、配色、导航与 DOM 控件
third_party/<项目>/<修订>/      原始源码压缩包、README.md、许可、source.json、build.json
build/                         同一套发布编译器、模块编译和原生链接
buildtools/                    平台选择、自举种子及整编
tools/                         catalog、vendor、review
testing/                       测试入口和 fixtures；单测随其所测模块保存
config/  docs/                 发布配置、开发约束、审查和交付验收
docs/features/                 分析页、设置页及跨页面功能的设计与源码入口
out/<平台>/release/            targets、libraries、full 和 code-review
artifacts/  output/playwright/ 验收数据、审查索引和浏览器证据
index.html                    公开双免密网页，无看板娘
dist/                         同次构建的两个相同入口，本地默认含看板娘
```

`.gitignore` 与 `.gitattributes` 管理构建输出、发行件和缓存。每个第三方库使用 `third_party/<库>/`。归档达到 90 MiB 时由构建按需准备到 `out/vendor-cache/`。缺少已校验缓存时优先联网下载，离线包可用于在断网环境恢复。[忽略规则校验](../tools/review/gitignore.test.ts)

## 运行时职责

按页面查找下述模块的调用入口、数据口径和回归用例，可直接查看对应的功能设计。[功能设计索引](features/README.md)

构建器把 `integrity.checks` 选中的策略编译到启动入口，默认启用完整、飞书和金山三项。启动器仅在已启用的结构中选择对应的整页 SHA-512 基线。构建器用同一次加密后的正文和已登记的宿主节点生成三种结构，发布前重新核对全部摘要。启动壳取得完整 DOM 与密文快照后并行计算摘要和只读外观偏好。快照规范化静态帮助的原生展开状态。启动壳将实际通过的检查、发布包和启动状态交给授权入口。启动阶段及预览提示应用本浏览器的显示偏好，取不到已保存值时用构建默认值。授权层在工作区就绪后收起等待提示，日志独立记录校验结果。解压器对已知输入选择 WebAssembly 或 JavaScript 策略，实际资源使用选定的实现检查 CRC32 和输出长度。[启动保护](features/access.md#三种启动检查)

网页设置采用仓储模式。解锁页建立一个仓储实例，经启动脚本传入已获授权的工作区。表单、页头和看板娘提交本次变更的字段，仓储负责有序写入、三级回退和通知界面。IndexedDB 事务合并其他标签页已提交的字段，标签页缓存保存待回写字段与修订号。配置导出直接使用业务数据，目录句柄、授权、日志历史及模型资源由各自组件管理。[启动入口](../analyzer/app/workspace-entry.ts) · [设置仓储](../analyzer/common/settings-cache.ts) · [功能设计](features/configuration.md)

下图使用 UML 组件依赖，箭头从使用方指向其依赖。会话外观统一提供索引、消费关联、周期视图与区间查询。录包组件的消息索引负责消费头匹配、上下文选择、冲突和有效期判断。设置候选可以复用已完成的只读索引，提交后才切换活动配置。

```plantuml
@startuml
component "浏览器主入口" as App
component "分析页面" as Pages
component "分析 Worker" as Worker
component "会话编排" as Session
component "录包读取与消息索引" as Recording
component "分析算法" as Algorithms
component "MPC 原生桥接" as MPC
component "qpOASES" as QP
App ..> Pages
App ..> Worker
Worker ..> Session
Session ..> Recording
Session ..> Algorithms
Worker ..> MPC
MPC ..> QP
@enduml
```

转换 Worker 使用录包与转换组件，日志 Worker 使用 glog 桥接。共用图表只负责绘制和交互，导出调用在安全组件中复核授权。主线程按当前周期更新面板，面板直接使用实际接入的同一份选择和配置。十三个分析页面与设置模板在构建时组装（默认含看板娘共八个设置页，`--no-mascot` 时为七个设置页）。轨迹序列和轨迹预览共享来源与坐标绘图逻辑，分别拥有独立模板。MPC 页的公开标签键仍为 `solver`。看板娘采用虚拟代理 + 策略 + 状态机架构，独立分片存储在 `Release.mascot` 中按需解密。[网页 Live2D 看板娘](features/mascot.md)

障碍物页复用录包索引与分析 Worker。会话按需解码当前感知与配对预测，全包检查复用同一份原始观测。判定组件生成逐帧证据，页面适配器驱动 Ant Design 表单、表格和 G2 场景图。ZIP 使用转换 Worker 的 libzip 接口。[障碍物信息](features/obstacles.md)

转换组件按职责链顺序从同类型频道、内嵌目标定义和内置根文件取得候选。只有同级候选有歧义时，才按分片和话题读取原始消息作判定。写出器使用这份结果登记元数据，主线程在成功接收结果后提供窗口明细和日志。共用判定对象避免不同入口对空频道作出不同解释，也将证据核验开销限定在有冲突的分片。[转换组件](../components/conversion/conversion-schema.ts) · [恢复与判定](../components/conversion/descriptor-resolution.ts)

## React 工作区与登记模型

界面采用适配器模式。会话按原有标识提供周期、可见曲线、来源和授权状态。标签、表格及图表适配器将这些输入交给 Ant Design、G2 或 Mermaid，再将用户操作交回原有会话命令。这一选择保留了 v1 配置和导出的含义，也要求工程继续处理单轴缩放、事件关联和读表位置。[组件与工程适配](#组件与工程适配)

离线复算采用策略模式。模型清单定义通道、单位和时间网格，分析 Worker 把相同输入交给选定后端，再用独立的比较函数输出各通道差值。选择 ACADO 对照会增加一次求解，用户可以按当前实验需要启用。发布时将相同二进制按内容摘要合并，每个 Worker 只接收本任务使用的资源。[求解器登记](../components/analysis/mpc/registered-solver.ts) · [模型比较](../components/analysis/mpc/model-contract.ts)

授权层在初始 DOM 自检后创建 React 解锁根，工作区从已验证脚本取得同一个 React 运行时。Ant Design 的可交互组件使用受控状态。模板控件在构建时由组件静态渲染并收集明暗主题 CSS。库的私有类名与产品逻辑 ID 独立。分析 Worker 使用分块 record 适配、Buf 描述符、项目 Proto 编译器和 DuckDB。转换 Worker 使用 OPFS / Dexie 临时文件以及 libzip。工作区、图表与状态图渲染器、分析和转换 Worker、大型 WASM 使用同一 HTML 内的独立加密资源。Worker 从正在授权的页面按需取得二进制，页面按分片合并并发请求。

模型清单定义输入和输出结构，构建工具读取模型生成脚本或导出的 C 源码，并记录工具、输入及输出摘要。登记表向主线程暴露模型契约，求解器二进制在分析 Worker 按需实例化。同一份冻结输入可交给 acados 和 ACADO，按登记上限生成带单位的差值明细。[模型构建入口](../build/model.mjs) · [模型比较](../components/analysis/mpc/model-contract.ts)

看板娘协调器采用仓储模式。先载入的设置或渲染模块提供工厂，协调器在首次需要时保存仓储实例，两个独立脚本共用同一 IndexedDB 或会话内存。设置域提供写入授权和取消信号，仓储负责事务提交及回滚。模型解析与 WebGL 继续按各自入口延迟加载。[协调器](../analyzer/webui/mascot/coordinator.ts) · [仓储](../components/mascot/model-store.ts)

### 组件与工程适配

导航、表单、表格和操作反馈使用 React 与 Ant Design。专用图表、事件关联和求解器按下表接入。独立的录包清单模板演示筛选、详情和导出，可在示例目录替换数据或重新生成页面。[录包清单模板说明](examples/antd/README.md) · [Ant Design 组件目录](https://ant.design/components/overview/) · [迁移时对照的 Material UI 组件](https://mui.com/material-ui/all-components/)

| 页面或操作 | 使用的组件或开源项目 | 工程负责的行为 |
| --- | --- | --- |
| 障碍物目标、事件与俯视图 | Ant Design Table、Form 和 G2 多边形、折线，配图 ZIP 使用已有 libzip。 | 场景适配器处理感知帧、跨包证据、等米视野、目标聚焦及前帧轮廓。俯视图按实录底盘档位显示方向和默认视野，可手动扩边适配当前帧目标。用同一感知帧核对图表、数字和 PNG。 [障碍物信息](features/obstacles.md) |
| 文件、标签、设置、日志、故障与耗时表 | Ant Design 的 Upload.Dragger、Tabs、Dropdown、Form、Modal、Card、Table、Tree、Anchor、Alert 和 Progress。标签排序另用 [dnd-kit](https://github.com/clauderic/dnd-kit)。 | 顶层目录部分成功、导入区收起、触屏「更多」按横向可见范围更新、切页时保护草稿、长表刷新时保留阅读位置。 |
| 轨迹、航向、速度与统计图 | [Ant Design Charts / G2](https://github.com/ant-design/ant-design-charts) 绘线，[D3 quadtree](https://github.com/d3/d3-quadtree) 查找原始悬停样本。 | 地图等比例、自车横向总宽下限 0.01 m、首点与预测时间绝对值小于 0.05 s 且最接近零的节点、单轴还原、峰谷抽稀和全精度 SVG 导出。 |
| 主时间轴与运行状态 | Ant Design Slider、[ECharts](https://github.com/apache/echarts) 事件图层、[Mermaid 13 状态图解析器](https://www.npmjs.com/package/@mermaid-js/diagram-state) 与项目 SVG 布局、[XState](https://github.com/statelyai/xstate)。 | 按录包时间选最近周期、重叠事件候选、AEB 等级变化、组件消息实际消费关系和 UML 转移证据。 |
| 录包读取、转换、统计与导出 | [Buf](https://github.com/bufbuild/protobuf-es)、[protocompile](https://github.com/bufbuild/protocompile)、[DuckDB-Wasm](https://github.com/duckdb/duckdb-wasm)、[libzip](https://github.com/nih-at/libzip)。 | record 分块、旧字段映射、来源关联、候选描述符核验、失败话题跨分片剔除及 CSV/JSON 输出口径。 |
| MPC 录包与数值复算 | Ant Design 展示参数和差值。[acados / HPIPM](https://github.com/acados/acados) 复算，[ACADO](https://github.com/acado/acado) 对照。 | 指定车辆模型、几何与约束、逐节点输入来源、角度周期差及项目批准的物理量上限。 |
| 双域授权与单 HTML | Ant Design 解锁表单、浏览器 Web Crypto、本地资源封装，以及内嵌的 [@noble/hashes 2.4.0](../third_party/noble-hashes/README.md) 和 [@noble/ciphers 2.4.0](../third_party/noble-ciphers/README.md)。 | 网页和设置分别授权、锁屏恢复、整页自检和离线交付。 |
| 网页 Live2D 看板娘 | 官方 [Live2D Cubism Web Framework](https://github.com/Live2D/CubismWebFramework)（`5-r.6`）与 Cubism Core（`06.00.0001`）、Ant Design 设置控件、Dexie 与 XState。 | 双阶段按需解密加载、空角色库与本地导入、离线文件夹／ZIP／`model_list.json` 导入并拒绝 Cubism 2、内置原生呼吸眨眼与导入 `Idle` 优先策略、全部分析页共用一个可拖拽实例、后台／锁屏暂停、关闭释放 WebGL 及编译期 `--no-mascot` 剔除。 |

迁移复核使用相同录包、周期和输入比较计算结果，并从交付 HTML 核对主题、语言和操作。原页面的部分选择框、复选框和折叠区仍通过原生事件接入。新增同类控件优先使用受控组件。[迁移验收与基线](VALIDATION.md#ant-design-迁移与原项目复评)

## 构建与源码来源

发布环境、离线依赖、模型登记命令和专项验收入口集中在[构建、发布与验证](BUILD.md)。

`native/proto`、`native/record`、`native/zip` 分别从归档的 Go 模块、Protobuf C++、libzip 和 zlib 构建，回执包含本工程的桥接源码和实际生成的 JS/WASM 摘要。额外的 Worker 二进制按内容摘要登记，认证后按 Worker 用途在首次使用时分发。独立源库、发布归档和独立整编状态可分别追溯。[原生构建](../build/build-native-codec.mjs) · [运行时依赖逐项清单](../artifacts/ant-design-validation/dependencies.json)

模型登记先验证 C/H、求解器维度、QP 后端和时间网格，然后发布不可变回执和当前指针。分别构建的两个后端只有在使用同一份清单时才合并。模型生成使用单独的离线 Python 环境。生产四轮模型复用已核对的 ACADO 参考求解器，其他模型按自身缓冲区和通道定义装配。[登记入口](../build/model.mjs) · [发布装配](../build/model-assets.mjs) · [模型生成依赖](../third_party/model-python.json)

```sh
npm run deps:offline
npm run build:target -- --list
npm run build:target -- analysis/speed
npm run build:target -- entry/analysis
npm run build:target -- vendor/qpoases@century-snapshot
npm run build
npm run build:all -- --check
npm run build:all
```

模块产物以内容摘要命名，`current.json` 指向该目标最后一次成功构建。TS 模块单独检查类型并生成 ESM，安全组件在启动壳、授权、工作区和转换 Worker 中按编译选项选择原生或 JavaScript 策略。@noble 的两个 2.4.0 源码目标使用归档的 TypeScript 7.0.2 和项目控制的编译选项，记录重新生成的产物摘要。入口缓存签名含实际生效的看板娘与 Web Crypto 选项，启动入口签名还包含完整性检查组合和启动诊断默认值。十一个浏览器入口（含独立的曲线图、时间轴事件轨、状态图以及按需加载的 `entry/mascot-panel` 与 `entry/mascot-runtime`）复用正式发布的编译配置。WebAssembly 目标使用同一 Emscripten 7.0.5、LLVM 和 Binaryen 修订。外部 `ANALYSIS_EMCC` 须通过修订校验。编译期可通过 `config/build-options.json`、`ANALYSIS_INCLUDE_MASCOT=0|1` 或 `--no-mascot` / `--with-mascot`（`npm run build:no-mascot`）决定是否打包看板娘，本地默认打包，CI 自动模式默认关闭。求解器将 qpOASES 先编译成静态库，再链接生成模型和桥接。路径映射保留已发布诊断中的源文件名。可用 `ANALYSIS_OUT` 指定有足够空间的编译磁盘。同一次加密结果写入 `dist/` 下的两个入口。仅双免密公开构建同时更新根目录首页。[输出路径与副本校验](../build/release-files.ts)

`third_party/manifest.json` 锁定离线安装制品，`catalog.json` 索引展开源码、独立构建方法及状态。一个上游修订可对应多个平台分发包。每个版本的 `source.json` 记录已取得的来源，`build.json` 记录源码树摘要及配方。仅取得发布内容的目录标为 `published-distribution`。同一库的原生源码、包装层和已发布的二进制分别核验。受控标准文库和组织审查记录由项目方提供。[第三方规范](https://chromium.googlesource.com/chromium/src/+/main/docs/adding_to_third_party.md) · [审查说明](review/README.md)

维护所选版本时，可以按 `source.json` 和 `build.json` 恢复缺少的源树。已修改的源树报告冲突。离线验收先校验安装包与平台 wheel 的摘要。来源或版本变化后，维护者单独复核并重新登记源码树、许可证、构建配方和审查结论。

```sh
python3 -B tools/vendor/restore-source.py glog
npm run vendor:verify
npm run review -- --target analysis/speed
npm run review -- --all
```

全量入口使用 Linux x86-64、Windows x86-64 和 macOS ARM64 独立的平台配置。主机种子、精确上游源码、嵌入二进制的来源对应关系和可复现构建均属于整编输入。预检与实际编译状态写入 `out/<平台>/release/full/status.json`。验收记录列出已实测的平台与当前缺项。[验收结果](VALIDATION.md#工程架构重构验收)

## 复核入口

运行 `npm run test:equivalence -- <旧版HTML>`，在离线 Edge 中对照两个视口的全部分析页和设置页。实包报告用 `node --import tsx analyzer/test/integration/compare-records.mjs <基线报告>` 比对确定性字段。运行 `node --import tsx analyzer/test/integration/block-release.mjs` 核验成品所含入口的独立编译结果，并逐字节比较预先编好的两个原生目标。产品代码的重复区域与行数口径见 [统计脚本](../tools/review/metrics.py)。

`npm run validate:platform -- <旧版HTML>` 在实际宿主运行平台验收。Linux、Windows 与 macOS 的 Python wheel 按 CPython 3.15 锁定，Go 与 Node 自举归档按宿主和 SHA-256 登记。录包的 Zstandard WASM 与 MPC、日志和编解码器使用同一 Emscripten SDK。Zstandard C 源码锁定为 1.6.0。已执行的源码构建、发行包缺口和上游编译锁中的缺项见 [逐库构建覆盖](../artifacts/refactor/source-build-coverage.json)。


### 跨平台验证环境

`testing/docker/` 管理编译容器、求解器回放和 Windows Server 原生来宾。项目级构建入口按配置启用 Docker 验证，运行记录写入 `out/platform-verification/runs/`。验证用自举发行包和 Zig SDK 按需下载，Zig 上游源码包由独立源码目标按需准备。版本、下载来源、摘要、许可证和编译配方随工程保存。平台报告登记目标架构、运行内核、输入和各步骤结果。[运行命令](../testing/docker/README.md) · [跨平台验收](VALIDATION.md#跨平台编译与依赖源码验证)

Vercel 源码重建使用 TypeScript 7.0.2 和 esbuild 0.28.2。发布归档记录上游摘要，工程重建回执记录新产物摘要。原始 GitHub 修订和历史补丁保存在对应的库目录中。[CLI Config 来源](../third_party/vercel-cli-config/README.md) · [OIDC 来源](../third_party/vercel-oidc/README.md)


全源码预检按实际选中的构建配方检查 npm 输入。只有通用配方需要生成发行文件时，才读取该包的上游 npm 锁，记录第一个缺失输出及当前归档无法满足的名称和版本。专用编译配方、直接从源码封包的库和常规离线成品构建保持各自的入口。[预检实现](../tools/vendor/npm_inputs.py) · [整编状态](../artifacts/platform-validation/2026-11-27/source-build/full-source.json)
