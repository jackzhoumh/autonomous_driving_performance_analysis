# 自动驾驶性能分析验收记录

工作区和双域解锁界面以 React 和 Ant Design 实现，工程图表使用 G2、ECharts 和 Mermaid。从浏览器内的离线交付入口核对录包、周期定位、导出和双后端复算。旧版已冻结，可按同一输入复验。

## 交付文件

工程根目录和 `dist/` 的三份离线 HTML 来自同一次 XZ/LZMA2 6 级、AES-GCM 构建。`cmp` 逐字节核对通过，每份 **37,787,065 字节**。[index.html](../index.html) · [dist/index.html](../dist/index.html) · [dist/autonomous_driving_performance_analysis.html](../dist/autonomous_driving_performance_analysis.html)

| 完整文件摘要 | 三份成品的共同值 |
| --- | --- |
| SHA-256 | `3c7355c7964ca96ea07a1bb2af40a2e92b4f494d1c0f44e915716e06a47b41be` |
| SHA-512 | `7ce9f53e60f07aac3923e4db04fd0744b3367cf5fe327b6cf270305df2c88127f4811117476a28771ad3ed40e6f88148ee63fc3c9873e69d2f4fbb99d44fa10e` |

在 Linux x86-64、Node.js 22.23.1 通过常规构建、类型检查和 215 项单测。Edge 158.0.4370.61 与 WebKit 27.2 均通过成品的 `test:startup` 和 `test:preview`，覆盖原始页面、飞书和金山预览结构。

## 源码与成品私密信息检查

Gitleaks 以脱敏报告扫描工作树中 2,720 份可跟踪文本、两条本地可见提交的项目自有文本、飞书回放夹具、随附的 cyber-record 源码快照及最终 HTML 解包结果，未发现明文凭据、令牌或私钥。两条可见提交仍保留原有的本机路径。当前文档已使用通用路径示例。最终 HTML 复核了 45 段文本与 10 份 WASM 资源，验证 Go Proto 工具及 Cyber record 编解码器已去除构建机路径，且封装字节与更新后的锁定摘要一致。[构建脚本](../build/build-native-codec.mjs) · [预构建输入摘要](../buildtools/prebuilt-inputs.json)

使用随机测试口令验证了仅设置域受保护的构建。两份 `dist/` 产物一致，口令明文未写入产物、构建日志或本机验证记录。验证记录在 Linux 上以 `0600` 权限保存。直接指定根目录 `index.html` 或经目录别名指定该文件均被拒绝。根目录发布文件通过两个授权域的空口令校验，Pages 从临时 Git 索引登记并复用相同字节。配置部署口令后，Pages 从本次口令生成待发布成品。[发布准备](../tools/pages/release.mjs) · [发布清单](../deploy/pages/manifest.json)

`test:auth`、`test:proto` 和 `test:conversion` 从正式成品通过，覆盖四种授权组合、项目 Proto 和录包导入转换。依赖验证通过 481 个 npm 归档及登记的原生输入。[授权回归](../analyzer/test/browser/access-check.mjs) · [Proto 回归](../analyzer/test/browser/browser-proto.mjs) · [转换回归](../analyzer/test/browser/data-conversion.mjs)

## GitHub PR 校验与依赖归档

本机通过 `npm run deps:offline` 安装，完整校验 481 个 npm 归档。模拟构建服务器的干净目录从登记的 HTTPS 来源获取 479 个缺失归档，随后通过离线安装、类型检查和四项 PR 测试。三条 Dependabot 原始补丁分别定位到 `postcss-selector-parser`、`postcss` 和 `cross-spawn` 的归档路径与清单不匹配，修正后的六个版本均使用工程相对路径。两个 GitHub 工作流通过 actionlint 1.7.12。[PR 工作流](../.github/workflows/validate.yml) · [归档回归](../tools/vendor/offline-deps.test.ts)

按上游发布修订从六份源码归档重建并核对源树摘要。Windows 版 Node.js 22.23.1 在 Wine 9.0 中通过 `execa` 和 `cross-spawn 7.1.2` 从 `PATH` 启动位于带空格目录的普通 `.cmd`，核对返回的脚本目录和参数。Edge 从离线成品加载合成录包后，通过成品内嵌的 Mermaid 和 KaTeX 渲染 `x^2`，核对上标。将离线成品登记后运行 Pages 准备入口，复用的首页与根目录成品逐字节相同。[归档清单](../third_party/manifest.json) · [发布清单](../deploy/pages/manifest.json)

在隔离 Git 检出中移开登记首页，预置已校验的 npm 归档缓存与 Emscripten SDK 归档，从空 `node_modules` 和空原生产物目录执行 Pages 回退构建。生成的首页为 **37,787,687 字节**，通过三种启动摘要检查。Edge 从回环 HTTP 的项目子路径打开首页并导入合成 MCAP，轨迹正常绘制。回退首页的 SHA-512 为 `698fdda7546dd90f075ccf102d18c2c2bc6b7efe7542c5c16f182628eebe4dda339adcc976bd963c288c144e524b6f038880c4db0bdd392d507336ab333ca482`。构建失败保留先前输出的行为通过发布回归。[发布回归](../tools/pages/release.test.ts)

## 静态站点发布

将根目录交付文件登记到静态站点发布清单后运行 `prepare`，输出的 `out/pages/index.html` 与根目录原件逐字节一致。用回环 HTTP 从项目子路径和显式 `index.html` 路径下载，两个响应的 SHA-512 均与清单一致。Chromium 149.0.7827.55 从项目子路径启动工作区，导入 7 个合成 MCAP 周期并切换到下一周期。[发布清单](../deploy/pages/manifest.json) · [托管配置](BUILD.md#静态站点托管)

在 Linux x86-64、Node.js 22.23.1 和 Python 3.12.3 上，从缺少发布清单、`node_modules`、原生预构建件及依赖缓存的 Git 检出运行 `prepare`。常规构建从锁定来源获取依赖并生成 **37,773,622 字节** 的首页。成品通过 `full`、`feishu` 和 `kdocs` 三项启动摘要校验。在 Chromium 从项目子路径复测，成功导入同一份合成 MCAP 并切换周期。本次重建的完整文件 SHA-512 为 `ec3a60fa5989c6fcfe28490db39e3647db4a1c5cd2e5e70aa257c6a1ebbf1f9a57e999d6c36935ac449a99258f4a64010f4727f3af2a1ee1cbe184f507df462d`。

`npm run check` 和 214 项单测通过。发布回归覆盖文档变更后的成品复用、成品缺失、源码过期、文件摘要不匹配，以及编译失败后保留上一次输出。GitHub 工作流通过 actionlint 1.7.7。GitLab YAML 和脚本语法检查通过，其引导步骤验证了 Node.js 22.23.1 归档并运行 npm 10.9.8。两平台的发布条件均通过默认分支最新提交和旧提交的本地模拟。远端 Pages 流水线与站点 URL 待目标仓库启用后验收。[发布回归](../tools/pages/release.test.ts)

## 三方归档和工具链统一

按 90 MiB（94,371,840 字节）扫描 Git 索引和三方归档。移除 6 个大归档及 1 个已忽略的 SRPM 副本，索引中达到阈值的文件数为 0，最大文件为 Vercel Blob 源码包（90,341,663 字节）。529 个库使用单层目录，npm 锁文件解析到 481 个唯一包。`vendor:verify` 校验了包身份、来源摘要和各宿主的 wheel。[归档规则](../third_party/.gitignore) · [版本清单](../third_party/catalog.json)

从空缓存联网下载 LLVM、Node、CentOS GCC libraries SRPM 和 WPT 的锁定归档，逐个核对 SHA-256。四个源树均通过离线恢复复核，随 570 项已验证输入导出到离线包。回归覆盖本地缓存复用、网络失效回退、旧包路径及摘要不一致。[下载与缓存测试](../tools/review/vendor-inputs.test.ts)

使用 Emscripten 7.0.0、LLVM `84ba7b37f02df5a5567e31a1bcfa0f607e578f12` 和 Binaryen 133 重建工程的 WASM 输入和 XZ JavaScript 解码器。主求解器和两个登记模型通过复建或数值回归。日志、录包转换、项目 Protobuf 和独立离线构建通过。esbuild 与 tsgo 在 Linux 完成 Windows x86-64 和 macOS ARM64 的交叉编译及 PE、Mach-O 格式核验。[SDK 锁定记录](../buildtools/wasm-tools.json) · [发布输入摘要](../buildtools/prebuilt-inputs.json)

全源码预检仍报告当前 Python 引导程序的摘要不匹配，以及未验证的上游源码配方。按迁移前的索引重新运行生产方输入检查，迁移前后均有相同的 27 个目标缺少上游锁定输入。[本机全源码预检](../out/linux-x64/release/full/status.json)

## 跨平台编译验证开关

在 Linux x86-64、Node.js 22.23.1、CPython 3.12.3 环境运行 `npm run check` 和 `npm test`，213 项单测通过。默认发布以会报错并写标记的 Docker 占位命令复验，生成了 37,821,892 字节的独立 HTML，标记文件未出现。显式启用后同一占位命令使构建在 Docker 预检阶段退出，预置输出文件内容保持一致。[Docker 失败回执](../out/platform-verification/runs/matrix-e1wz2z1p/matrix.json)

`verify.py matrix --offline` 复用锁定归档与镜像完成 10 个阶段。三平台 Go 工具及 C/C++ 求解器的 ELF、PE 和 Mach-O 架构检查通过。四组 WASM 输入的 Linux 和 Windows Wine 回放通过，状态最大绝对差分别为 `8.88e-16` 和 `2.78e-17`。Linux 的 56 个模块及入口回执和 213 项单测通过。Linux 与 Windows Wine 分别在各自的工作目录生成两份逐字节一致的 HTML。[断网矩阵回执](../out/platform-verification/runs/matrix-ifvmvbrd/matrix.json) · [Linux 应用报告](../out/platform-verification/runs/matrix-ifvmvbrd/app-linux-x64/app.json) · [Windows 应用报告](../out/platform-verification/runs/matrix-ifvmvbrd/app-win32-x64/app.json)

从发布入口显式开启验证后，10 个阶段全部通过，随后生成了 37,822,052 字节的独立 HTML。隔离工作区预置常规发布输入，以新镜像标签和空验证文件缓存开始复验。镜像构建复用宿主已有的 Docker 层，下载 13 项锁定验证输入。从归档还原 TypeScript 并核对源码树后，隔离工作区的 10 个阶段也全部通过。[启用后发布回执](../out/platform-verification/runs/matrix-4bcqe6ce/matrix.json) · [隔离环境回执](../out/platform-verification/cold-runs/matrix-9hgupewt/matrix.json)

从空缓存下载了锁定的 Linux Go、Linux 与 Windows Node 和 Linux Zig 归档。归档按登记的 SHA-256 核验，移除物化副本后从本地对象缓存离线恢复。独立 Zig 源码目标的输入准备从空目录下载并还原了已登记的源码树。损坏归档用例被摘要校验拒绝，带预置编译错误的临时源码快照返回非零状态并生成目标日志。Git 忽略检查覆盖 Zig 源码和 SDK、Windows Node 归档及矩阵产物。Zig 源码包本地保留，索引仅移除该归档。[编译失败回执](../out/platform-verification/compiler-failure.m0XqTl/results/runs/linux-x64-solver.json) · [忽略规则](../third_party/.gitignore)

`build:all -- --check --with-cross-platform-validation` 执行了本机预检。与变更前的入口对照，均有相同的 44 项阻塞，包括 Python 引导程序摘要不匹配和上游锁定编译输入缺失。[本机全源码预检](../out/platform-verification/full-preflight.xEuWuV/linux-x64/release/full/status.json)

## 障碍物俯视图视野与底盘方向

Linux x86-64、Node.js 22.23.1、Microsoft Edge 158.0.4370.61。`npm run check` 和 211 项单测通过。record、MCAP 夹具覆盖同刻反馈、0.2 s 等号、分包、档位冲突和空值。四份实包的 `test:obstacles:records` 得到 106、60、0、0 条候选。[档位用例](../components/analysis/obstacles/obstacles.test.ts) · [实包回归](../analyzer/test/integration/obstacles.mjs)

从离线成品运行 `test:obstacles`。`20261130132341.record` 第 123 帧显示倒车箭头，默认 X 范围为 −80～+20 m、Y 范围为 ±20 m。手动适配后 Y 扩至 −29.9～+426.8 m，可用键盘还原。全屏和退出全屏均保留当前视窗。合成 MCAP 核对无档位时 X 为 ±50 m、前进挡 X 为 −20～+80 m，以及地图视图的旋转投影。[浏览器回归](../analyzer/test/browser/obstacles.mjs)

根目录中文浅色桌面 1440 × 1000 的图表高 760 CSS px，报告配图为 1010 × 1012。`dist/` 英文暗色触屏 390 × 844 的图表高约 641.4 CSS px，报告配图为 340 × 912。两边均核对等米比例、原始坐标悬停和 ZIP 中的 PNG 引用。`test:help` 通过离线双语检索、焦点、来源提示和触屏手势回归。[视野和配图说明](features/obstacles.md#目标轮廓与七类规则)

## 启动诊断默认隐藏

默认成品打开时显示「正在打开网页…」和折叠的「无法打开？」。通过「设置 → 高级配置 → 启动诊断与预览提示」应用保存后，飞书或金山预览条在本页更新，启动阶段在刷新时按已保存的选择显示。使用 `--with-startup-diagnostics` 的临时成品复验默认开启及浏览器保存的关闭覆盖。记录按最终成品和临时构建各自的 SHA-512 保存。[设置与编译选项](features/access.md#启动诊断的显示设置) · [验收回执](../artifacts/startup-diagnostics/verification.json)

| 输入与场景 | 实际结果 |
| --- | --- |
| Edge 157.0.4341.60 与 WebKit 27.2，从离线 HTML 启动 | 普通成品在五个真实启动阶段显示通用等待提示。保存显示后可见详细步骤。开启诊断的成品在保存隐藏时，全程只显示通用提示。启动失败和错误口令仍出现可读提示。 |
| 390 像素窄屏、禁用脚本或宿主限制脚本 | 键盘可展开静态帮助。脚本启动前展开帮助时，通过整页 SHA-512 验证且保持展开。改动帮助正文后在解压前停止。 [静态帮助截图](../output/playwright/startup-diagnostics/static-mobile.png) |
| 两种引擎回放七种检查组合 | 原始、飞书和金山共 42 个基础入口回放，其中 24 个已启用项通过，18 个已关闭项在认证资源解压前被拒绝。已启用项的受控篡改用例均被拒绝。飞书和金山预览提示随显示设置生效。 |
| IndexedDB、标签页缓存和页面内存 | 对照三层的刷新行为，验证关闭值持久化、恢复构建默认值、放弃草稿，以及切换诊断时保留已加载录包的选中周期、固定对照和曲线坐标轴。分析 Worker 的重新配置请求数为零。 |
| WebKit 直接打开及同源重放 | 本地文件读取受宿主限制时显示操作失败原因。在本机同源入口，正常页面与金山结构均读取 501 个控制周期并完成转换。记录来自录制的宿主结构回放。 |

类型检查和 209 项单测通过。成品复验覆盖中英文、明暗主题、窄屏、键盘、双域口令、帮助及设置缓存。[启动与预览记录](../artifacts/startup-diagnostics/verification.json)

沿用离线启动计时探针，在同一台 Edge 主机交替各测五轮。计时从浏览器导航开始，到工作区可操作、最后一个首批资源结束且日志 Worker 首次回传。新进程首次打开的中位数从 1,100.9 毫秒变为 1,096.8 毫秒，普通刷新从 792.6 毫秒变为 791.0 毫秒，禁用浏览器缓存后刷新从 784.3 毫秒变为 799.1 毫秒。[启动计时逐轮数据](../artifacts/startup-diagnostics/startup-timing.json)

## 单文件网页全流程性能

在 Linux x86-64、Intel Core i7-14650HX 和 Microsoft Edge 157.0.4341.60 上，从本地 HTML 离线测试 1440 × 1000 桌面工作区。两版使用同一对 `20261123174725.record` 和 `20261123174725.mcap`，交替先后顺序，各测五轮。批处理取中位数，交互合并 30 次切周期或 80 次缩放取 P95。启动从浏览器导航开始，计至工作区可操作、初始资源请求结束且日志 Worker 完成首次回传。探针继续观察 1.5 秒并记录迟到的资源请求。两版成品和录包摘要见报告。[五轮汇总](../artifacts/workflow-performance/15d20da9d84c-8c2d9fd9c33e/summary.json)

| 用户操作 | 冻结版（毫秒） | 本版（毫秒） | 耗时降幅 | 验收目标 |
| --- | ---: | ---: | ---: | ---: |
| 新浏览器进程首次打开 | 2,160.5 | 1,093.1 | 49.4% | ≥25% |
| 普通刷新 | 1,823.4 | 789.6 | 56.7% | ≥25% |
| 禁用浏览器缓存后刷新 | 1,817.0 | 788.5 | 56.6% | ≥25% |
| record 导入至首周期绘制完成 | 2,934.5 | 2,492.1 | 15.1% | ≥10% |
| MCAP 导入至首周期绘制完成 | 4,972.5 | 3,601.6 | 27.6% | ≥10% |
| record 与 MCAP 叠加导入 | 6,576.2 | 4,981.5 | 24.2% | ≥10% |
| 全包统计查询 | 3,772.6 | 2,969.1 | 21.3% | ≥10% |
| 全包模块耗时查询 | 2,827.4 | 2,046.5 | 27.6% | ≥10% |
| 切周期至可见曲线完成（P95） | 75.0 | 64.6 | 13.9% | ≥10% |
| 缩放至新视窗曲线完成（P95） | 149.9 | 101.6 | 32.2% | ≥10% |
| record → MCAP 并下载 ZIP | 25,998.6 | 20,485.3 | 21.2% | ≥10% |
| MCAP → record 并下载 ZIP | 220,808.9 | 46,558.4 | 78.9% | ≥10% |

从导航开始立即导入到首周期绘制完成，record 用时 5.15 → 3.63 秒，MCAP 用时 7.09 → 4.64 秒，叠加导入用时 8.71 → 6.03 秒。从导航开始到转换 ZIP 下载完成，record → MCAP 用时 28.38 → 21.79 秒，MCAP → record 用时 223.20 → 47.86 秒。这些时间包含首次使用时的资源准备。

正式 HTML 从 37,197,286 增至 37,816,529 字节。启动时展开的工作区业务段从 69,628,571 减至 3,313,643 字节。导入阶段每轮采样的渲染进程 PSS 峰值取中位数，record 由 1,012 MiB 降至 900 MiB，MCAP 由 804 MiB 降至 732 MiB，叠加导入由 974 MiB 增至 1,076 MiB，升幅为 10.5%。

同一录包在新旧版的 23,405 个周期索引及 304,265 条来源关联摘要一致。全包与 430～450 秒窗口的统计和模块耗时共四个查询摘要逐轮一致。独立读取器逐条复核两个转换方向各 166,769 条消息，并复核真实分片拼接结果。成品回归另覆盖重复消息合并、ZIP 取消与重试。[索引与来源关联](../artifacts/workflow-performance/candidate-indices.json) · [实包转换](../artifacts/workflow-performance/checks-8c2d9fd9c33e/conversion-records.log) · [转换功能回归](../artifacts/workflow-performance/checks-8c2d9fd9c33e/conversion.log)

类型检查及 208 项单测通过。成品回归覆盖桌面中文、390 像素英文触屏、键盘、全屏图表与 SVG 导出、授权到期、缓存降级、项目 Proto、状态图和看板娘。英文窄屏的设置标题、帮助和关闭按钮同排显示。Edge 验证首次加载分析资源失败后可重新导入并绘制曲线。WebKit 直开文件时显示宿主的 Worker 本地文件读取限制，在本机同源入口完成了录包分析与转换。Edge 和 WebKit 的受限预览使用录制的附件外壳复测。[成品回归结果](../artifacts/workflow-performance/checks-8c2d9fd9c33e/checks.json) · [Edge 启动重试](../artifacts/workflow-performance/checks-8c2d9fd9c33e/startup-edge.log) · [WebKit 预览](../artifacts/workflow-performance/checks-8c2d9fd9c33e/preview-webkit.log)

## 空载滚动时保留录包入口

未载入数据时，向下滚动会逐步收起加载说明，加载框底部和「添加录包」按钮留在分析导航上方。窄栏高度取决于按钮实测高度和上下留白。返回页首恢复完整加载框。文件读取成功后释放窄栏占位，关闭数据集后恢复空载布局。[工作区布局](features/workspace-layout.md) · [滚动与文件选择回归](../analyzer/test/browser/section-navigation.mjs)

| 验证操作 | 实际结果 |
| --- | --- |
| 在 390 × 844 触屏视图下滑动并到达统计页底部 | 滚动位置为 2,804 CSS px。加载栏底边和导航顶边都在视口顶部以下 50 px，按钮占第 9 至 41 px，点击命中原按钮。[触屏页底](../output/playwright/unloaded-recording-strip-touch.png) |
| 在收起的加载栏用键盘打开和关闭文件菜单 | 在 1440 px 桌面和 390 px 窄屏上，打开前、菜单就绪和关闭后的滚动位置一致。Esc 收起菜单后焦点返回按钮。[桌面菜单](../output/playwright/unloaded-recording-strip-zh-CN.png) · [窄屏菜单](../output/playwright/unloaded-recording-strip-en.png) |
| 在窄栏轻触「添加文件（可多选）」并选择两份各含 4 个周期的 MCAP | 页头可继续追加，时间轴显示 8 个周期，导航顶部偏移恢复为 0 px。关闭数据集后窄栏恢复为 50 px，回到页首后加载框高度恢复为 337.59 px。 |

TypeScript 检查和 205 项单元测试通过。使用 `20261123174725.mcap` 的整站离线浏览器回归通过，覆盖十二个分析标签、快速跳转、放大按钮字号、加载和关闭数据集。中英文帮助和启动回归通过。

## 页头与加载框添加录包

在断网的桌面中文和窄屏英文页面中，页头和空载加载框各显示一个「添加录包」。两个入口共用导入选项和进度，菜单在所点按钮处展开。文件入口可多选，目录默认读取本层，在菜单中勾选「包含子文件夹」后可递归读取。工作区的页头随页面自然滚动。[录包会话](features/recording-session.md) · [浏览器交互用例](../analyzer/test/browser/section-navigation.mjs)

| 输入与操作 | 实际结果 |
| --- | --- |
| 在加载框勾选「包含子文件夹」，打开页头菜单，再从加载框多选录包 | 页头显示同一勾选状态，同时只有一个菜单展开。初次索引时两处按钮均禁用。成功后焦点回到页头按钮，关闭数据集后加载框按钮再次出现。 |
| 从加载框选择含本层及嵌套 MCAP 的文件夹 | 桌面和 500 CSS px 宽度下，关闭递归时载入 1 份文件、4 个周期，开启递归时载入 2 份文件、8 个周期。390 CSS px 下从加载框可唤起原生目录选择窗口。 |
| 打开 A，固定序号 51，选中 52。多选起始时间更早的 B、重复的 A、损坏文件和 C，再追加含 D 的目录 | 从 4 个周期增加到 12 个，再到 16 个。时间轴起点前移，主选仍为 A 的 52，固定对比仍为 51。重复和失败文件分别列出。 |
| 从页头打开实包 `20261123174725.mcap`，固定控制序号 22652，追加含 4 个周期的 MCAP，再次选择原实包 | 周期数从 23,405 增至 23,409，主选与固定项仍为 22652。376,611,054 字节的原文件按内容判重后跳过，周期数仍为 23,409。 |
| 在同一实包的轨迹预览页连续选择 12 个控制周期 | 最终选中最后一个周期，共发起 2 次周期读取，隐藏页面的 DOM 子节点变更为 0 次。 |
| 在转换清单中取消勾选 A，并手动加入一份录包，再从分析页追加文件与目录 | A 保留原勾选状态，手动文件仍在。目录条目带原始相对路径。 |
| 重选同名同内容文件、用损坏文件更换数据集、在索引中取消或关闭 | 重复选择和失败更换保留原数据。取消后可继续切换原周期。关闭后迟到的结果没有恢复数据集。 |
| 通过同一按钮分别用目录、文件更换数据集，再追加同名但内容不同的录包 | 两种更换方式均只载入所选集合。同名不同内容的两个来源可同时分析。 |

205 项单元测试、TypeScript 类型检查、启动、离线帮助和数据转换回归通过。窄屏文件多选使用 390 CSS px，目录选择器在该宽度验证键盘激活，实际目录提交另在 500 CSS px 和桌面验证。键盘展开菜单时，说明位于操作项下方。Esc 先收起说明，再关闭菜单并把焦点还给打开菜单的按钮。[桌面菜单](../output/playwright/recording-dropzone-zh-CN.png) · [窄屏菜单](../output/playwright/recording-dropzone-en.png)

整站离线浏览器回归通过。复验命令为 `npm run test:browser -- /path/to/century/data/20261123174725.mcap`。

独立源码安装回归通过离线安装、类型检查、单测、求解器、构建和访问控制。最后的组件迁移回归在 390 px 英文设置弹窗检查关闭按钮位置时失败。用改动前留存的成品复测，标题底部同为 99.95 px，关闭按钮顶部同为 107.95 px。[迁移回归断言](../analyzer/test/browser/workbench-layout.mjs)

## 控制误差与宽幅 SVG

从根目录中文浅色入口（1440 × 960）和 dist 英文暗色入口（390 × 844）离线打开 `20261202_control_error.mcap`。选中控制序号 342934，跟随窗口有 501 个控制周期。里程误差有 409 个有效样本，绝对值不超过 0.01 m 的有 323 个。CSV 与当前值按下表复核，单位为 degps。

| 车身航向速率误差 | 轨迹航向速率误差 | 最终指令前轴转角速率误差 | 最终指令后轴转角速率误差 |
| ---: | ---: | ---: | ---: |
| −0.016886 | −0.060415 | 2.189786 | 0.048147 |

- 在两种语言下从六个下载入口打开独立 SVG，并在相同主题、语言、数据和视窗下互换桌面、手机尺寸。画布宽度均为 1360，图位、报告高度和首条有效路径一致。控制误差全选有 13 个指标行和 43 个图位，关闭里程误差后为 12 行和 40 个图位。切换到 MPC 候选时，两轴转角和两轴转角速率保留缺测图位。用双文件长名称检查文件摘要和各控制流图例。导出与切换周期连续触发时，报告仍对应点击时的周期。[离线回归](../analyzer/test/browser/control-errors.mjs)
- 类型检查和 204 项单元测试通过。用合成控制帧验证跨 ±180° 的最短角差、SolveTime 与消息头时间的选择、记录零值、两种指令不同时的轴误差及应用零偏的必要性。窗口外前驱、重复消费和多文件同序号均通过单周期与区间对照。[误差测试](../components/analysis/statistics/control-errors.test.ts) · [区间对照](../analyzer/common/upgrade.test.ts)
- 整站浏览器回归使用 `20261123174725.mcap` 通过，核对 1,000 个全精度 SVG 采样点、窄屏抽稀后的原样本命中、轨迹视窗与暗色主题。仅配置控制消息源时，轴速率保留缺测并显示来源说明。[整站回归](../analyzer/test/browser/browser-upgrade.mjs)
- 离线帮助、英文窄屏障碍物配图回归通过。ZIP 内 PNG 可读取，窄屏图片为 340 × 438 像素。[帮助回归](../analyzer/test/browser/help.mjs) · [障碍物回归](../analyzer/test/browser/obstacles.mjs)

## 正式网页启动进度与完整性故障

Linux x86-64、Node.js 22.23.1、Microsoft Edge 157.0.4341.60 和 Playwright WebKit 27.2。以当前工程更新前的单文件为对照，直接打开本次根目录和 dist 成品，故障场景从同一发布文件或单独说明的受控构建重放。腾讯文档小程序的手机实测对象是参考工程的 `math.html`，用户确认单独导入后直接打开可运行。本分析工具的腾讯小程序入口仍待真机复测。[参考对话](codex://threads/01a23f99-51c0-77a2-bc9c-a780ea7d9e31) · [启动设计](features/access.md#启动进度与故障处理) · [阶段回归](../analyzer/test/browser/startup.mjs)

| 输入与操作 | 实际结果 |
| --- | --- |
| 脚本未启动 | 两种引擎分别在根目录和 dist 文件入口关闭 JavaScript，并用额外的 CSP 禁止脚本。0/5 中英文指引仍可读，提示从文件列表直接打开原 HTML，认证表单、工作区及 Worker 均未启动。390 × 844 窄屏无横向溢出。[静态指引](../artifacts/startup-feedback/static-mobile.png) |
| 正常启动 | 两种引擎从根目录和 dist 文件入口断网打开后均可进入工作区和设置。分别暂停实际大数据 SHA-512、认证入口的 XZ 实例化、凭据派生、业务解密和工作区配置恢复，页面依次显示 1/5 至 5/5。每次解除等待进入下一阶段。工作区准备完成前保持不可操作，随后「打开数据包」可用，启动状态收起。额外派发 DOMContentLoaded 后，整页摘要仍只计算一次。 |
| 摘要正确但脚本受限 | 对冻结旧版和新版施加只准相应启动脚本执行的同类 CSP，两种引擎的实际整页摘要均匹配各自的 `full`。旧版显示「文件校验失败」，新版显示「页面校验已通过，认证组件未启动」，均无 Worker。单独阻止工作区脚本时，新版准确提示工作区脚本未启动。[认证入口被拦截](../artifacts/startup-feedback/auth-entry-blocked.png) |
| 初始文档和资源故障 | 仅改静态打开指引会报告摘要不一致。摘要记录缺失会报告结构或校验记录无效，大数据摘要运算报错会提示无法计算摘要。读取错误语言偏好时错误已经可见。用合法外壳封装无效发布格式、损坏的认证 XZ 头、错误的业务解压长度，或在实际 AES-GCM 解密、授权初始化、工作区恢复处注入失败，均显示对应原因并停止。 |
| 口令、延迟和锁屏 | 将真实启动器安排在 load 之后执行，用独立口令的测试 HTML 验证一次启动。英文窄屏口令表单显示 3/5，错密可重试。在 5/5 暂停工作区，将授权时钟推进超过 168 小时，界面回到「等待网页口令」。释放旧请求后仍留在解锁表单，重新认证可进入工作区，设置仍需自己的口令。刷新后恢复有效授权，5/5 结束后按钮可用。[英文解锁表单](../artifacts/startup-feedback/waiting-password.png) |
| 编译组合与预览 | 七种非空组合分别回放原始、飞书和金山结构，两个引擎共 42 个完整页面入口。24 个已启用入口出现五个动态阶段并可使用，18 个关闭入口在 1/5、认证和解压前拒绝。另对已启用入口改写标题共 24 次，全部拒绝。默认与强制 JavaScript 构建均覆盖。飞书和金山各自匹配后出现对应警告，腾讯原样附件仍按 `full` 判定。[组合回放](../analyzer/test/browser/preview-shells.mjs) |
| 帮助与实包 | 从「帮助」按 `Tencent Docs` 或 `5/5` 可定位原始附件打开指引和启动故障说明。Edge 文件入口和 WebKit 本机同源入口使用同一 `mpc.mcap`，普通及金山入口均选到序号 26336、26337 并可回跳，501 个控制周期。ZIP 中 record 的 3,581 条消息、20 个有消息的话题与独立读取结果逐条一致。飞书采样仍限制 Worker，WebKit 文件直开仍受 Worker 本地 Blob 读取限制。 |

类型检查及全部 **201 项单元测试**通过。授权四种口令组合、Web Crypto 四条运行路径和离线帮助的成品专项通过。单独构建的完整性、认证和工作区三个入口均与本次 HTML 中的实际代码逐字节一致。SHA-512 仍采用 v3 三摘要，默认构建的各项值如下。整文件长度及摘要见本页顶部。[授权回归](../analyzer/test/browser/access-check.mjs) · [Web Crypto 回归](../analyzer/test/browser/web-crypto.mjs) · [帮助回归](../analyzer/test/browser/help.mjs)

| 本版启动检查 | 完整 DOM SHA-512 |
| --- | --- |
| `full` | `023160ee09c92c714aa6b8f28b5cda32282186b706d214f5ab9fc21f8099ceac012191bc976bd1d1aafcbcd125ec9380cd14004b221ea6a7a43c3f387220332c` |
| `feishu` | `52f50494ba1637e808dd8b4fc50d897867e6f2c5fed650d513d94495fedca1c3d44dbe856b06340d2f1d744b0ac91e3ae952e5b8d80c0fe8bbfd5d588240c777` |
| `kdocs` | `9eae7dda49e08f3596df711bc20282d5d20f64b48f24d0839252f45c8c6b61527f4f95e91e9bc5ca8f09165048c26cfe0847afb1d48427af5d5df4f2fec3de90` |

## 功能提示、信号词典与内置帮助

该次两份交付 HTML 各为 37,171,027 字节，完整文件 SHA-512 为 `541bc10c97cb9f562e8fa0e17801a6362a157a0f9a57116fbc0ddd022f44063dd2099f645c5d321d01931cb208cbc13005b5e4c43e45eea4bd5add49a8c6a479`。

正式 HTML 与 dist 副本逐字节相同。随包的中英文帮助包含 26 个章节，默认配置的信号词典有 254 项，其中 112 项为逻辑绑定。精简构建的目录有 25 章。两种构建均从断网文件入口打开并搜索 `station_error`，选中结果后正文定位到逻辑信号 `stationError`。

| 输入与操作 | 实际结果 |
| --- | --- |
| Edge 157.0.4341.60，1440 × 960 中文桌面和 390 × 844 英文触屏模拟 | 未加载录包时按原始路径检索，设置／转换／全屏帮助返回原处。保留设置草稿及全屏状态。真实转换 Worker 在帮助打开期间完成，返回转换窗口可见输出。保存自定义速度路径后检索到新路径。 |
| 320 × 568 竖屏与 568 × 320 横屏 | 搜索定位后，信号正文留在可视区域，正文和页面均无横向溢出，Esc 可返回工作区。 |
| 受控时钟与浏览器触屏事件 | 默认 999 ms 和 1,000 ms 时未显示，超过阈值后显示。短按切换一次；长按松手、滑移取消、多指取消和下一次短按均通过。长按导出没有下载，随后短按下载一个 CSV。 |
| 高级配置 | 触屏从 3.0 s 上滑一档到 3.1 s，再下滑到 3.0 s。12.3 s 保存刷新可恢复。0 s 立即显示，短按仍执行，超过 1 s 时仅展示说明。 |
| 两份独立 MCAP 与实录规划积分 | 地图坐标下的主选和叠加规划图例分别指向各自的文件。`20261123174725.mcap` 和同名 record 中，切换积分起点时保持控制周期和视窗；Esc 关闭后返回原说明按钮。 |
| 实录控制误差与设置恢复 | `20261202_control_error.mcap` 在中文桌面与英文暗色窄屏入口通过图例、选择项、字段及计算口径核对。设置缓存回归覆盖 IndexedDB、标签页缓存和页面内存，以及多窗口合并。 |
| 整站浏览器回归 | `npm run test:browser -- /path/to/century/data/20261123174725.mcap` 通过。核对中英文设置、状态机详情、积分起点、图表键盘操作、窄屏浮层、工作区与 dist 离线入口。 |
| 类型与单元检查 | `npm run check` 通过，`npm test` 全部 201 项通过，覆盖默认与自定义绑定、来源单位、双语词条及章节键。 |

[操作说明](features/help.md) · [帮助专项回归](../analyzer/test/browser/help.mjs) · [词典一致性](../analyzer/webui/help/help.test.ts)

## 完整性检查编译选项

正式发布使用默认的 `full,feishu,kdocs`，含看板娘。另通过正式构建脚本分别生成六份精简测试 HTML，覆盖命令行、环境变量和强制 JavaScript 后端。Microsoft Edge 157.0.4341.60 和 WebKit 27.2 各自回放原始页面、飞书附件采样和金山小程序采样。七种编译选择共核对 42 个完整页面入口，24 个匹配项进入工作区并可打开设置，18 个关闭项在摘要正确时仍拒绝加载。对每个匹配项再改写标题，两种引擎共计 24 次拒绝。拒绝时没有预览放行警告、认证表单、工作区或 Worker，也没有调用 XZ 的 WebAssembly 解码器。[选项定义](features/access.md#完整性检查编译选项) · [成品回放](../analyzer/test/browser/preview-shells.mjs)

| 构建启用项 | 原始页面 | 飞书内嵌网页 | 金山文档小程序 | HTML 字节数 | 完整文件 SHA-512 |
| --- | --- | --- | --- | ---: | --- |
| `full` | 正常加载 | 拒绝 | 拒绝 | 13,558,159 | `74ea91caabd95d4390af36a023d8903bf8e98a0afc15a4ada082dea77fb52f8265dab2e35357a78e5ae2d1f19f64facd15f29908c239667960a4b146da2fed37` |
| `feishu` | 拒绝 | 警告后加载 | 拒绝 | 13,553,214 | `7369b4b3ddb72cca0de4743c7fcd5055585bca3ddbc445a6a938f039d68df98413e588cadf0fba09ae269dc38a3739eb8f1758bc947ca79c74ff15221ad85efe` |
| `kdocs` | 拒绝 | 拒绝 | 警告后加载 | 13,558,231 | `9e09e554a2aa1ab25eff89df408541cff3abaff34cfdd4579093c646510a76ce58c7b284b602bfd6472bf3bf059e0e67443330b0f13f96bb9baf0e820c09d6f4` |
| `full,feishu` | 正常加载 | 警告后加载 | 拒绝 | 13,559,949 | `eff6df451e746a12f7e7abf777e77bc52366fa19c1aeb9bab294f55e2c606b7fc6dc84b9b30b5ed1efcfbb844d1caf4b595f94cfdb2e2e8bb547c7e4721860d2` |
| `full,kdocs` | 正常加载 | 拒绝 | 警告后加载 | 13,558,308 | `99d17fc2027fe6a1277c5c0e55d0b5c585d094835544201bbf15cbb84ec2f845b1d918f1b910b512672139158171e725ffea9a6a400f64d1b8f3e07e8d873eea` |
| `feishu,kdocs` | 拒绝 | 警告后加载 | 警告后加载 | 13,553,258 | `c9d0effba79c03bb90a4d59c6ed7dbcf3076f0f03e799505b7cd0d7c8732521d6150f395d1540ae50397150db7c36e4d88870f3f8db169bc312ca9c713c0e633` |
| `full,feishu,kdocs` | 正常加载 | 警告后加载 | 警告后加载 | 37,121,559 | `38c8c0e38b0fef00871233dbfd6f694c6d28c0db9d49299476a42af7f6d78de79f7f756432500104f315ef4f0bc70e850ceb8c20104cb184ca5c09c4c839faf8` |

- 文件缺省或旧配置省略 `integrity` 时启用全部三项。测试覆盖配置、环境变量和命令行优先级，命令行的空格与等号写法，以及七种集合的固定排序。通过构建入口传入空列表、未知名、重复名或重复选项，四次均报错退出，已有两份发布 HTML 与两域凭据文件的字节摘要均保持一致。[选项回归](../build/build-config.test.ts)
- 独立编译 `entry/integrity` 时，完整检查、完整加金山、默认三项生成不同入口。命令行 `kdocs,full` 与环境变量 `full,kdocs` 命中同一缓存。默认启动脚本与发布 HTML 中的脚本逐字节相同。对当前和上一版默认成品分别解密，认证入口 SHA-256 同为 `c92c4d2e0cc854aca9b52ffa18db4581cab01bc4d7be9dabc237baef99126aa7`，解密后的主业务包 SHA-256 同为 `c0f314dafd659616c9df9b1072312776e937f8d9c56cc492dd2fb4feeb676ce2`。[入口缓存](../build/targets.mjs)
- 默认成品的两种浏览器详细回放覆盖预览警告、隔离 iframe、双语、浅色与夜间、宿主拒绝 Worker，以及 WebAssembly 缺失和实例化失败。飞书采样限制录包和转换 Worker。WebKit 文件直开的 Worker 限制本地文件读取。Edge 文件入口及 WebKit 本机同源 HTTP 入口均从 `mpc.mcap` 读到 501 个控制周期，普通和金山入口各自导出的 3,581 条消息与独立读取结果逐条相符。宿主覆盖采用采样回放。[独立读取核对](../analyzer/test/integration/verify-conversion.py)

类型检查、199 项单元测试和网页与设置四种口令组合的成品回归通过。Web Crypto 专项覆盖原生、普通 HTTP、强制 JavaScript 和原生能力受限四条路径，配置与转换摘要一致，损坏的 HTTP 页面已拒绝加载。本次正式构建的三个内部 SHA-512 如下，整份文件的字节摘要见本页顶部。

| 检查 | 默认成品的 DOM 摘要 |
| --- | --- |
| `full` | `1fd0db9a3eb08f1d259f9f7e9e4ff9e8abf52ccf460d67b61f718b604d84236d5afd4a50f79e03f71cf4def453d0830dafaff6182c27ce129611c75f3efeeed7` |
| `feishu` | `61553b9ff3de2d4d241d00514ae477ea7e7e3512e4e875a55cf74dac151e3defe504ec6f84b774a1651d1b70004a36ab2c27fc2b3c069f1701770251575f63dd` |
| `kdocs` | `1e784503278a699c17dd4148976188d3f0d3a9e0d08a1bc2ce376d53549d2ab4d506264d2e348afbc81f288429170d587978b022582a5ea53963c8e655c43765` |

本轮全量审查登记 632 个构建目标、2,808 份来源和 16 项标准。外审仍有 54 项既有待复核事项，与上一份索引按目标及原因逐项一致。[本轮审查索引](../artifacts/review/cf5cd4d9dcadca046a405e5827b4f07e30c76880fed079ebb55eb413655014cf/all.json)

## 完整、飞书与金山启动检查

该次发布的两份 HTML 各为 37,121,639 字节，完整文件 SHA-512 为 `9689ff084885b3124d3cfc50d9d9f0c68ea02d5f7368a5e7ef06c5c250d089f9e8cbec28f745f9166de3d3a1546539293e641e8b08ad8565b71c8d8f40cdad61`。

Linux x86-64、Node.js 22.23.1、Chromium（Microsoft Edge 157.0.4341.60）和 Playwright WebKit 27.2。两种引擎用参考工程已采集的飞书网页附件、金山文档小程序结构回放本工程正式 HTML。宿主采样来自参考工程，工作区交互、错误拦截和录包转换来自本地成品测试。[功能设计](features/access.md#三种启动检查) · [浏览器回归](../analyzer/test/browser/preview-shells.mjs)

| 成品启动检查 | 本次构建的整页 SHA-512 |
| --- | --- |
| 完整检查 | `4679cac466286aba32ba4445e2f66470836e0f65bc25d463c54251776c6122d071a4c637edc8a114109a22683ac34d5ffd406be49b12ef2c63a38c48ce3164ab` |
| 飞书内嵌网页检查 | `f76087c3eddeac9eac389eb096e59df91c1dd43302a544f4666c0ad306d5df9a065be58969f15e5e452e6b3ae3f01b8c1092ae0f8c08878ca37c2b70f2642719` |
| 金山文档小程序检查 | `b3cf1b2429efb17859b56ba25d694eeb4a7fe336ec972015f0bd830674532ae52987a2afcdab3940799516336ff28492c04f6405960911f119d8783574b9004a` |

| 对照入口和操作 | 实际结果 |
| --- | --- |
| 普通文件与两个宿主预览 | 普通入口直接加载，预览警告为 0，运行日志记录 INFO。仅飞书或仅金山匹配时分别进入工作区和设置，每次加载发出一条对应的控制台警告。可用日志环境下金山结果为 WARNING。原生摘要路径只有一次大数据 SHA-512 调用，其值等于该环境的基线。 |
| 解锁表单与页首 | 以现有 Ant Design 网页和设置解锁表单、工作区语言与主题控件为参照。1440 × 1000 中文浅色可在输入口令前看到飞书提示。390 × 844 英文夜间的金山提示完整换行，仍可操作语言、设置与录包入口。两种预览均通过网页口令、设置口令和切换语言后的警告检查。飞书隔离 iframe 中可进入设置。[飞书解锁页](../artifacts/preview-integrity/feishu-unlock.png) · [金山工作区](../artifacts/preview-integrity/kdocs-workspace.png) |
| WebAssembly 与宿主限制 | 移除 WebAssembly 或令其实例化失败，金山结构仍能启动和打开设置。拒绝实例化的启动探测为一次。飞书采样 CSP 拒绝录包和转换 Worker，页面给出操作提示并结束等待。WebKit 文件直开时，Worker 能启动但无法读取本地 Blob，普通入口和金山入口都显示本地文件读取受限提示。 |
| 录包与导出 | 在 Edge 文件直开、WebKit 本机同源 HTTP 下用同一份 `mpc.mcap` 对照普通和金山入口。均显示 501 个控制周期，可从序号 26336 切至 26337 并通过回车跳回 26336。将默认选中的录包另存为 record 后下载 ZIP，四份解包结果的 SHA-256 均为 `d33ce929709dc5f367efbcf7588a3b86b3682f65a01c935166dce2461da0b901`。用工程锁定的 cyber_record 和独立 MCAP 读取器逐条核对 20 个有消息的话题、3,581 条消息的顺序、录制纳秒和原始载荷，顺序摘要为 `e60a74beb7f1bc75eaea74ec72a5b1cbb2b83675406b2ae527f999b4d4577e89`。[独立读取对照](../analyzer/test/integration/verify-conversion.py) |
| 损坏、跨版与旧入口 | 标题改变、单独删除 CSP、金山注释空格或位置改变、飞书 CSP／权限脚本／两处样式改变、业务密文改变均被拒绝。单独换入另一构建的飞书或金山摘要也被拒绝。上述路径均未调用 XZ 的 WebAssembly 解码器，未出现认证表单、工作区或 Worker。[冻结单摘要版本](../artifacts/state-diagram-validation/previous.html) 可正常打开工作区与设置。相同的飞书和金山改写均停在校验失败页。 |

类型检查与 **197 项单元测试**通过。独立构建的 `entry/integrity` 与正式 HTML 内嵌脚本逐字节相同。用归档的 Binaryen 110 重建 JavaScript XZ 解码器，其 SHA-256 与来源收据一致。本地依赖验证覆盖 512 个 npm 归档、三平台 Python wheels 及原生制品。授权四种口令组合、Web Crypto、数据转换与运行日志成品回归通过。并行跑浏览器时，日志专项英文窄屏用例有一次等待周期日志超时，在同一成品上单独复跑，两种语言均通过。[解码器收据](../third_party/xz-decompress/prebuilt/source.json)

| 隔离测试构建 | 字节数 | 完整文件 SHA-512 |
| --- | ---: | --- |
| 无看板娘、优先原生、网页与设置分别设测试口令 | 13,560,012 | `a68e0c98db042cbb631b6d8cc78399c5cffaabc720934b8473d7227187dd7ad36dc661784e216552201027a9a29a138180bffcb1f61d84063a9fb4cda2afaf91` |
| 含看板娘、强制 JavaScript、网页与设置分别设测试口令 | 37,120,191 | `336b46bcd828713545c8e4a0a6cd29c4416788505dec2ef70a68b0b2d0d6433fedd12fbe8ff5aa16179532929214f35b260b33d5f9a42ca5306eb3273ca44396` |

本次更新前的两份交付文件各为 37,086,082 字节，SHA-512 为 `edb38c52bf4bfdb315dcdbbf364ea31c207ebb38d2f26a1bb2671e199faed80047a8780bc492691bc831bb6ee307c194b59a9a5a5e47ce18674b08d52017c6dc`。

全量审查登记 632 个目标、2,808 份来源和 16 项标准，包含宿主采样、JavaScript XZ 制品与来源收据。54 项外审待复核事项与上一份索引按目标和原因逐项相同，外审状态为 Pending。[本轮审查索引](../artifacts/review/46bec9f35d9591be6b739467d3c3fb74a520c71754c0c43c77d5a314122aebcb/all.json)

## 障碍物信息、双时钟与证据俯视图

以 v1.0.0 感知问题检查器的原始 Worker 为规则参照，使用同一原始 record、默认参数和物理帧，与本工程的事件类型、目标 ID、触发帧、录制纳秒及各证据帧逐项比较。工作区交互以冻结的上一份正式 HTML（37,040,678 字节，SHA-512 以 `c7989a663300c359` 开头）的故障列表和轨迹预览为参照。新页支持浏览全部感知帧，X 轴竖直、Y 轴水平，地图及自车图保持等米比。[功能设计](features/obstacles.md) · [实包比对程序](../analyzer/test/integration/obstacles.mjs)

| 输入或操作 | 实际结果 |
| --- | --- |
| 单包七类检查与阈值试算 | `20261130132341.record` 有 601 帧主感知、601 帧配对预测、598 帧可做范围判定，8,710 条观测中 5,408 条在框内。与参考程序同样得到 106 条候选，分别为位置 19、航向 8、消失 7、过晚 6、动静冲突 55、预测线 11、缺速 0。目标 24176 在第 123 帧的录制纳秒为 `1796016233349483565`，独立 cyber_record 解码复算位移为 0.240599797 m、速度为零。网页将静止位移阈值从 0.2 m 改为 0.25 m 后，此项消失，总数降至 93。保存为默认后，刷新网页并重开同一录包仍为 93。 |
| 双时钟与独立翻帧 | `20261202_control_error.mcap` 的 1,200 帧主感知序号全为 0，1,200 帧均配到唯一同采样时刻预测，1,198 帧具备空间判定条件，共 60 条候选。控制序号 342934 按录包时间定位第 744 帧，按采样时间定位第 747 帧。页内退到 746 后可返回主轴对应的 747。 |
| 同源双格式与缺口 | `20261123174725.record` 与同名 MCAP 各有 4,676 帧主感知、4,676 帧可判定、0 帧同采样时刻配对、0 条目标观测、0 条候选。独立三帧无控制 MCAP 在第 2、3 帧生成缺速度事件。网页按包合并为一组后，Markdown 仍导出两条。另载入缺定义的主感知 record 及损坏同批文件，可定位成功文件并看到描述符提供方 `/near`。缺定位时仍可读原始目标，检测范围为未知。 |
| 坐标、图表与导出 | 从根目录中文浅色 1440 × 1000 及 dist 英文夜间 390 × 844 文件入口测试。水平刻度表示物理 Y，从左至右递减。竖直刻度表示物理 X，从下至上递增。默认自车朝上，G2 车身图元的屏幕高宽比与 15 ÷ 3.2 一致。切换地图后用已知目标顶点核对悬停的原始 X、Y。轮廓、检测框、预测线及放大的前后帧使用同一坐标变换。两种视口均用键盘操作缩放、还原和 Esc 退出全屏。 |
| 配图 ZIP | 手选配图和自动附当前帧均通过。独立读取器解开 ZIP，核对 Markdown 引用、PNG 格式及尺寸。第 123 帧目标放大图在桌面为 1010 × 679，英文窄屏为 340 × 438，标题完整显示原包名、帧号及 UTC+8 纳秒时间。 |

桌面入口的[检测范围](../artifacts/obstacles/zh-desktop-frame123.png)、[事件聚焦](../artifacts/obstacles/zh-desktop-focused.png)与[导出 PNG](../artifacts/obstacles/zh-desktop-export.png)分别保存。英文窄屏另有[检测范围](../artifacts/obstacles/en-narrow-frame123.png)、[事件聚焦](../artifacts/obstacles/en-narrow-focused.png)与[导出 PNG](../artifacts/obstacles/en-narrow-export.png)。

Linux x86-64、Microsoft Edge 157.0.4341.60、Node.js 22.23.1。类型检查通过，195 项单元测试通过。10 个相关模块与入口独立构建或复核通过。`npm run vendor:verify` 校验了 512 份 npm 离线归档及验收依赖。正式成品的长度及完整摘要见上表。[浏览器专项回归](../analyzer/test/browser/obstacles.mjs) · [独立夹具与边界检查](../components/analysis/obstacles/obstacles.test.ts)

两份交付入口均通过 `test:obstacles`。同时检查 12 个分析页及默认 8 个设置页。与冻结入口在相同录包、控制序号 727 上复核两种视口，共比较 36 个原有页面实例，轨迹、航向、速度 CSV 逐字节相同，MPC 实录复算用例的输入和结果一致。故障来源、运行状态组件以及设置中的消息源、标签布局和高级配置随新增来源或参数扩充，具体字段记入[同输入对照](../artifacts/antd-workspace-validation/browser-equivalence.json)。

临时 `--no-mascot` 成品为 **13,520,964 字节**，SHA-512 为 `9d9c82bb618068a8608f22001bb71dbc4b3557b80c0a38cd68804b944d5327ed7e04285dce8d12cf477159c6c8506cf85f241bc67a103b8f5091c4f9ebd1678c`。从该离线入口实际运行英文窄屏障碍物回归，核对 12 个分析标签、两种对时、三帧无控制录包、合并浏览时的逐帧事件导出、逐帧复核和配图 ZIP。

最终的两份加密成品还通过了整页浏览器回归。使用 `20261123174725.mcap` 的 23,405 个控制周期检查导航、旧版布局迁移、设置草稿、故障、轨迹图、运行状态和 MPC。进程正常退出。回归前后根目录及 dist 的 SHA-512 与交付表一致。[整页回归入口](../analyzer/test/browser/browser-upgrade.mjs)

项目 Proto 目录、兼容字段补充、刷新、取消及重新授权的成品回归通过。数据转换回归通过，设置缓存覆盖 IndexedDB、标签页缓存与页面内存的迁移、刷新、写入失败和草稿退出。

本轮全量审查登记 632 个构建目标、2,796 份来源和 16 项标准。`npm run review -- --all` 返回 1，54 项待核实事项与冻结版按目标和原因逐项一致，外审状态为 Pending。[本次审查索引](../artifacts/review/a0e289f581ea5abc24009c4252133e295f9fb03ee3426c52f27acc5f29a42dd4/all.json)

参考文档的原始 14 帧自测包和 ID 58296 所在原包未在已查目录找到，相关历史计数保留在参考文档。上述数值来自本机可读的实包和工程独立夹具。Windows 与 macOS 真机结果待补。

## 控制误差总览、逐项分布与曲线来源

Linux x86-64、Node.js 22.23.1、离线 Microsoft Edge。根目录使用 1440 × 960 中文浅色，`dist/` 使用 390 × 844 英文夜间。参照界面为更新前冻结的统计页区间查询、运行耗时页时窗、规划积分卡片及全屏图例。新增页首行放总表和三种单位的汇总趋势，每项明细按时序和分布配对。窄屏在同一指标内上下排列。两个新入口均检查全选、单项显隐、控制参考／最终指令切换、全包、自定义空时窗、单周期、缩放、键盘聚焦和下载。[桌面总览](../output/playwright/control-errors-zh.png) · [桌面明细](../output/playwright/control-errors-zh-detail.png) · [窄屏总览](../output/playwright/control-errors-en.png) · [窄屏明细](../output/playwright/control-errors-en-detail.png)

| 验收项 | 实测结果 |
| --- | --- |
| 同窗与同帧 | `20261202_control_error.mcap` 共 6,000 帧控制。序号 342934 位于 74.441961730 s，消费底盘序号 345213。前后各 5 s 闭区间有 501 帧，冻结版两个视口和新页都读到 409 个有效里程值。纵向、横向、两项航向及两项参考转角各有 436 个有效值。 |
| 全区间导出 | 用 MCAP 内嵌描述符及 Python protobuf 独立解码发布值，按消费头序号、时间匹配底盘，以每个物理控制周期为一行，对照正式网页导出的 501 行、11 列误差（含两种转角口径）。5,029 个有限值在绝对／相对容差 `1e-12` 内一致，482 个缺项均为空。 |
| 分布口径 | 窗内里程均值 −0.003374229 m、RMS 0.010826663 m、绝对误差 P95 0.027723794 m，在正式成品的累计图将指针定位至 0.01 m，实际读数为「绝对误差 ≤ 0.0100000 · 323 / 409 (78.97%)」。单元夹具核对直方图计数、面积、三角核积分面积、ECDF 重复值、零、常量和空样本。单图缩放后分母和总表一致。SVG 下载含实际直方图矩形、密度和累计曲线。 |
| 分轴口径 | 序号 342934 的前后轴车速误差 −0.073000／−0.070000 m/s。前后轴最终指令转角误差 0.188078°／0.153447°，参考转角误差 0.308048°／0.171458°。切换口径后总表和图例随之更新，两种口径在 CSV 各有独立列。 |
| 旧包与重复帧 | `20261123174725.record` 与同名 MCAP 各索引 23,405 个周期，序号 22652 前后各 0.1 s 的 10 行样本、误差和速度依据一致。项目归档 cyber_record 与 MCAP 独立解码的该控制帧及消费底盘 46455 逐字节重序列化一致。从 dist 成品直接打开原始 record，该周期的里程误差显示 −0.004404 m。行走模式缺失、最终选中 MPC 可识别速度别名，但两轴实测速度缺失，误差均留空。双文件夹具核对同纳秒重复周期、同文件优先关联、按物理 ID 选一帧及查询取消。 |
| 全站来源 | 在轨迹预览及全屏图例、轨迹序列、航向、速度、统计、运行耗时、MPC 和新页的图例或勾选项读取文件名、实际话题和字段。积分项在同一个算法浮层中显示。实包序号 341239 的空间插值和离线求解曲线分别列出 `references[][2]` 和 `states[][2]`。两个正式入口的专项回归均无外网请求或页面异常。 |

`npm run check`、`npm test`（184/184）及 14 个相关模块目标构建或缓存核验通过。`npm run vendor:verify` 核对 512 份 npm 归档及项目离线验收依赖。`npm run test:migration` 在两个入口遍历 11 个分析页和 8 个设置页。精简构建 `--no-mascot` 为 13,483,874 字节，SHA-512 为 `da3b3bc4b5be21e743d03395524dcd20f3adb6761fdb9df3d46ab3fb58a5f9bbf33365162e591cd44a01e21a95031281681fd3d08464aefc653e8f5adc067c99`，已通过离线控制误差及曲线来源回归。[成品回归](../analyzer/test/browser/control-errors.mjs) · [功能设计](features/control-errors.md)

最终根目录和 `dist/` 成品通过 `npm run test:browser -- /path/to/century/data/20261123174725.mcap`。完整浏览器回归覆盖旧版标签布局迁移、轨迹与积分交互、故障、时序与频谱、MPC 复算及离线 Worker。正式构建记录了第三方 Live2D Cubism Core 引导代码的两条 `suspicious-boolean-not` 编译警告。

本轮全量审查登记 630 个构建目标、2,781 份来源和 16 项标准。`npm run review -- --all` 返回 1，54 项待核实事项与前一版按目标和原因逐项一致。正式外审仍为 Pending。[审查证据索引](../artifacts/review/838b31ca260041ce60d6d59f9ae6ab73d118891f294a7b1cd1acb3b5abfe3cc9/all.json)

## Web Crypto 编译选项与普通 HTTP

Linux x86-64、Node.js 22.23.1、Microsoft Edge 157.0.4341.60。正式根目录与 `dist/` HTML 使用默认选项，网页和设置仍为空口令。另以独立 `--out` 文件验证双口令。同一份口令 HTML 先从本地文件打开，再由仅监听回环的 HTTP 服务以普通域名 `adpa-crypto.test` 提供。浏览器按该域名建立了实际的非安全上下文。[编译接口和授权设计](features/access.md) · [成品浏览器回归](../analyzer/test/browser/web-crypto.mjs)

| 运行入口 | 实测结果 |
| --- | --- |
| 原生与普通 HTTP | 1440 × 1000 中文桌面通过原生 SHA-512 和口令派生完成验证，刷新后网页与设置可分别恢复加密授权。390 × 844 的 HTTP 入口报告 `isSecureContext=false`，`crypto.subtle` 与 `randomUUID` 均缺失，网页和设置通过内置算法解锁。英文提示注明刷新后重新输入，夜间主题下的配置和转换操作正常。 |
| 强制 JavaScript | 本地文件中原生接口可用，窗口及执行转换的 Worker 所监测到的原生密码方法调用均为 **0**。网页及设置各自拒绝另一域的口令，刷新后分别要求重输。两条 JavaScript 认证路径在整个授权操作中打开授权 IndexedDB 的次数均为 **0**。时间推进至固定的 168 小时边界时网页重新锁定。 |
| 部分能力缺失与损坏输入 | 单独禁用原生 AES-KW 解封后，只探测一次解封能力，实际口令走 JavaScript，SHA-512 继续使用原生。单独禁用原生 SHA-512 摘要时，自检成功，口令仍走原生。在 HTTP 下修改 HTML 中的启动提示，自检报错，工作区未挂载。密文认证标签、附加认证数据和密钥封装不匹配由单测验证拒绝。 |
| 配置、转换与延迟加载 | 在原生、HTTP 和强制 JavaScript 页面间交换带 SHA-512 摘要的配置文件，通过导入校验。相同 record 输入在三条路径均转换为 ZIP 中的 MCAP，独立 Python 读取器核对两条描述符恢复记录与实际 schema 字节，所得 SHA-256 均为 `fe36082a8acd0acef5870ef8482b762302c8e86a4d979a0de937532537aebb0a`。强制 JavaScript 入口按需解开看板娘面板、列出 8 个内置模型，并启动角色渲染。 |
| 旧版与离线依赖 | 用原生与 JavaScript 解密更新前 36,994,000 字节成品的业务载荷、Worker、面板和 Hiyori 模型，所得内容逐项汇总的 SHA-256 一致。512 个 npm 归档通过校验。两个 @noble 2.4.0 源码目标用归档 TypeScript 5.9.3 独立重建，生成的 JavaScript 与类型声明逐字节匹配锁定的分发文件。 |

| 隔离验收成品 | 字节数 | 完整文件 SHA-512 |
| --- | ---: | --- |
| 强制 JavaScript，含看板娘，网页与设置分别设测试口令 | 37,026,977 | `010cec6b9fe97aa8bb5970ae7c9f5d2f4d8b057a45279a44cd3f0b65a96871d382b5885f9ac12628d0eacc40ad7229d1601ff177a3325e5112007003573a6993` |
| 默认优先原生，无看板娘，网页与设置分别设测试口令 | 13,466,956 | `ad8409f3fda71921da408dbede6b9e8545584387a300ca96616f36702cf2c6c6de84dbcd45cacbe22c1976b36be101fd20ed11339ad1e9a984f9f53723320586` |
| 强制 JavaScript，无看板娘，两域免密 | 13,472,087 | `f368b3fe49bc2aac82bea829512bd92b237726e801459acd130c4b0c20b1e8084ff1a33b28c425876b6ba678d9987406895c397202fb22ee6940b1f696476eb3` |

类型检查和 **181 项单元测试**通过。独立编译 `entry/integrity` 时，命令行强制 JavaScript 与环境变量启用原生生成不同的入口缓存。再次显式启用原生，复用同一内容地址。完整授权回归覆盖网页与设置空／非空口令的四种组合。独立临时目录从空缓存离线安装 npm 和 Python 依赖，完成类型检查、单测、求解器检查、构建、授权及界面迁移回归。[固定参数与加密向量](../components/security/security.test.ts) · [编译优先级回归](../build/build-config.test.ts) · [独立安装与构建](../analyzer/test/integration/standalone-check.mjs)

最终两份成品通过整页回归、配置缓存、数据转换、运行日志和看板娘回归。整页用例载入 `20261123174725.mcap` 的 23,405 个控制周期。设置保存后切页的回归改为等待目标控件可见，随后在同一成品与录包上通过。两个编译开关同时关闭时，从独立成品直接进入工作区和七页设置，浏览器监测到的原生密码方法调用为 0。[整页回归](../analyzer/test/browser/browser-upgrade.mjs) · [配置缓存](../analyzer/test/browser/settings-cache.mjs) · [录包转换](../analyzer/test/browser/data-conversion.mjs)

全量审查索引登记 629 个构建目标、2,772 份来源和 16 项标准。两个新增密码库均有锁定的上游修订、许可及可复验的源码构建方法。外审仍有 54 项既有待核实事项，已按目标及原因与上一份索引逐条核对。[本轮审查索引](../artifacts/review/0ff6dcfbe4071c24978734ceaf8dd622800bb312bc16c550ff4dad6402b314e0/all.json)

## 网页设置缓存位置与恢复

Linux x86-64、Node.js 22.23.1、离线 Edge 157.0.4341.60。根目录入口使用 1440 × 1000 中文浅色视口，`dist/` 入口使用 390 × 844 英文夜间视口。配置名称下始终显示当前缓存位置。对照「消息源与时间关联」的项目 Proto 状态行，两处均有状态语义，可通过原设置标签的键盘方向键定位。Proto 在选择临时目录后显示保留范围，配置管理在打开时即显示范围。窄屏说明自动换行，两种宽度的文字均位于弹窗边界内。[桌面](../output/playwright/settings-cache-indexedDB.png) · [标签页缓存](../output/playwright/settings-cache-sessionStorage.png) · [页面内存](../output/playwright/settings-cache-memory.png)

| 项目 | 实测结果 |
| --- | --- |
| 生命周期与旧版 | 写入真实 IndexedDB 后同标签刷新、关闭再开均恢复。本标签页缓存仅在同标签刷新时恢复。页面内存中的新修改刷新即丢失。旧版三组设置自动迁移，提示延迟 0、看板娘开关 false、偏移 0 均保留。另用冻结的旧版 HTML 从界面保存自定义配置名称，在同一文件位置升级后恢复该名称。 [冻结页面](../artifacts/full-width-validation/previous.html) · [缓存回归](../analyzer/test/browser/settings-cache.mjs) |
| 降级、回写与并发 | 在真实 IndexedDB 事务中模拟拒绝写入、配额错误与中止。回退后通过刷新及后续保存恢复 IndexedDB。两个同时打开的标签页分别修改配置名和提示延迟，恢复后保留本标签的待回写名称与另一标签的 0.3 s。旧标签缓存清理受限后再刷新，已回写的旧名称不会覆盖另一标签的新名称。连续切换主题和语言以及切换后立即刷新均恢复最终选择。 |
| 草稿与授权 | 放弃草稿后原设置可恢复。临时口令页面在内存模式下把解锁页所选英文带入工作区。将授权时钟推进至设置写事务到期，观察到事务中止，IndexedDB 和标签页缓存均未写入新配置。重新认证后可继续保存原草稿。[授权回归](../analyzer/test/browser/access-check.mjs) |
| 精简成品 | 临时 `--no-mascot` 成品为 13,443,936 字节，SHA-512 为 `4a8325ccb75259b81b244b1e6350d47b0ab52766cfc5b0f67fc38a567632c22d0643ca1dbbac95b2921605a97c6f7f22f5e6b85cc5afacea9aa971c1b4105a6c`。保留七个设置标签和位置提示。导入并应用含看板娘偏好的 v1 配置后，设置仓储中没有创建看板娘记录。[可选构建回归](../analyzer/test/browser/mascot.mjs) |

整页、授权、配置导入导出、项目 Proto、运行日志、看板娘以及 Ant Design 界面回归均通过。桌面与窄屏在同名 `20261123174725` MCAP 和 record 上各读到 23,405 个控制周期。积分起点选择后立即刷新仍恢复时间匹配，两个视口的快捷修改均触发 0 次 Worker 重配。两种界面各核对 10 个分析页、8 个设置页。[整页回归](../analyzer/test/browser/browser-upgrade.mjs) · [界面回归结果](../artifacts/antd-workspace-validation/browser.json) · [模型库与精简版结果](../artifacts/mascot-validation/browser.json)

类型检查及 178 项单测通过。存储限制和授权到期通过浏览器测试注入，三层存储读写、页面刷新及关闭均在离线成品执行。全量审查索引登记了 627 个目标、2,761 份来源和 16 项标准，仍有 54 项外审待核实事项，与上一版按目标及原因逐项一致。[功能设计](features/configuration.md) · [本轮审查索引](../artifacts/review/a0a06f9ae09919c7d367eed959103cce3dc55b5b46fa042cba9fd199a099586f/all.json)

## 控制参考、区间统计、资源限额和模型库事务

该轮两份成品各为 36,916,206 字节，SHA-512 为 `0fbba89b0a2bf0f546623fb007c92a9d6c0ca3ff09260317539b66f7eeceb2fa15cd0167c58cd4d9ba61377ceb62bf8abee3f26a61bcb694256584defb884746`。

Linux x86-64、Node.js 22.23.1。参照页面为冻结成品的轨迹预览、统计分析、信号映射与看板娘设置。两份正式入口来自同一次构建。根目录 1440 × 960、中文浅色与 `dist/` 390 × 844、英文夜间使用离线 Edge 通过相同的文件选择、控制序号回车、坐标切换、配置应用和导出动作。[成品回归](../analyzer/test/browser/reference-reconstruction.mjs) · [双入口导出摘要](../artifacts/reference-repair-browser.json)

| 项目 | 数据与验证结果 |
| --- | --- |
| 无依据的控制参考 | `20261130133041.mcap` 的 3,000 个控制周期中，6 帧的来源和匹配模式均明确不可用，64 帧为当前外部来源、匹配模式不可用。修复前两组分别重建 186 和 1,978 个有效坐标点，本次逐帧验证两组重建均为 0。旧版网页在序号 362921、362922 各导出 31 个有效点，新版两入口均导出 0 个。序号 362922 的轨迹序列卡片显示不可用，航向和速度 CSV 有效参考数均为 0，统计页的平面、纵向和横向位置偏差样本数均为 0，MPC 实录 JSON 中参考数组为空、来源为 `unavailable`。[四份实包回归](../artifacts/reference-repair-records.json) |
| 有效位置匹配 | 同包序号 363744 求解成功，位置匹配点缺少 `jerk_mps3`，时钟及坐标有效。三份入口 CSV 均有 31 个有效参考点，预测时间逐点一致，地图坐标最大差值 **0 m**。另用同一来源不可用的夹具检查航向、速度、预测域和 MPC。无参考快照时四处有效参考数均为 0，提供实录 ACADO 参考后均为 31。[周期适配与用例](../analyzer/session/core.test.ts) |
| 统计来源与配置生效 | 两个交错来源分别固定消费 100、200，两入口单看、合看均为 0 次规划更新。单元用例中另加入一次真实更新，准确保留 1 次。规划挡位映射改为倒挡后，直接应用与重新载入的 4 个地图航向均为 −180°，JSON 的逐点显示值一致。 |
| 物理顺序和缺点 | 同文件同纳秒的 12 帧按物理写入顺序 1～12 导出，单元用例同时核对所有前驱。三节点夹具中间缺 X，地图和自车坐标的参考 CSV 均保留 0、0.2 s 两个有效点和相应坐标。 |
| 压缩数据边界 | Zstandard 的两个合法连续帧共用输出预算，精确达限成功，长度过长、过短和超过 1 GiB 的预算均被拒绝。ZIP 用拒绝整体读取的 Blob 测试 Store、Deflate 和零长条目，单项 2 字节、总计 4 字节通过，合计预算降至 3 字节时中止。[录包回归](../analyzer/session/core.test.ts) · [ZIP 回归](../components/mascot/mascot.test.ts) |
| 模型库与授权 | 限制 IndexedDB 时，导入、选中和实际渲染的 Mark 模型 ID 一致。临时设置口令成品在解析期间到期后模型表和文件表均为 0，在写事务期间到期观察到 IndexedDB 原生 abort，两张表均为 0。再认证重试后得到 1 个模型、12 个文件。内存模式另测双模型批次在提交前取消时保留原库。[口令回归](../analyzer/test/browser/mascot.mjs) · [模型库成品摘要](../artifacts/mascot-validation/browser.json) |
| 兼容录包 | `20261123174725.mcap` 和同名 record 各读到 23,405 个控制周期。另核对 `20261202093331.record` 的 29,538 帧，其中 29,434 帧为当前外部规划时间匹配、104 帧为历史轨迹时间匹配。 |

**构建与专项验证。** `npm run check` 通过，`npm test` **178/178** 通过。离线归档校验通过。10 个受影响的模块或测试目标独立编译完成，8 个发布脚本和 4 个原生制品逐字节对照通过。桌面及窄屏迁移回归各核对 10 个分析页、8 个设置页和求解器。当前宿主为 Linux，浏览器使用离线 Edge，看板娘使用 SwiftShader。浏览器测试模拟存储限制和授权时钟，写入及回滚使用真实 IndexedDB。构建保留了锁定 Live2D Cubism Core 中两处既有的运算符优先级警告，内置模型与导入模型实际渲染通过。[编译入口对照](../artifacts/refactor/block-equivalence.json) · [验收用例](../analyzer/test/browser/access-check.mjs)

**整页回归。** 最终两份交付入口通过 `npm run test:browser`。使用可读的 Century 实包 `20261123174725.mcap`（23,405 个控制周期）完成实录段，并在离线 Worker 主解码器不可用时通过 JS 回退场景。检查涵盖预测图、统计、运行状态、耗时、MPC 快照与窄屏复算。四种口令组合、数据转换、项目 Proto 和迁移命令均以状态 0 结束。[完整浏览器结果及对应成品摘要](../artifacts/reference-repair-regression.json)

**精简构建。** 临时 `--no-mascot` HTML 为 **13,363,488 字节**，SHA-512 为 `cc6251ebae3347b4ee74708f2aea5e78acf3500127ecf16d2e7cff5b580475d8018c84ea429bb932ff34ecff97e5a184b344d1b0fb4a32478d93a077ebbd71c7`。成品中有 7 个设置标签，带看板娘字段的 v1 配置导入校验通过。正式含看板娘版本的长度及摘要见上表。冻结的修复前基线为 36,913,496 字节，SHA-512 为 `d8cbcb1c53a17cf16d3a17eab37892b93533aa84249cf4f1588b92c88317b7d092e60033485f28b42e6cf439fe7949ab3f30f85731a1df0974fac4a76b295501`。

**外审状态。** 本轮索引覆盖 627 个构建目标、2,757 份来源和 16 项标准。`npm run review -- --all` 返回 1，54 项待核实事项与上一版按目标和原因逐条一致，发布的功能回归与正式外审放行分别记录。[本轮审查索引](../artifacts/review/6d160c1afd574cc20df3e315c50e87e037894c529a333a1738b6a49081ce3b4d/all.json)

## 网页 Live2D 看板娘与编译期可选打包验收

Linux x86-64、Node.js 22.23.1、离线 Microsoft Edge（无外网、`offline: true` + SwiftShader WebGL）。参照界面为既有 Ant Design 设置弹窗（配置管理／标签页显示／日志／第三方组件与许可）、设置未保存离开流程及网页／设置双域授权。官方依赖归档自 `Live2D/CubismWebFramework@5-r.5`、`Live2D/CubismWebSamples@5-r.5`（全部 8 个官方角色）及 `Live2D Cubism Core 06.00.0001`（`csmGetVersion = 6.0.1`，支持 moc3 v1–v6，含 `Ren` moc3 v6），不包含任何 Cubism 2 兼容代码或 GPL-3.0 源码。[功能设计](features/mascot.md) · [离线浏览器回归](../analyzer/test/browser/mascot.mjs) · [回归摘要](../artifacts/mascot-validation/browser.json)

| 验收项 | 入口与实测结果 |
| --- | --- |
| 默认关闭与双阶段懒加载 | 根目录中文浅色 1440 × 1000、`dist/` 英文夜间 390 × 844 冷启动均处于关闭状态：`#mascotStage` 隐藏，`data-mascot-panel-loaded="false"`、`data-mascot-runtime-loaded="false"`、0 个 `<canvas>`、0 次外部请求。关闭态打开「设置 → 看板娘」触发阶段 1 加载（`panel-loaded="true"`、`runtime-loaded="false"`、0 个 `<canvas>`），列出全部 8 个官方内置角色；整理模型库后取消退出仍保持零 WebGL。开启开关并「应用并保存」触发阶段 2 加载，仅解密运行器与当前单个内置角色，随后创建单个 WebGL `<canvas>`。[设置页截图](../output/playwright/mascot-settings-1440.png) |
| 8 个官方内置角色与渲染 | 桌面入口依次切换并验证全部 8 个官方角色（`Hiyori`、`Haru`、`Mao`、`Mark`、`Natori`、`Ren`（moc3 v6）、`Rice`、`Wanko`）均进入 `running` 状态，采用 `breath-blink` 策略并驱动各自原生参数（`Hiyori` 等使用 `ParamBreath`/`ParamEyeLOpen`，`Wanko` 使用 `PARAM_BREATH`/`PARAM_EYE_L_OPEN`，`Rice` 驱动姿态与眨眼参数）。截图核对透明背景、正向朝向与右下角默认停靠（`right: 16px, bottom: 16px`），移动端 390 × 844 英文夜间模式横向溢出为 0 px。[桌面实拍](../output/playwright/mascot-hiyori-1440.png) · [窄屏夜间实拍](../output/playwright/mascot-mobile-dark-390.png) |
| 外部模型导入、Cubism 2 拒绝与待机策略 | 关闭态下离线导入官方 `Mark`（含 `Idle` 动作）ZIP 与去除了 `Idle` 的 `Mark` ZIP 成功写入本地模型库，支持重命名（`Mark Fallback`）、查看元数据详情、单删与清空；导入合成 Cubism 2（`.moc` + `index.json`）ZIP 被明确拒绝并提示仅支持 Cubism 3 / 4 / 5 / 6。启用后，含 `Idle` 动作的导入模型自动进入 `motion-first` 策略（`idleGroup="Idle"`、`activeMotions >= 1`），无 `Idle` 动作的导入模型自动回退至 `motion-fallback` 呼吸与眨眼策略。 |
| 10 页单实例共享、拖拽、暂停与释放 | 依次切换全部 10 个分析标签页，断言 `#mascotStage canvas` 始终为同一 DOM 实例。鼠标拖拽移动至新坐标后刷新页面仍自动恢复持久化位置，视口变化自动夹紧边界。模拟 `visibilitychange(hidden)` 进入 `paused` 状态期间 300 ms 帧数零增长，恢复可见后帧循环正常继续。关闭看板娘开关并应用后取消 `rAF`、调用 `WEBGL_lose_context.loseContext()`、移除 `<canvas>` 并隐藏舞台（`webgl="false"`）。 |
| 编译期 `--no-mascot` 开关与兼容 | 通过 `npm run build:no-mascot -- --out /tmp/adpa-no-mascot.html` 实测剔除构建：产物 **13,364,760 字节**（SHA-256 `5c3260ece8fb5b4e04ced3e85c1ad1d16c5183b41c510141992374bd017c6512`），`release.mascot` 为 `undefined`，离线浏览器核对仅含 7 个设置页、无 `#settings-tab-mascot`、无 `#mascotStage`、无 Live2D 许可文本，且导入带 `mascot` 字段的已签名 v1 配置 JSON 通过校验无报错。 |
| 回归与构建一致性 | `npm run vendor:verify`（510 npm + wheel + 3 个 Live2D 归档）、`npm run check`（0 错误）、`npm test`（**171/171** 通过，含 `mascot.test.ts`、`build-config.test.ts`、`security.test.ts` 与全部 49 份 `.gitignore` 校验）、7 个新增模块化目标构建、`npm run test:mascot`（双模式 3 场景）、`npm run test:migration`（10 分析 + 8 设置，中英双视口）、`npm run test:auth`（四口令组合＋锁屏恢复）、`block-release.mjs`（8 个独立编译入口含 `mascot-panel`/`mascot-runtime` 与 4 份原生资产逐字节一致）全部通过。 |

**受限项与整页回归。** `section-navigation.mjs` 与 `browser-upgrade.mjs` 已适配动态 7/8 设置页断言，完整通过 10 分析页与 8 设置页的页内快速跳转、拖放区、表单草稿与图表回归；由于本独立检出未挂载外部 Century 源码树（未设置 `CENTURY_ROOT`），`browser-upgrade.mjs` 在后续实录包段前中止（预期边界）。

**外审状态。** `npm run review -- --all` 登记 **627** 个构建目标、**2,755** 份来源与 **16** 项标准，外审状态 Pending，共 **54** 条待核实事项（原 53 条既有事项＋新增 1 条官方闭源分发库 `vendor/live2d-cubism-core@06.00.0001` 的 `published-distribution` 人工复核项；其余新增自有模块及 `live2d-cubism-web-framework@5-r.5`、`live2d-cubism-web-samples@5-r.5` 均零新增违规）。[本次审查索引](../artifacts/review/356d545e125261f72f69d576555c433ae808c7c7b5bc2d2638eefde17329d775/all.json)

## 默认 MPC 生命周期与停车边界

参考 Century 的 `controller/mpc_controller.cc`（SHA-256 `d64eca21580fbf6dfca544d69d28b7a99c918c5af529faad2893cfa32fe3fab8`）、`mpc_controller.h`、`control_cmd.proto` 和 `control_calibration.yaml`。核对时 HEAD 为 `801d3b53f`，工作树已将两类末点统一为严格小于阈值停车、达到阈值可按距离再起步。[状态定义与源码入口](features/runtime-state.md#默认-mpc-生命周期)

| 验收项 | 实测结果 |
| --- | --- |
| 默认状态与转移明细 | 根目录中文浅色 1440 × 1000、`dist/` 英文夜间 390 × 844，按相同操作对照更新前的冻结 HTML。两版均有六个状态、一个起点和 18 个方向。具备守卫 ID 的条件从 34 项增至 36 项，新增运动末点停车、近端换挡静止。控制和规划双卡在 320～2560 CSS px 核对节点、箭头及可见边界通过。 |
| 距离、优先级与旧证据 | 非运动末点 1.499 m 命中停车，1.5 m 不命中。运动末点 0.899 m 命中，0.9 m 不命中。换挡优先于距离。两入口均显示运动／非运动末点分别在 ≥ 1.0 m、≥ 1.6 m 时满足再起步距离要求，运动请求还须连续两帧同向确认。导入 `0e4ccb1d…` 显示非运动末点 ≤ 1.5 m 停车、> 1.6 m 再起步。导入 `414c1a46…` 恢复单一距离规则。[版本化边界用例](../components/analysis/runtime_state/state-events.test.ts) |
| 条件定位与证据不足 | 四周期 MCAP 夹具通过 Enter 选择运动末点停车、近端换挡静止两个已录分支，分别定位序号 2、3。导入版本不匹配的旧定义后保留三次状态进入，条件显示未知。实录 `20261123174725.mcap` 与同名 record 均确认控制 1106、1107、1119、1122、1248 五次状态进入，1248 显示「具体条件未知」。两个入口前后定位的阅读偏移均为 0 CSS px。[离线成品回归](../analyzer/test/browser/state-navigation.mjs) |

本次先从隔离构建验证 MPC 改动，类型检查及 163 项单测通过。共享工程随后发布了含并行看板娘功能的合并成品，工作区类型检查及 171 项单测通过。两份合并 HTML 逐字节相同，每份 **36,913,496 字节**，SHA-512 为 `d8cbcb1c53a17cf16d3a17eab37892b93533aa84249cf4f1588b92c88317b7d092e60033485f28b42e6cf439fe7949ab3f30f85731a1df0974fac4a76b295501`。以上状态机专项从这两个本地文件入口验证。实包用于复核状态进入，两个新增分支的执行证据来自夹具。

隔离构建执行完整 `test:browser` 通过。合并构建的状态机专项通过。合并后的整页回归在设置目录数量断言处停止，含并行新增的看板娘设置页共有 8 项，原用例预期 7 项。[设置目录用例](../analyzer/test/browser/section-navigation.mjs)

## 倒挡航向显示与原始字段对照

**成品入口与参照。** 根目录中文浅色 1440 × 1000 和 `dist/` 英文夜间 390 × 844 均通过离线 Edge 的文件输入、Enter 跳序号、坐标切换、悬停、CSV／SVG 和结构化导出。对照为改动前的冻结 HTML（SHA-512 以 `1b8179a245d87180` 开头），以及独立按录包内嵌 Protobuf 定义解出的规划和 MPC 字段。实录为 `20261130_control_error.mcap`（SHA-256 `88d1af2379e8a6f09c26ba82cdf144e46c669dc51969d922662af8fa68138f27`）及其原始 `20261130132341.record` 分片（SHA-256 `7ab9abe367359e75dcf2653385ca8d9f347fe8ea888ac58046cfee04534c1ee6`）。[成品回归与独立逐点摘要](../analyzer/test/browser/reverse-headings.mjs) · [75 点录包与两种坐标实测值](../artifacts/reverse-headings-340794.csv)

| 入口 | 复验结果 |
| --- | --- |
| 航向序列 | 控制 340794 实际消费规划 68160。首个可见点为规划点 [11]，预测时间 +0.002848 s。地图车身／轨迹为 +141.566957°／+134.569806°，自车为 +10.121786°／+3.124635°。两种文件、两份 HTML 均逐点核对 75 个时间、两角的录包值和显示值，车身减轨迹为 +6.997150°～+9.639408°。CSV 保留原始路径，单曲线悬停与导出一致。 |
| 统计分析 | 2.1～2.3 s 固定区间在地图中将该周期初始车头显示为 +131.445171°，自车中为 0°，同源定位为 −0.001004°，车身参考为 +10.121786°。坐标切换和用 Enter 跳至 340795 复用同一组样本。发布车身／轨迹误差仍为 +10.121786°／+8.014921°。CSV、JSON 和当前 SVG 通过对照。换挡夹具的地图车身曲线实际断为两段。 |
| MPC 分析 | 录包、目标、空间插值与复算四条可见曲线同页换坐标。相同 smooth 实验在冻结版及新版各执行 6 轮。逐份录包比较原始记录、有效输入、状态、控制量、参考、汇总及迭代的联合 SHA-256 完全一致。切换坐标期间额外求解请求为 0。 |
| 兼容及缺失 | 从成品读取逐点与旧版整帧定义、显式零、缺值、普通与斜行、缺失原点和旧 v1 的 90°／0° 偏移。地图 CSV 的连续角为 179°→181°，原始角为 179°→−179°。单元回归另覆盖方向冲突、静止、三个积分起点、XY 切线在方向缺失时仍可直接提供地图估算、原生自车字段和重建差值。另在英文窄屏成品中用 31 个挡位与控制速度矛盾的节点验证了地图估算、估算行原始值留空、自车保留求解方向以及设置页英文说明。 |

`npm run check` 通过，`npm test` 通过 **162/162**。录包集成读取 MCAP 97,650 条消息、6,000 个控制周期，record 分片 48,913 条消息、3,000 个控制周期，两者读取警告均为零。另以新版程序复跑原七包集成。五份输入的全部确定性字段一致，剩余两份倒挡输入的唯一差异为旧航向显示提示已移除。复验时将命令中的路径替换为本机录包、Century 检出和冻结成品。

```sh
node --import tsx --import ./analyzer/test/browser/release-test-hook.mjs analyzer/test/browser/reverse-headings.mjs /path/to/20261130_control_error.mcap /path/to/frozen.html
ADPA_RECORD_REPORT=/tmp/heading-records.json CENTURY_ROOT=/path/to/century npm run test:records -- data/20261130_control_error.mcap data/backup/20261130_error/20261130132341.record
```

**整页回归。** 最终成品执行 `CENTURY_ROOT=/path/to/century npm run test:browser -- /path/to/20261123174725.mcap` 通过，启动前与结束后的根目录及 `dist/` SHA-512 一致。固定统计时窗中，手动缩放后换主选周期保留视窗，默认适配时按新原点更新。中英文及两主题的既有页面、设置、CSV、SVG 和离线复算入口均完成回归。[整页用例](../analyzer/test/browser/browser-upgrade.mjs)

**外审状态。** Linux x86-64 的 `npm run review -- --all` 登记 620 个目标、2,720 份来源、16 项标准。外审仍为 Pending，与前一份全目标审查的 53 条待核实事项逐项一致。其中 18 条涉及上游源码、许可或构建方法，16 条涉及受控标准正文，16 条涉及独立条款清单，3 条涉及原生构建和功能等效报告。[本次审查](../artifacts/review/e54c9b4c6c96c4fbd596a010842180eba64344772f83193576bc87c587b18a4b/all.json)

**历史报告恢复。** 本次实包集成首次运行使用了默认报告路径，覆盖了七包历史报告。已使用归档的旧源码和原七份输入重建，各包排除三项运行测量后的 SHA-256 均与冻结的 `record-equivalence.json` 匹配。该清单现有的 `indexSec`、`cycleMs`、`peakHeapMiB` 为重测数值，原文件的逐字节 SHA-512 与新清单不同。[七包报告](../artifacts/record-validation.json) · [原七包确定性摘要](../artifacts/refactor/record-equivalence.json)

## 首页部署与首次使用说明核对

- 在无网络的 Edge 158.0.4370.61 中打开根目录成品，通过「添加录包 → 添加文件（可多选）」导入两个控制周期的合成 MCAP。出现「数据加载完成」后输入控制序号 42，按 Enter 跳转。在「轨迹预览」导出 CSV 和 SVG，重新读取后分别得到 93 行轨迹点和 1360 × 613 的图。帮助中搜索 `station_error` 得到三个「里程误差」条目，打开结果可看到原始字段。[首页步骤](../README.md#基本使用) · [录包夹具](../testing/fixtures/travel-fixture.ts)
- 用本地 Marked 与 parse5 渲染根 README 及 `docs/` 下的 Markdown，逐一检查相对链接和标题锚点。从功能索引可打开 26 份专题。使用网页的状态机文件解析器读入两份 JSON 示例和 Mermaid 示例，独立的 `.mmd` 文件与 Markdown 围栏得到相同转移。[功能索引](features/README.md) · [状态机文件与示例](features/runtime-state.md#状态机文件与示例)
- Pages 发布、状态转移证据和 MPC 模型限值的 9 项回归通过。运行 `node --import tsx tools/pages/release.mjs verify`，根目录 HTML 通过启动完整性及网页、设置两个空口令验证。[发布登记](BUILD.md#静态站点托管)

## 分功能设计文档核对

- 将索引中的 10 个分析页和 7 个设置页逐项与源码注册的名称、顺序和标签键比对，各设计页均链接到该键对应的实际页面模板。另核对录包、时间轴、曲线、转换和授权 5 项共用功能，22 份设计均可从索引直接打开。[功能设计索引](features/README.md) · [工作区模板](../analyzer/webui/resources/index.html) · [设置页注册](../analyzer/webui/settings/settings-tabs.tsx)
- 以工程本地的 Marked 渲染索引及设计共 23 份 Markdown，检查生成的标题和表格结构。逐一解析这些文档内的 251 处相对链接，包括源码、回归用例和章节锚点，全部可定位。另核对项目 README、开发约束与架构文档均可进入同一索引。
- 使用 Node.js 22.23.1 运行与文档数值口径相关的 14 个现有单测文件，共 71 项通过。覆盖轨迹一致性与积分、航向、速度、诊断、统计、状态、耗时、CiLQR、MPC、时间轴分段及图表关键点。本次交付为文档，浏览器实测沿用对应成品已有记录。
- 对现有根目录与 `dist/` 两份 HTML 重新执行 `cmp`、`wc -c` 和 `sha512sum`，逐字节相同，各 13,341,620 字节。该次文档核对时的 SHA-512 为 `1b8179a245d87180e98616d39de590bb3cda38576980e37d6988a632a5d3906aeb441b7a39aa2d7c4ce5ba02892c836471a45a4b57b2ffdc035ec15644f51ff0`。[交付文件](#交付文件)

## 曲线图缩放、全屏与时间轴成品复验

Linux x86-64、Node.js 22.23.1、Microsoft Edge 157.0.4341.60。从两个 `file://` 入口分别以中文浅色与英文夜间运行，鼠标、键盘与窄屏模拟触屏由 Playwright 驱动。用五周期合成 MCAP 控制曲线有无、控制状态和重规划原值，用 `20261123174725.mcap` 与同名 record 复验 23,405 个控制周期中的序号 22652。参照控件为原有的单轴及整图还原按钮、轨迹序列的另外两幅图、主时间轴滑块和「轨迹模式」胶囊。[专项脚本](../analyzer/test/browser/chart-display-controls.mjs) · [逐图读数、录包及成品摘要](../artifacts/chart-display-validation.json)

| 验收项 | 操作与实测结果 |
| --- | --- |
| 单图缩放与锁定 | 五键从左到右为缩放开关、还原横轴、还原纵轴、还原整图、全屏。默认悬停可查点，滚轮经过绘图区可滚动页面。开启轨迹 X 图缩放后，Y 图保持原刻度。关闭缩放后，滚轮、拖动、轴单击和绘图区双击均保留两轴。切语言及主题保留视窗，换周期后的刻度与同周期点「还原图表」一致，开启与关闭两种开关状态均已核对。 |
| 全屏时间轴与空图 | 全屏时隐藏 AEB、重规划轨和时刻按钮，保留滑块、坐标选择、周期与核心状态。实测快捷键、滑块拖动和时间／序号回车均可换周期。由有数据周期跳到无轨迹的第 5 周期只显示「退出全屏」，返回有数据周期恢复五键。Esc 恢复原图尺寸、滚动位置和按钮焦点，空图也可用退出按钮返回。全屏耗时分图所对应的组件随时间窗消失时，工作区自动恢复。[耗时分图回归](../analyzer/test/browser/timing-navigation.mjs) |
| 时间轴与重规划详情 | 时间轴顺序为加载状态、周期、录包时间、控制序号、控制状态、求解时间、轨迹模式、重规划、来源。重规划真、假、缺失各显示是、否、未知，对应琥珀、绿、灰。现行要求以悬停或 Tab 聚焦打开浮层，取代最初方案的点击展开。三个胶囊逐个聚焦时仅出现本项详情。桌面点击已悬停的胶囊保留浮层，窄屏单独轻触已收起的重规划胶囊后仍然收起。鼠标移入浮层可点「配置重规划信号」进入 `planningReplan`，移出或按 Esc 收起。悬停前后时间轴高度差在 1 CSS px 以内。[来源浮层截图](../output/playwright/meta-hover-popover-1440.png) |
| 全部曲线图尺寸 | 根目录覆盖七幅预测图、九幅统计图以及组件耗时分图和对比图。五种视口各有 21 组图表操作，每组均进入常规和全屏，含误差时序图复测及底盘耗时夹具。`dist/` 的英文夜间 390 × 844 实包另逐张测量 19 幅图。共 248 次尺寸核对，页面横向溢出均为 0 px，全屏图框上下沿与时间轴下沿、视口底部的偏差均在 1.5 CSS px 以内，常规图框均在可用高度内。[尺寸断言](../analyzer/test/browser/chart-viewport.mjs) · [全量浏览器回归](../analyzer/test/browser/browser-upgrade.mjs) |

**轨迹预览尺寸。** 表中高度均为 CSS px，取自同一合成夹具。常规 SVG 画布为 1200 × 460。全屏时，桌面 1440 × 1000 的时间轴高 121.55、图框高 878.45，英文窄屏的时间轴高 192.55、图框高 651.45。窄屏图例超出时可滚动，英文读数可折行。[桌面常规](../output/playwright/chart-controls-normal-1440.png) · [1080p 常规](../output/playwright/chart-controls-normal-1920.png) · [桌面全屏](../output/playwright/chart-controls-fullscreen-1440.png) · [窄屏全屏](../output/playwright/chart-controls-fullscreen-390.png)

| 视口 | 常规图框高度 | 扣除导航后的可用高度 |
| --- | ---: | ---: |
| 1280 × 720 | 476.83 | 534.45 |
| 1440 × 1000 | 469.16 | 814.45 |
| 1920 × 1080 | 653.16 | 894.45 |
| 2560 × 1080 | 874.45 | 894.45 |
| 390 × 844 | 266.33 | 475.45 |

**同周期计算与导出对照。** 在两种录包格式下分别打开当前成品与工程归档的冻结版，使用同一坐标系、开关与参数。冻结版车头向上，当前版车头向右。回归从每版轴名识别车辆横向，用 CSV 控制目标逐点校验图面，再比较物理跨度。序号 22652 的轨迹预览与轨迹序列横向跨度分别为 **0.012052 m** 和 **0.037824 m**，新旧一致。两版地图均按米等比例。同一入口语言和录包下，轨迹与速度 CSV 分别逐字节等价（SHA-256 相同）。航向 CSV 的 414 行变为 410 行。逐行核对确认，两条规划输出航向各裁掉预测域外的 −0.030385 s 和 3.009615 s 两行，其余行内容及顺序一致。七幅预测图的关键节点和导出 SVG 也通过回归。[冻结成品](../artifacts/state-diagram-validation/previous.html) · [实包轨迹回归](../analyzer/test/browser/trajectory-view.mjs)

**其他回归。** `npm run check`、153 项单元测试、510 个 npm 归档及已登记 wheel 和原生依赖校验、离线构建、`test:browser`、`test:auth`、`test:conversion`、`test:proto` 和 `test:logs` 均通过。授权测试覆盖网页／设置的四种口令组合。重规划、速度、运行状态、目录、耗时与导出由全量浏览器入口执行。冻结版与当前版各另做一轮性能脚本回放，每版 16 次滚轮操作均更新刻度，全包及 430～450 s 的统计与耗时四份查询摘要一致。

**外审状态。** `npm run review -- --all` 登记了 620 个构建目标，返回码为 1。与上一索引逐项比较，仍有 53 项既有证据待核验，分别为 16 项受控标准副本、16 项独立条款清单、18 项上游来源／许可／构建方法和 3 项原生平台证据。本轮功能回归已通过，工程外审仍待放行。[本轮审查索引](../artifacts/review/f9c2c9ac5d1bb9f8234715a8706da082ca0bd5eac33eb390f95d8a6a06adbf31/all.json)

上一轮同日验收的两份 HTML 各为 13,341,105 字节，SHA-256 为 `81e9d5a261f1ca4d5d02925edee5e271d15463be017b98deecc0a7499cef0c6b`，SHA-512 为 `2987a3b097079a12769257b28e176716e47e80ba7a62068bff7a5c4ad8330d56fa22a6ebcb6d1c583195806712a18e0c865dff95a5115670a247beceb220ec2e`。当时记录的预览画布为 1200 × 800，实包全量回归列为受限。本轮已在两个入口补验。

## 预测曲线首点与 0 时刻点（|t| < 0.05 s）统一显示验收

在根目录成品（中文浅色 1440 × 1000、`20261123174725.mcap`）与 `dist/` 成品（英文夜间 390 × 844、`20261123174725.record`）上，对照上一版离线成品（13,333,954 字节，SHA-512 `01ca884775c3dba5daf2c7eac1102313f3cf17a0df45d0b818b243684dd8842bfd1f30f214e494d51db40e2c95515b1183726bc8df062c2fbaac1c9c94575fe3`），以同一控制序号 **22652** 核对七张单周期预测图与导出结果。[基础策略](../base/util.ts) · [图表实现](../ui/chart.ts) · [单元测试](../ui/chart.test.ts) · [专项成品回归](../analyzer/test/browser/trajectory-view.mjs)

| 预测曲线图（序号 22652） | 标记首点数（`data-first-point`） | 标记 0 时刻点数（`data-zero-time`） | 说明 |
| --- | ---: | ---: | --- |
| 轨迹预览（未勾选完整规划） | 3 | 3 | 规划期望（`+0.0096 s`）、控制参考（`0 s`）、控制目标（`0 s`）均放大 1.75 倍 |
| 轨迹序列（平面 / X / Y） | 各 4 | 各 3 | 规划积分（默认 `x0` 起点 `+0.3296 s`）标为「首点」，其余三条同时标为「首点 · 0时刻点」 |
| 航向序列 | 8 | 6 | 两条规划积分标为「首点」，其余六条同时标为「首点 · 0时刻点」；移除预测域外遮挡节点 |
| 速度序列 | 4 | 3 | 规划积分标为「首点」，规划输出、控制参考与控制目标同时标为「首点 · 0时刻点」 |
| MPC 分析（空间插值复算） | 4 | 4 | 录包参考、录包目标、空间插值参考与复算控制目标均同时标为「首点 · 0时刻点」 |

- **完整规划与叠加对照。** 轨迹预览勾选「显示完整规划（含历史拼接段）」后，规划期望轨迹同时标出拼接起点（`data-first-point`，提示「首点」/「First point」）与 `+0.0096 s` 处的 0 时刻点（`data-zero-time`，提示「0时刻点」/「Zero-time point」），且 0 时刻节点坐标与未勾选完整规划一致。叠加周期 22653 后，三条轨迹来源均分别保留主选与叠加两套关键点。轨迹预览（`0.012052 m`）与轨迹序列（`0.037824 m`）横向总宽、地图等比例及轨迹/速度 CSV 摘要与上一版完全一致；航向 CSV 同步收口至 `[min(0, t_zero), horizon]` 预测域。SVG 导出与页面节点几何、`<title>` 身份完全一致。[桌面实录](../output/playwright/trajectory-lateral-1440.png) · [窄屏实录](../output/playwright/trajectory-lateral-390.png)
- **合成边界覆盖。** 四帧合成 MCAP 夹具验证：（1）超过 3,000 点的密集序列含 `-0.01`、`-1e-6`、`0`（缺 `y`）、`+1e-6` 时，仅取唯一最小误差有效点 `-1e-6`（等距取早，共 1 个 `3.5` 半径大点）；（2）2 mm 横向变化保持 0.01 m 总宽下限；（3）负时间零点 `-0.02 s`（下一节点 `+0.08 s`）在未勾选/勾选完整规划及轨迹序列、航向图中均命中 `-0.02 s`，时间横轴左界自动包含 `-0.02 s` 且大图标完整落入 `clipPath` 裁剪框；（4）严格边界 `±0.05 s` 不触发 0 时刻标记，仅曲线首点触发 `data-first-point`；切线估算菱形零点半对角线为 7 且完整落入裁剪框。
- **构建与全套回归。** Linux x86-64、Node.js 22.23.1 与离线 Edge 157.0.4341.60 通过 `npm run check`、153 项单元测试、7 个受影响模块独立构建、`20261123174725` 双格式实包集成回归、`trajectory-view.mjs` 双入口对照回归、`speed-series.mjs` 双入口回归及 `npm run test:browser` 全量离线浏览器回归。全量审查索引已更新，第三方源码树零偏差，待外审关闭项保持 53 项。[本次审查索引](../artifacts/review/c3de11a37f35696a7a71e79f4e8c0f175bfa1b309d9658e1d60723d95acca6bc/all.json)

## 运行状态 UML 图纵向排列与净宽适配

从加密 HTML 的文件入口在离线 Edge 中打开「运行状态」，双选控制和规划。以同一录包、周期、语言、主题及视口，对照修改前后两份页面。下表单位为 CSS px，内容宽度取图框的 `scrollWidth`。[修改前成品](../artifacts/state-diagram-validation/previous.html) · [同周期对照记录](../artifacts/state-diagram-validation/comparison.json)

| 视口与入口 | 图框净宽 | 原控制图／规划图内容宽度 | 现控制图／规划图内容宽度 |
| --- | ---: | ---: | ---: |
| 1440 px，根目录，中文浅色 | 978 | 2593／2413 | 978／978 |
| 390 px，dist，英文夜间 | 308 | 1564／738 | 308／308 |

- **框图及文字。** 在 320、390、768、1024、1440、2560 px 视口往返调整宽度。两张图的横纵溢出均为 0 px，标题实显 15 px。节点从上向下排列，文字落在状态框内，箭头及全部转移编号都在 SVG 边界内。整页滚动可读到末节点和转移明细。控制图有 7 个节点及 18 个方向，规划图有 9 个节点及 15 个方向，含 4 个恒假方向。[几何测量](../artifacts/state-diagram-validation/geometry.json) · [桌面图](../output/playwright/state-diagram-zh-CN.png) · [窄屏图](../output/playwright/state-diagram-en.png)
- **详情及导入。** 鼠标悬停、键盘聚焦和浏览器模拟触屏点按均显示状态原文、枚举和全部活动。空格或 Enter 选择状态，Esc 收起详情。含长标识、中文、表情、多个活动、自环及终态的 JSON 在窄屏按宽换行，可从详情读取省略的活动。宽屏下还核对了完整内容超过宽度时进入精简模式、宽度恢复后重新显示全部说明。[操作回归](../analyzer/test/browser/state-diagram.mjs)
- **周期与高亮。** 在 `20261123174725.mcap` 的控制序号 1106、1119、1248 对照原始值、状态字段、当前节点、已执行转移及转移表。两版均依次显示 `STATIONARY`、`STATIONARY`、`NORMAL`，该包三个周期的规划图均无当前节点高亮。用相同的四周期多组件 MCAP 夹具复核，第二周期的控制图同时标出 `OFF → STATIONARY`，规划图标出 `DEFAULT → PREPARE`。缺失状态、未定义值和禁用方向的显示也逐项一致。[同周期对照记录](../artifacts/state-diagram-validation/comparison.json)
- **滚轮及手势。** 光标位于图中，桌面滚轮使整页从 836 移至 1136 CSS px。390 px 视口中，从图内开始的触屏上滑使页面从 1289 移至 1554 CSS px。两种操作的页面横向位移、图框横向和纵向位移均为 0。触屏通过 Edge 的触摸输入模拟。[滚动实测](../artifacts/state-diagram-validation/scroll.json)
- **构建及回归。** 类型检查、148 项单元测试、完整离线浏览器回归及独立目录安装构建均通过。展开的底盘观测图包含 65 个状态和 64 个转移方向，边界与字号检查通过。MCAP 与 record 的状态导航均命中五个已确认的进入，键盘跳转阅读位置偏移均为 0 CSS px。独立目录从归档安装依赖，完成求解器、随机口令授权和 Ant Design 迁移回归。两份正式成品的长度及摘要见上表。[完整浏览器记录](../artifacts/state-diagram-validation/browser-regression.json) · [独立目录验收](../analyzer/test/integration/standalone-check.mjs)

全量审查已登记状态图源码和浏览器回归。第三方源码树摘要偏差为 0。53 项待外审事项的目标和原因与上一版逐项一致，涉及受控标准正文、独立条款清单、上游来源及平台等效性证据。[本次审查索引](../artifacts/review/0c0a3e5256f932609949ada81b1a9349f1b433f2f14c06184954a02266356590/all.json)

## 分功能模块 `.gitignore` 与离线归档保护验收

按工程分层结构升级根目录 [.gitignore](../.gitignore) 并为 `components/`（14 个功能与分析算法模块）、`analyzer/`（10 个架构子模块与 10 个分析页面）及 `base/`、`ui/`、`build/`、`buildtools/`、`tools/`、`testing/`、`config/`、`docs/`、`third_party/` 顶层（12 个模块）建立共 47 份 `.gitignore`。在隔离临时 Git 仓库（启用模拟全局 `core.excludesFile` 排除 `AGENTS.md`）运行 `git check-ignore -v`：全仓受控源码、配置、模板、`prebuilt/`、`native/generated/`、`buildtools/seeds/` 与 `third_party/` 离线归档共 0 项被误筛；根目录全局项（含本机 `.vscode/`）与 46 个子模块各自的代表性编译、转换、导出及容器镜像临时产物全部由所属模块 `.gitignore` 命中。本次变更不涉及页面或 Worker 运行时代码，根目录与 `dist/` 两份离线 HTML 成品保持逐字节一致（13,328,926 字节，SHA-512 不变）。通过 `npm run vendor:verify`、`npm run check`、148 项单元测试及 `build:target -- tools`，全量审查索引已收录全部 47 份 `.gitignore` 且第三方源码树摘要零偏差（待外审关闭项保持 53 项）。[忽略规则单测](../tools/review/gitignore.test.ts) · [审查索引](../artifacts/review/fa5a646765ca70624565c4e645a5d51c58442811dfcf17dc197757e85cb18ccd/all.json)

## 页头纯图标主题切换与工作台界面优化

以内置录包清单模板 [workbench.tsx](examples/antd/workbench.tsx) 的纯图标主题按钮与 Ant Design Layout 工作台为视觉参照，冻结改版前 13,327,100 字节的正式页面（SHA-512 `ab7ec22e7228a44f3a4c101ca6e9cf5a58aa5c669a8b406343f2d209ef9d6d6b6fa8e3a7d1d583df0db7b05ee6cf6a84e6d57c117e73ec4d18e204b6c1a45f22`）。在 Linux x86-64、Edge 157.0.4341.60 离线环境下从根目录（中文浅色 1440 × 1000）与 `dist/`（英文夜间 390 × 844）两份交付入口逐项核对。[修改前成品](../artifacts/ui-polish-validation/previous.html) · [同周期对照](../artifacts/ui-polish-validation/browser-equivalence.json) · [整页回归报告](../artifacts/ui-polish-validation/browser-regression.json)

| 验收维度 | 实测结果 |
| --- | --- |
| 纯图标主题按钮与页头分组 | 两份成品中 `#theme` 可见文本均为空字符串（`""`），尺寸为 32 × 32 CSS px，保留 `aria-label`（「夜间模式」／`Night mode`）与 `aria-pressed`（`false`／`true`）。浅色与夜间分别渲染月亮、太阳图标，悬停或键盘聚焦显示锚定气泡「切换到夜间模式／切换到浅色模式」（英文 `Switch to dark mode`／`Switch to light mode`）。桌面页头以垂直分隔线隔离业务操作组与语言／主题组，390 px 窄屏自动隐藏分隔线且从 1440 px 缩至 390 px 时整页横向溢出为 0 px。[浅色页头](../artifacts/ui-polish-validation/header-light-1440.png) · [夜间桌面](../artifacts/ui-polish-validation/home-dark-1440.png) · [夜间窄屏](../output/playwright/workbench-home-390.png) |
| 全宽壳层、导轨与弹窗排版 | 390～2560 CSS px 下页头、通栏拖放舱（展开 200／400／480 px、收起 56 px）、吸顶时间轴、184 px 左栏与 164 px 右目录外缘贴边 `[0, 0]`。文件摘要条与页脚对齐安全内距；时间轴消除滚动漏底；右侧快速跳转消除重复外边框竖线；十个分析页首行标题统一页眉分隔线；转换弹窗「开始／结束」保持单行排布；日志设置五项输入底边对齐；Ant Design 按钮保留原生单层焦点框。[桌面首页](../output/playwright/workbench-home-1440.png) · [故障列表](../output/playwright/upgrade-diagnostics.png) · [运行状态](../output/playwright/state-navigation.png) · [数据转换](../output/playwright/conversion-desktop.png) · [日志设置](../output/playwright/runtime-log-settings-zh-CN.png) |
| 同周期数据、导出与全链路回归 | 对照 `20261124151605.mcap` 及同名 record 的控制序号 727，两种视口共 34 个分析与设置面板的业务文本、控件状态及曲线几何全部一致，轨迹、航向、速度 CSV 逐字节相同，MPC 双后端目标值（0.0006375201662909239 与 0.0006375201662712797）一致。通过类型检查、147 项单测、实包 `20261123174725.mcap` 完整浏览器回归、转换与 ZIP、运行日志及四种口令授权组合。全量审查索引已更新（待外审关闭项保持 53 项）。[审查索引](../artifacts/review/eb45dee36854adf710b4a6a08f7bc8a70db78649affaa46c400943b9b3badc9b/all.json) |

## 正式页面全宽显示

以 Ant Design Layout 的页头和侧栏布局为参照。冻结修改前 13,325,458 字节的成品，在 Linux x86-64、Edge 157.0.4341.60 断网打开。根目录入口用中文浅色和 `20261124151605.mcap`，dist 入口用英文夜间和同名 record。两版均在默认映射和控制序号 727 验证，窄屏与触控使用浏览器模拟。[官方布局案例](https://ant.design/components/layout/) · [修改前成品](../artifacts/full-width-validation/previous.html) · [1920 px 原首页](../artifacts/full-width-validation/previous-home-1920.png) · [1920 px 新首页](../artifacts/full-width-validation/current-home-1920.png)

| 浏览器可用宽度 | 修改前时间轴每侧留白 | 本版时间轴每侧留白 |
| --- | --- | --- |
| 390 px | 10 px | 0 px |
| 768 px | 18 px | 0 px |
| 1440 px | 30 px | 0 px |
| 1920 px | 215 px | 0 px |
| 2560 px | 535 px | 0 px |

共测量 320～2560 CSS px 的 14 个宽度。空载时测量拖放区，载入后测量时间轴。页头、工作区、最左导航与最右可见栏的外缘均贴合实际可用宽度。390 px 与 2560 px 分别切换全部十个分析页，逐页测得左右外距和整页横向溢出均为 0 px，页面异常和外部请求均为零。页头切换英语后立即从 1440 px 缩至 390 px，语言菜单随选择框定位，整页横向溢出仍为 0 px。类型检查、147 项单测与完整离线浏览器回归均通过。在 1299／1300 px 边界复核了右侧目录的收起与显示。[完整浏览器回归](../artifacts/full-width-validation/browser-regression.json) · [边界实测](../artifacts/full-width-validation/edges.json) · [超宽屏原图](../artifacts/full-width-validation/previous-2560.png) · [超宽屏新图](../artifacts/full-width-validation/current-2560.png) · [窄屏新图](../artifacts/full-width-validation/current-390.png)

## 正式离线工作区双左栏

以录包清单模板的页头、按钮、表单和表格作为视觉参照，冻结改版前 13,365,141 字节的正式页面。基线 SHA-512 为 `3fd487e2ecb17ec83dc3c67ba4df5c3f012283a1a0d3616f4808fd871d0f8e8bbe75acdac753247dc4c8a900dc0b8af49541014caf463b44cef029bad6ce37cd`。两版用相同视口、语言、主题、文件、周期、字段映射和默认参数比较。[冻结成品](../artifacts/antd-workspace-baseline/autonomous_driving_performance_analysis.html) · [视觉参照](examples/antd/index.html)

| 入口 | 实测结果 |
| --- | --- |
| 分析主导航和设置分类 | Linux x86-64、Edge 157.0.4341.60 离线打开根目录中文浅色 1440 × 1000 及 dist 英文夜间 390 × 844。两处宽屏左栏均为 184 px，窄屏分析和设置的标签／正文实际分别为 370 px 和 354 px。单独把工作区和弹窗设为 991、992 CSS px，切换点均正确。触控「更多」、Esc 收起菜单、Home、方向键、设置脏草稿取消后恢复焦点和有数据时键盘切页均通过。两种入口均遍历十个分析页和七个设置页，页面异常与外部请求均为零。[逐入口报告](../artifacts/antd-workspace-validation/browser.json) · [桌面首页](../output/playwright/workbench-home-1440.png) · [桌面设置](../output/playwright/workbench-settings-1440.png) · [窄屏设置](../output/playwright/workbench-settings-390.png) |
| 同周期数据与 SVG | 使用 `20261124151605.mcap` 及同名 record，两份均有 23,892 个控制周期。选中控制序号 727，各自比较冻结版和本版，轨迹、航向和速度 CSV 的完整字节一致。两种视口下各有七个分析页的 SVG 几何或描边快照发生差异。英文窄屏的设置排序按钮改为上下箭头，保留完整的读屏名称。已从成品核对关闭和上下移按钮均位于可点区域内。逐页差异及导出摘要见报告。[同周期对照](../artifacts/antd-workspace-validation/browser-equivalence.json) · [旧轨迹页](../artifacts/antd-workspace-validation/baseline-zh-CN-trajectory.png) · [新轨迹页](../artifacts/antd-workspace-validation/candidate-zh-CN-trajectory.png) |
| MPC 复算与导出 | 控制序号 727 在相同参数下运行三轮。两版 acados 目标值均为 0.0006375201662909239，ACADO 对照值均为 0.0006375201662712797。导出的状态矩阵、控制矩阵以及各文件的录包结果摘要分别与冻结版一致。生产模型逐量上限的页面判定仍为「未验证」。[计算与导出对照](../artifacts/antd-workspace-validation/browser-equivalence.json) |
| 完整浏览器回归 | 从两份成品运行 `npm run test:browser` 通过。报告覆盖空载导入条与横屏高度、旧配置排序／显隐、最新周期、AEB 与重规划定位、故障导出同行对齐、耗时页阅读位置、曲线缩放及 SVG、UML JSON／Mermaid 导入和周期复算。状态图等待绑定完成后核对全部节点与转移。[完整回归报告](../artifacts/antd-workspace-validation/browser-regression.json) |
| 转换、授权、日志与项目 Proto | 转换专项从页面下载 ZIP 并核对条目，覆盖两种方向与跳过话题。四种网页／设置口令组合、到期后恢复工作区和草稿、日志浮窗和历史导出、项目目录选择与重新授权均通过。类型检查和 147 项单元测试通过。[转换回执](../artifacts/antd-workspace-validation/conversion.json) |

窄屏与触控使用浏览器模拟。以上同周期数值比较适用于列出的两份录包及参数。复验时设置 `CENTURY_ROOT`，运行 `npm run test:migration` 和 `npm run test:equivalence -- artifacts/antd-workspace-baseline/autonomous_driving_performance_analysis.html --workspace`。

## Ant Design 独立网页模板

[录包清单模板](examples/antd/index.html)由工程锁定的 React 19.3.1、Ant Design 6.7.2 与 esbuild 生成，包含 42 个有输出贡献的 npm 包的许可。成品长 **1,066,241 字节**，SHA-512 为 `6d7087173306927178d7917d7efeebf1cccd1e3d60f66987124d3808f3d10d567fc9896d88a6c92facea7c1cafeee624fcee19492f9b140d88a7f0d9755a8ddc`。

| 入口 | 实际对照与结果 |
| --- | --- |
| 页头与文件清单 | Linux Edge 157.0.4341.60 断网打开模板与产品「数据转换」。在 1440 × 1000 中文浅色及 390 × 844 英文夜间，以六条示例的文件名命名 MCAP 和 record 夹具，经产品「添加文件」核对，六个文件名和格式逐项一致。产品用复选框选择转换输入，模板用格式单选筛选表格。模板桌面显示四列，窄屏显示场景与文件、格式两列，抽屉可查来源、时长与话题。两种视口均无整页横向溢出，页面异常与 HTTP(S) 请求均为零。 |
| 筛选、详情与下载 | 主清单共六行，以方向键选 MCAP 后剩四行，再输入含首尾空格的大写 `SNAPSHOT` 只剩一行。切换英语与夜间模式后筛选保留。回车打开抽屉，Esc 返回原行按钮，JSON 下载与该行原始数据逐字段相同。空结果禁用下载，可一键恢复全部行。刷新恢复语言与主题。 |
| 数据口径与编辑 | 输入是 HTML 中的示例元数据。时长直接取 `duration_s`，静止单帧显示 0，泊车样例显示「未记录」。复制成品后替换内嵌 JSON，自定义工况可直接显示。空数组显示空清单，重复路径和 JSON 语法错误给出可读提示。 |

运行 `node build/antd-template.mjs` 生成示例，`npm run check` 检查类型，`npm test` 通过 147 项单测，`node analyzer/test/browser/antd-template.mjs` 从成品运行浏览器回归。[构建脚本](../build/antd-template.mjs) · [模板回归](../analyzer/test/browser/antd-template.mjs) · [参考页头](../analyzer/webui/workspace-header.tsx) · [转换输入清单](../analyzer/webui/conversion/conversion-panel.ts)

## Ant Design 迁移与原项目复评

| 验收对象 | 输入、实际结果和依据 |
| --- | --- |
| 页面与操作 | 根目录中文浅色 1440 × 1000 以 MCAP 打开，`dist/` 英文夜间 390 × 844 以同名 record 打开。分别遍历十个分析页及七个设置页，均定位到控制序号 727。两种入口都完成生产模型和二状态夹具的复算与导出，页面错误和外部请求均为零。[成品浏览器报告](../artifacts/ant-design-validation/browser.json) |
| 与原版对照 | 冻结 700,187 字节的旧成品。两种语言分别用同一录包、序号、主题和视口逐页比对。中文视口有 11 页、英文视口有 11 页的文字、控件结构或 SVG 与旧实现有差异，逐页列在报告中。轨迹、航向和速度三项 CSV 在各自语言下逐字节一致。[旧版快照](../artifacts/ant-design-baseline/baseline.json) · [逐页及 CSV 对照](../artifacts/ant-design-validation/browser-equivalence.json) · [同周期旧图](../artifacts/ant-design-validation/baseline-zh-CN-trajectory.png) · [同周期新图](../artifacts/ant-design-validation/candidate-zh-CN-trajectory.png) |
| 录包与转换 | 七份输入覆盖 3,000 至 102,005 个控制周期。排除索引耗时、单周期耗时和堆内存后，其余报告字段均与旧基线一致，含故障数量、消息明细摘要和事件时刻。另用指定 cyber_record 对照 record → MCAP 和 MCAP → record，各 24 个活动话题、166,769 条消息，均核对顺序和消息载荷。三段实包拼接对照得到 148,903 条消息、27 个活动话题及六项描述符恢复记录，跳过的空话题对应零条消息。[实包报告](../artifacts/ant-design-validation/records.json) · [逐录包对照](../artifacts/ant-design-validation/record-comparison.json) · [双向转换](../artifacts/ant-design-validation/conversion-reference.json) · [三段拼接](../artifacts/ant-design-validation/conversion-merge.json) |
| 生产模型 | 用指定的 `mpc_4ws.cpp` 重新生成 ACADO C 源码，求解器和积分器分别与工程中的生产源码逐字节一致。对冻结周期 23278，acados/HPIPM 的目标值为 0.011127794151966918，ACADO/qpOASES 为 0.011127793713819119。第 0 轮按输入权重预计算后的目标值与 13 项合计均为 2.374135040803349。验收报告逐状态、首控制量和目标值列出差值。生产模型尚无批准的逐量上限，结论为「未验证」。[数值记录](../artifacts/ant-design-validation/models.json) |
| 可替换模型与构建 | 从模型脚本、导出 C/H 和 ACADO C++ 生成器执行登记。使用同一版本的编译器和已编译 SDK，七状态三控制模型与二状态单控制模型各在不同生成目录独立构建两次，双方 JS/WASM 均可逐字节复现。二状态模型以有效零和非零初值比较两个后端。构建期显式映射临时生成目录，避免生成的 C 文件路径进入 WASM。[构建回执](../artifacts/ant-design-validation/model-builds.json) |
| 依赖与发布边界 | 锁定 510 个 npm 离线发行包。成品实际使用 198 个 npm 名称及版本，其中 193 个登记上游源码，一个登记工程锁定源码，四个登记发行包展开源。四个为 `@antv/expr`、`@rc-component/dialog`、`fastdom` 和 `lodash.throttle`。全部 510 个锁定 npm 版本中有 494 个登记上游源码，3 个登记工程锁定源码，13 个保留发行包展开源。41 个 TypeScript 声明包已将发布的每份声明逐字节匹配到上游修订。独立上游重编按实际回执计。本轮在 Linux x86-64 验证，Windows 和 macOS 的历史记录对应各自当时的成品。[依赖修订和来源](../artifacts/ant-design-validation/dependencies.json) |
| 性能与数值差异 | 离线 Edge 五次冷启动中位数，旧版 0.23 s，新版 1.76 s。配对录包五次交替测量中，record 建索引时的渲染进程 PSS 峰值中位数分别为 312 和 908 MiB。新版切换周期与缩放的 P95 分别为 64.2 和 45.8 ms。原优化目标满足 2 项（切换周期、曲线缩放）。全包频谱功率最大绝对差为 4.37e-11，耗时分位数最大绝对差为 1.42e-14。查询结构、非数值字段和行数逐项核对，报告保留两版摘要及各字段的差值。[启动测量](../artifacts/ant-design-validation/startup.json) · [性能与逐字段差异](../artifacts/ant-design-validation/performance.json) |

`npm run check`、147 项单测及完整 `test:browser` 通过。双域口令的四种组合、独立轮换、固定期限及草稿恢复通过浏览器回归。项目 Proto 的六项兼容测试覆盖仅项目定义、与内嵌定义合并、冲突和取消。[26 组浏览器回归](../artifacts/ant-design-validation/browser-regression.json)

Linux 已分别从工程归档构建 `native/record`、`native/proto`、`native/zip`。二状态模型另在临时目录从工程内的 acados、HPIPM 和 BLASFEO 源码编译完整 SDK，再离线生成 WASM 并验证非零初值复算。四轮模型也从归档的 ACADO 工具包源码重新编译生成器，生成的 C 源码和参考 WASM 与登记值相同。单独的 Linux 无网命名空间通过缺包及损坏检测、空缓存安装、类型检查、单测、双后端数值回放、加密构建、授权和离线页面遍历。[交付文件回执](../artifacts/ant-design-validation/delivery.json) · [原生编解码回执](../artifacts/ant-design-validation/native.json) · [无网络独立构建](../artifacts/ant-design-validation/standalone.json)

本轮登记 620 个审查目标。全量离线审查报告有 53 项待关闭，包括 16 项受控标准文本、16 项独立逐条复核、18 项第三方源码、许可或构建方法核验，以及 3 项原生源码平台验收。用于构建模型的 Tera 渲染器有三个宿主的上游二进制和摘要，其 v0.2.1 标签缺少许可正文。[全量审查报告](../artifacts/review/edaa58fa304825967352c905d8054e53333af4419c3cdf336b25dc54413281db/all.json) · [渲染器来源](../third_party/tera-renderer/source.json)

## 跨平台编译与依赖源码验证

本轮以根目录及 `dist/` 的同一份 700,187 字节成品为行为基准。两份文件的 SHA-512 均为 `29d52166f3cb833c7944205beed60a7fcc3719ab06db1c68a5b385b8e256906f99f7591e29b943ada61c2c4689db9887351ec0c50aea1bdce83f9ad82b7c6fd6`。自车横向总宽的验收下限为 **0.01 m**。Linux 与 Windows 的常规离线成品均使用锁定的 Node.js 22.23.1，在隔离目录重新执行加密构建，每次单独记录该次根目录与 `dist/` 副本的字节一致性和 SHA-512。[输入快照](../artifacts/platform-validation/2026-11-27/input-snapshot.json) · [结果汇总](../artifacts/platform-validation/2026-11-27/summary.json) · [验收证据包](../artifacts/platform-validation/2026-11-27/evidence.zip)

| 目标与执行环境 | 实际验证 | 结果 |
| --- | --- | --- |
| Linux x86-64，Ubuntu 24.04 断网 Docker | 从源码编译 esbuild、TypeScript 原生编译器、ACADO 和 qpOASES，编译全部 46 个应用模块和发布入口，执行类型检查、单测、整页构建及求解器回放 | 145 项单测全部通过。4 组数值回放通过。成品与基准在 Linux Edge 下的两种视口中一致。[模块回执](../artifacts/platform-validation/2026-11-27/linux-x64/modules.json) · [回放](../artifacts/platform-validation/2026-11-27/linux-x64/replay.json) |
| Windows x64，Windows Server 2025 Standard Evaluation，Server Core 26100.32230 | Docker 管理 KVM，来宾无网卡。在 NT 内核安装锁定依赖，从源码编译 Windows 工具和 C/C++ 求解器，再用 Windows Node 生成 HTML | 46 个模块及发布入口、145 项单测、原生求解器 4 组回放均通过。Windows 原生 Chrome Headless Shell 在两种视口完成 10 个分析页和 7 个设置页的成品对照。[原生回执](../artifacts/platform-validation/2026-11-27/win32-x64/native/guest.json) · [页面摘要](../artifacts/platform-validation/2026-11-27/win32-x64/native/browser.json) |
| Windows x64，Linux 上的 MinGW 和 Wine | 另行交叉编译并检查 PE32+ x86-64，在 Wine 执行 Windows Node 构建和求解器回放，再用 Linux Edge 比较成品 | 类型检查、成品构建、4 组回放和两种视口的页面对照均通过。[Wine 构建](../artifacts/platform-validation/2026-11-27/win32-x64/wine-app.json) · [Wine 回放](../artifacts/platform-validation/2026-11-27/win32-x64/wine-replay.json) |
| macOS ARM64，Linux 交叉编译 | 由 Go 生成 Darwin ARM64 的 esbuild 和 tsgo，用 Zig 0.15.2 编译两个静态库并链接求解器。逐个核验 Mach-O 文件头、入口和 macOS 加载命令 | 三个可执行文件和静态库均已生成。原生 Node 构建、回放与浏览器测试仍需 Apple Silicon 主机。[编译回执](../artifacts/platform-validation/2026-11-27/darwin-arm64/cross-solver.json) · [可下载验证包](../out/platform-verification/media/darwin-arm64/adpa-darwin-arm64.tar.gz) |

页面比较使用同一个 MCAP 夹具。中文浅色桌面为 1440 × 1000，英文夜间窄屏为 390 × 844，逐页核对文字、输入控件及 SVG 曲线。信号映射等待 Worker 返回当前样本值后采集。求解器逐轮核对返回码、工作集迭代数、KKT 与目标值，并检查全部 217 个状态值和 90 个控制量，绝对及相对容差均为 `1e-9`。另用 `20261123174725.mcap` 和同名 record 验证，两份数据均读出 166,769 条消息、23,405 个控制周期、零告警，故障、速度与积分坐标航向摘要相同。[真实录包结果](../artifacts/platform-validation/2026-11-27/record-pair.json)

**上游源码和逐库构建。** 通过 GitHub 固定源树、归档生产方配置与 esbuild 0.19.2，使用 TypeScript 5.9.3 重新生成 Vercel 代码。CLI Config 使用 0.3.4 的公开源码和已登记的历史回移补丁，OIDC 使用 3.8.5 的公开实现并按原构建脚本写入发布版本。原始发布提交仍未从公开记录确认。CLI Config、OIDC、CLI Exec 的 14、42、30 个生成文件均与锁定发行版逐字节一致，重新打包后的所有常规文件分别为 17、58、33 个，清单及内容全部一致。从空输出目录也能独立构建前两个包。Python zstandard 改用 wheel 配方，逐一核对的 97 个 GitHub 与 sdist 共有文件内容一致。[CLI Config 源码](https://github.com/vercel/vercel/tree/84878e532142f0ac584953695658b324eb9e5b80/packages/cli-config) · [OIDC 源码](https://github.com/vercel/vercel/tree/c628be7835e03a965b93e9cf9e2bd5ac2acbf5eb/packages/oidc) · [逐包证据](../artifacts/platform-validation/2026-11-27/source-build/packages) · [Python zstandard](https://github.com/indygreg/python-zstandard/tree/7a77a7510b8ce068e4a103d29aea1b5ec829d8b6)

**全源码整编。** 261 个登记版本中，183 个已有与源树和产物摘要匹配的 Linux 独立构建回执，较此前增加 11 个。实际执行整编时已从源码构建 Go、CMake、CPython、Ninja 和 Node。为 Binaryen 110 的 WAT 词法分析器补充整数类型头文件后，独立构建成功，`wasm-opt` 成功读取并写出有效的 glog WASM。随后用正式整编入口核对仍会调用上游 npm 构建脚本的库，发现 6 份锁合计有 1,717 个去重的名称及版本缺少本地匹配输入。六个独立入口实跑均返回对应的缺项数量。[独立入口核对](../artifacts/platform-validation/2026-11-27/source-build/confirmed-npm-blockers.json)

各库数量依次为 Foxglove WASM LZ4 128、class-validator 448、fzstd 23、libphonenumber-js 883、long 43、protobufjs 647。整编保留阻断状态，常规离线成品使用工程锁定的安装包。[整编报告及缺项](../artifacts/platform-validation/2026-11-27/source-build/full-source.json) · [逐库回执](../artifacts/platform-validation/2026-11-27/source-build/source-build-coverage.json) · [Binaryen 验证](../artifacts/platform-validation/2026-11-27/source-build/binaryen-smoke.json)

对 1,717 个输入逐版本读取发布元数据，其中 1,710 个给出 GitHub 源仓库，1,405 个同时给出完整的发布方 Git 修订。对其余 7 个仓库地址另查 GitHub，按发布提交与包清单确认并下载了 4 份完整源码，分别放入本地验证介质目录并附 README。另 3 份的原始发布修订仍未在所查 GitHub 仓库核实。fzstd 构建使用的 TypeScript 4.9.5 和 Terser 5.21.0 已核对公开标签及该提交的包清单。这些来源线索单独记录，逐库构建覆盖数以实际产物回执计算。[逐版本来源线索](../artifacts/platform-validation/2026-11-27/source-build/npm-upstream-origins.json) · [GitHub 核对结果](../artifacts/platform-validation/2026-11-27/source-build/github-mirrors.json) · [额外取得的源树](../out/platform-verification/media/upstream-sources)

**审查与环境。** 对新增的 C++ 回放程序使用真实 C++17 编译命令运行 Cppcheck 2.18.0，修正提前返回时漏关输入文件的问题，穷举检查报告零项。缺失文件、截断数据和尾部多余字节分别返回 3、5 和 6。[回放程序扫描](../artifacts/platform-validation/2026-11-27/review/replay/exhaustive.xml)

外审覆盖 309 个目标，目前有 36 项待关闭，包括 16 项受控标准文本、16 项独立条款清单、1 项第三方许可证原文和 3 项原生全源码平台证据。`is-node-process@1.2.0` 在 GitHub 声明 MIT，其公开历史和发行包中尚未取得完整的许可证原文。Windows Server ISO、两套可离线恢复的 Docker 镜像和 macOS ARM64 验证包保存在项目的 `out/platform-verification/media/`。[审查报告](../artifacts/platform-validation/2026-11-27/review/all.json) · [来源核对](../artifacts/platform-validation/2026-11-27/source-build/is-node-process-license.json) · [环境回执](../artifacts/platform-validation/2026-11-27/environment) · [复验命令](../testing/docker/README.md) · [微软原版介质](https://www.microsoft.com/en-us/evalcenter/download-windows-server-2025)

## 自车横向视野与预测零时刻节点

根目录成品在中文浅色 1440 × 1000 视口读取 `20261123174725.mcap`，`dist/` 成品在英文夜间 390 × 844 视口读取同名 record。两组均与上一版在同一视口、语言、主题、文件和控制序号 **22652** 下对照。上一版 HTML 为 699,510 字节，SHA-512 为 `54e0fe766dcc43df7acd78d9e7ba37ecfaf8d7752722d442f0d64637ac12cdfff56e8647ef83c6936b87a23a889c6f2e7eded972f1fb35c8125d6df3db4d1f78`。[成品回归](../analyzer/test/browser/trajectory-view.mjs)

| 自车平面图 | 上一版横向总宽 | 本版横向总宽 |
| --- | ---: | ---: |
| 轨迹预览 | 16.323894 m | 0.012052 m |
| 轨迹序列 | 25.392724 m | 0.037824 m |

横向总宽由轨迹 CSV 中两个目标节点的物理坐标与 SVG 中对应的绘图位置换算。两种录包格式的结果一致。横轴向左为正，前向刻度与上版一致。切到地图坐标时，两图的横纵每米长度相等。滚轮可将总宽缩到 0.01 m 以下，整图还原恢复当前周期的默认范围。弯道样例的横向极值为 2.0 m 和 2.6 m，默认总宽为 0.654 m。另一个样例横向只变化 2 mm，两张图均显示 **0.9960 至 1.0060 m**，总宽正好为 **0.0100 m**。[桌面实录](../output/playwright/trajectory-lateral-1440.png) · [窄屏实录](../output/playwright/trajectory-lateral-390.png)

预览、轨迹序列平面图和 X、Y 时间图各有 2 个大点，分别属于控制参考和控制目标。航向图有 4 个，速度图有 3 个，MPC 使用空间航向插值并复算后有 4 个。逐点核对各条曲线的圆点或菱形尺寸，只有有效零时刻节点放大到 1.75 倍。叠加周期 22653 后，两条参考和两条目标曲线各自保留零点。预览、航向、速度和 MPC 的 SVG 节点与页面一致，三种 CSV 的 SHA-256 均与上版一致。

超过 3,000 个规划节点的样例覆盖了负时间、恰好 ±1 µs、超出容差及零时刻缺坐标。轨迹三图均从完整数据中取到两个有效零点。航向切线估算的零点菱形半对角线为 7，其余菱形为 4，零点的描边完整落在 SVG 裁剪区内。

Linux x86-64、Node.js 22.23.1 和 Edge 157.0.4341.60 上通过类型检查、145 项单元测试、双入口专项及完整离线浏览器回归。首次整页回归的 npm 外层进程收到终止信号，浏览器测试仍写出完整报告。随后使用同一成品、录包和选择器直接重跑整套浏览器脚本，退出码为 0。两份成品的字节数和摘要见上方「交付文件」。[整页回归](../analyzer/test/browser/browser-upgrade.mjs)

全目标审查已登记本次源码及测试，覆盖 305 个目标。外审仍有与上版相同的 38 项待复核，包括 16 项受控标准副本、16 项独立条款清单、3 项第三方来源及 3 项平台证据。[本版审查清单](../artifacts/review/e388ccc86100fb4fc483f141d74796231c84343d8a06be4c93b8da17396d0ca1/all.json)

## 多候选描述符恢复

从离线页面选取 `backup/20261126_error1` 的三个原始分片。更新前网页引擎写出 148,723 条，跳过 180 条历史路由消息。本版默认拼接写出 **148,903 条消息、60 个频道、44 个 schema，跳过 0 条消息**。用指定目录的 `cyber_record convert` 处理相同输入，再用独立读取器逐条核对输出话题、纳秒时间、原始载荷及顺序，校验 CRC、包括空频道在内的描述符及各分片元数据。网页、当前参考 CLI 及此前的 `20261126_error1_verified.mcap` 有序消息流 SHA-256 均为 `84797ebf801814747c98d34fed225d7b9b545cd063f16e968dc4ec66f486c1b6`。[输入指纹与逐项结果](../artifacts/descriptor-recovery-validation.json) · [实包对照入口](../analyzer/test/integration/conversion-records.mjs)

| 原始话题 | 三个分片的判定 | 合并输出 |
| --- | --- | --- |
| `/century/routing_response_history` | 各用自身 60 条消息确认 `RoutingResponse` | 保留全部 180 条 |
| `/century/routing_response` | 各自复用同分片历史路由的 60 条证据 | 保留零消息频道 |
| `/century/routing_responses` | `RoutingResponses` 缺少同类型非空频道作证 | 整份输出仅报警一次，该话题原有 0 条消息 |

六条成功判定的完整 SHA-256、两版候选的六个来源话题、各证据话题样本数及判定方法，在参考 CLI、下载的 MCAP、转换窗口和 INFO 日志中逐项一致。被选中版本为 `dd3411b10f9a7e242fa5842a3ffa795a3a4eac921a9f6577bb40f754b82bf7e8`。另外只选历史路由，第一分片单独导出 60 条，逐文件导出分别为 60、60、60 条。只选空频道、绝对时间上下限均为 0 时，另存的 record 保留频道声明，窗口仍能追溯该分片的 60 条历史样本。三种附加输出的消息、原始字节及频道声明也与对应的 CLI 结果一致。

窗口对照同弹窗的「筛选与高级选项」，使用相同输入、主题、语言及视口，核对字号、字重、字体、颜色、指针样式、鼠标点选与 Enter 展开。中文浅色桌面 1440 × 1000、英文夜间窄屏 390 × 844 均通过。恢复明细在成功结果中默认收起，按分片分组，窄屏可换行。超过 512 字符的来源名完整出现在设置日志、浮窗、TXT 和 JSONL 中。清空后隐藏明细，下一次转换重新计数。[窗口与日志回归](../analyzer/test/browser/data-conversion.mjs) · [桌面截图](../output/playwright/descriptor-recovery-1440.png) · [窄屏截图](../output/playwright/descriptor-recovery-390.png)

旧五分片默认拼接写出 293,578 条（61 个频道、45 个 schema）。故障副本仅忽略 `/century/v2x_info` 的 1,360 条，其余 292,218 条与参考程序一致。旧包双向转换各 166,769 条，另两分片的去重拼接写出 40,735 条。Linux x86-64、Edge 157 下通过类型检查、145 项单测、整页及转换和日志浏览器回归、四种授权组合与独立无网络命名空间中的离线安装构建。与上一版交替五轮，冷启动和首次转换 Worker 激活中位数分别为 213.9 和 53.2 ms。[协议边界回归](../components/conversion/payload-validation.test.ts) · [转换边界回归](../components/conversion/conversion.test.ts)

参考 CLI 的 SHA-256 为 `9d4363a612acfb20ebd12a8770b70572595857a7c605a21c4779661edfd5ad48`。三平台锁均指向更新后的通用 wheel，按归档的固定时间戳独立复建后与锁定文件逐字节一致。Windows 和 macOS 本次仅核对离线归档。本次全目标审查覆盖 305 个目标，外审待办 38 项，包括 16 项受控标准副本、16 项独立条款清单、3 项第三方来源核验和 3 项平台证据。外审放行仍待复核。[本版外审记录](../artifacts/review/df873a1820f1a9164e8ff810b6dd2803d3e0004515269118c180ccd4e4c7afe9/all.json)。[源码与 wheel 摘要](../artifacts/descriptor-recovery-validation.json) · [风险追踪](review/traceability.md)

## 工程架构重构验收

本节保留首次重构的验收结果。后续独立构建和平台实测见[跨平台验证](#跨平台编译与依赖源码验证)。

在 Linux x86-64 复核了 Chromium 式目录迁移和离线快速交付。基线成品为 693,183 字节，SHA-512 为 `a12b6fbf8ac3ee21d9c5ad7a103a67052501297504ad8282af7ee9780eb1543e1ef179cea159cd6e03cc878fb77e7d642eec75c684db4ab0085b5fdab96a1180`。已冻结源码、配置、旧成品及 7 份输入的摘要。实际实现、构建与审查分别有独立结果。[架构](ARCHITECTURE.md) · [基线清单](../artifacts/refactor-baseline/files.json) · [验收汇总](../artifacts/refactor/summary.json) · [独立审查材料 ZIP](../artifacts/refactor/external-review-evidence.zip)

| 项目 | 实测结果 |
| --- | --- |
| 编译与离线启动 | 类型检查、137 项单测、48 个自有目标全部通过。Linux 临时无网络命名空间中，从独立目录和空缓存完成离线安装、类型检查、单测、加密构建及授权回归。[模块回执](../artifacts/refactor/module-builds.json) · [无网络复验](../artifacts/refactor/logs/standalone-no-network.log) |
| 分块与整包 | 六个独立编译的入口与本次发布 HTML 的对应脚本相同。分别使用与来源记录匹配的 Emscripten，MPC 与 glog 的 JS 和 WASM 均从源码重建并逐字节相符。qpOASES 先制成静态库再链接求解器。新增的录包解码器独立配方按生产者指定的 Emscripten 3.1.26 重建并核对发布文件。[逐项摘要](../artifacts/refactor/block-equivalence.json) |
| 界面 | 桌面 1440 × 1000 中文浅色及窄屏 390 × 844 英文夜间，在同一离线 Edge、同一输入及周期对照十个分析页和七个设置页。文字、控件状态及曲线几何摘要一致。日志的会话身份按当前会话语义比较。组装后的 HTML 模板、最终 CSS 和 v1 默认配置与基线逐字节相符。[34 个视图](../artifacts/refactor/browser-equivalence.json) · [模板、CSS 与配置](../artifacts/refactor/presentation-contracts.json) |
| 实包与导出 | 七份 record/MCAP 的新旧报告逐字段比较，确定性业务结果一致。单列索引耗时、周期耗时和堆内存采样。录包双向转换、求解器、项目 Proto、日志、四种授权组合和完整浏览器回归通过。[实包对照](../artifacts/refactor/record-equivalence.json) · [转换](../artifacts/refactor/logs/conversion-records.log) · [浏览器](../artifacts/refactor/logs/browser.log) |
| 精简 | 同一 clang-format 18.1.3 Google 口径下，自有产品有效行 25,466 → 25,459，至少 60 个相同词元的重复区域 2 → 0。未统一排版的物理有效行 15,823 → 15,909。统计包含 HTML、CSS 和自有 JSON，构建工具、测试和上游代码单列。[统计口径与结果](../artifacts/refactor/code-metrics.json) |
| 性能 | 新旧各五轮，完整查询和窗口查询摘要一致。双包导入的渲染进程 PSS 峰值中位数 451.5 → 399.3 MiB。本轮未达旧性能门槛的项目为 mcap, statistics, timing。保留构建期间的首轮结果以及单独复测结果。[构建期间五轮](../artifacts/refactor/performance-during-builds.json) · [再次交替五轮](../artifacts/refactor/performance.json)。 |

**全量源码编译尚未通过。** 共登记 257 个库和工具链版本，其中 172 个已有与登记源码和实际产物摘要匹配的独立构建回执，其余目标的最近失败或未核验状态逐项保留。Linux 全量入口当前在预检阶段指出 `@vercel/cli-config@0.3.1` 和 `@vercel/oidc@3.8.10` 缺少与发行版匹配的上游源码，工程内保留经 SHA-512 核对的发行包。其他上游项目仍有独立编译的依赖或配方待补。清单中的上游锁文件额外包数包含这些上游项目自身的开发用途。[逐库回执与缺项](../artifacts/refactor/source-build-coverage.json) · [整编实际退出结果](../artifacts/refactor/full-source-status.json)

**独立外审仍待完成。** Windows x86-64 与 macOS ARM64 已登记相应 wheel 和自举归档，缺少原生机器的编译及功能对照结果。项目方受控标准正文、逐条矩阵和独立复核记录仍待提供，`is-node-process@1.2.0` 的原始完整许可通知待核实。Cppcheck 2.18.0 在 MPC 宿主和 WASM 的 13 个编译单元上各报告 125 项，在日志 WASM 的 11 个编译单元上报告 10 项，包含风格、性能、警告和信息诊断。两次 MPC 扫描有重叠。原始 XML、编译数据库及源码摘要随报告保存。[审查及全部缺项](../artifacts/review/7f87733049d51c1d42a28d4a9d76cd1368c3a051e0e8651213292ad5856d3fb3/all.json) · [工程风险与证据](review/traceability.md) · [原生扫描](../artifacts/refactor/native-review/)

## AEB 段内等级切换与时间轴间距

按两份 MCAP 的内嵌描述符独立解码 AEB 等级及控制消费头，再与工具默认配置得到的来源序号、前后等级、段号、段内位置和每个实际消费周期逐项核对。下表的时刻数包含单次、段首、段尾和等级切换，同一帧兼有段尾与切换时计一次。[实包断言](../analyzer/test/integration/records.ts) · [逐帧结果及摘要](../artifacts/record-validation.json)

| 录包 | AEB 连续段数（含单次） | 列表时刻 | 升级 | 降级 | 实际消费切换帧的控制周期 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `20261119_loop.mcap` | 23 | 33 | 2 | 0 | 9 |
| `20261118_planning.mcap` | 35 | 80 | 14 | 11 | 120 |

桌面成品用手输控制序号与列表操作对照。AEB 151724 的 LOW → MEDIUM 发生在第 4 段段尾，控制 758884～758887 都标同一行，点击跳至 758884。161724 的 LOW → MEDIUM 发生在第 23 段段中，跳至 808893。窄屏成品在控制 164447 打开列表，可见 AEB 32940 的 MEDIUM → LOW，跳至首次消费的 164443。同包 AEB 39686 升至 HIGH，控制 198178 有实际消费头，随后的 198179～198182 只有有效时间关联，列表跳至 198178。

两份输入的 SHA-256 分别为 `52d4b5ea1c31220e73632aff3a142eeb59de6f7f9773382c6f44bc3597f135e9`（20261119_loop）和 `d35daae3f12d2c107eabfdac69bba7b6d71970f6d606b0bcf80f51cfd4b88d97`（20261118_planning）。

在同一合成 record、同一控制周期及默认映射上，对照上一版 692,400 字节的成品。桌面为 1440 × 1000 中文浅色，窄屏为 390 × 844 英文夜间。用 SVG 边界测量图形，用实际命中元素测量点击行，用原生滑块截图的着色像素定位圆顶。两份成品的结果相同。[桌面时间轴](../output/playwright/timeline-level-changes-1440.png) · [窄屏时间轴](../output/playwright/timeline-level-changes-390.png)

| 项目 | 上一版 | 本版 |
| --- | ---: | ---: |
| 每行点击高度／双行总高 | 20／40 px | 16／32 px |
| AEB 图形底边至重规划图形顶边 | 12 px | 4 px |
| 最下方图形底边至滑块圆顶 | 8 px | 4 px |
| 图形高度／滑块直径 | 8／16 px | 8／16 px |

仅显示 AEB 或仅显示重规划时，图形到滑块也均为 4 px。上、下三角分别对应升档、降档，段尾组合图形左右两侧均命中同一个按钮。核对了重复 LOW → HIGH 在同一段内能分别选中、等级保持时标首尾、段尾降级合为一行，以及无控制周期时的原始时刻。两行各自的上下边缘、鼠标拖动滑块、触屏点选和键盘定位均已覆盖。305 项的合成列表中，选中控制 1200 可直接看到本段再次 LOW → HIGH 的 AEB 1400。切换字段映射后再恢复，仍定位同一条来源帧。窄屏为离线 Edge 触屏模拟。[桌面时刻列表](../output/playwright/aeb-level-change-list-1440.png) · [窄屏时刻列表](../output/playwright/aeb-level-change-list-390.png) · [成品回归](../analyzer/test/browser/replan-timeline.mjs)

Linux x86-64、Node.js 22.23.1、Microsoft Edge 157.0.4341.60 下，类型检查、135 项单测和 7 份实包回归均通过，7 份输入的读取警告均为零。完整离线浏览器回归使用独立临时配置复跑通过，退出码为 0。两个交付入口已用 `cmp`、字节数、SHA-256 和 SHA-512 核对。

## 按钮执行耗时、消息源角色宽度与组件许可分隔

离线 Edge 157.0.4341.60 从两份交付文件直接启动。根目录在 1440 × 1000 中文浅色视口读取 `20261123174725.mcap`，`dist/` 在 390 × 844 英文夜间视口读取同名 record，均得到 23,405 个控制周期。两者使用相同映射和参数。以下是一次专项运行的实测值，窄屏由桌面浏览器模拟。[日志专项](../analyzer/test/browser/runtime-logs.mjs) · [界面和耗时核对](../analyzer/test/browser/action-performance.mjs)

| 操作与计时边界 | MCAP / 中文桌面 | record / 英文窄屏 |
| --- | ---: | ---: |
| 点击「打开数据包」至当前周期和可见页面就绪 | 3,708.8 ms | 1,531.0 ms |
| 上述操作中的原生文件选择等待 | 4.8 ms | 5.5 ms |
| 同一操作编号对应的索引任务在分析 Worker 中的耗时 | 3,543.0 ms | 1,349.9 ms |
| Enter 激活「分析区间」至结果应用，含测试延迟 | 737.6 ms | 541.9 ms |
| 上述操作中人为暂缓交付真实 Worker 回复的时长 | 620.0 ms | 499.2 ms |
| 同一「分析区间」请求在 Worker 中的耗时 | 91.6 ms | 18.3 ms |

- 暂缓回复时打开设置、切换消息源和许可页，这些按钮都先独立结束。对应的分析按钮仅在释放回复并应用结果后出现一条计时记录，名称、Enter 键、操作编号和完成状态均吻合。重复同一查询并取消，原操作只记录一次取消。转换和 ZIP 对照各自请求编号、后台时长和前台按钮的总时长。文本与 JSONL 导出均包含毫秒值，导出操作自身的完成记录进入后续快照。[中文日志](../output/playwright/button-performance-zh-CN.png) · [英文日志](../output/playwright/button-performance-en.png) · [转换回归](../analyzer/test/browser/data-conversion.mjs)
- 在同一设置表格、同一视口和主题中，用实际等宽字体量取五个 W 为 36.12 CSS px，11 个默认角色的最小内容宽度为 50.58 CSS px。逐个测量文本片段，角色最长显示两行，完整拼写均落在单元格内。控制角色旁的消息类型编辑值保持 `century.control.ControlCommand`。另用 390 px 视口核对长自定义角色的全文、提示和两行边界。[桌面角色表](../output/playwright/source-role-width-zh-CN.png) · [窄屏角色表](../output/playwright/source-role-width-en.png)
- 许可页实际显示 31 个组件及版本、30 条全宽 3 px 分隔线。将每段正文与该版本本地许可文件及补充声明逐字对照，统一换行符后全部相同，保留首行空白。桌面快速跳转的顺序与组件标题逐项相同，键盘可以定位 glog。两种主题均已从成品核对分隔线。[中文浅色](../output/playwright/component-licenses-zh-CN.png) · [英文夜间](../output/playwright/component-licenses-en.png)

本次交付通过类型检查、全部 134 项单元测试、日志专项、完整离线浏览器回归、数据转换与 ZIP 回归、授权与项目 Proto 回归，以及独立目录离线安装和构建回归。两份发布文件的长度和 SHA-512 已与「交付文件」核对。

## 运行日志显示等级筛选

用离线 Edge 157.0.4341.60，在根目录的 1440 × 1000 中文浅色页读取 `20261123174725.mcap`，在 `dist/` 的 390 × 844 英文夜间页读取同名 record。两份录包分别识别出 23,405 个控制周期，窄屏由同一浏览器模拟。界面和数据结果如下。[成品专项](../analyzer/test/browser/runtime-logs.mjs) · [分页单测](../components/logging/runtime-log.test.ts)

| 验收项 | 实际结果 |
| --- | --- |
| 复选与浮窗 | 与故障列表的来源复选框对照，同视口下宽、高和主题强调色一致，均能用鼠标和空格键操作。默认四级全选，选择部分等级时全选框显示半选。设置页浮出再返回后保留选择，刷新后恢复全选。桌面一行显示，窄屏自动换行。[中文浮窗](../output/playwright/runtime-log-levels-zh-CN.png) · [英文窄屏](../output/playwright/runtime-log-levels-en.png) |
| 精确匹配与实时显示 | 在记录的 ERROR、FATAL、ERROR 三条事件中，单选 ERROR 显示首尾两条，同时勾选 ERROR、FATAL 后按原顺序显示三条。未选等级和所选等级没有记录分别显示对应的中英文提示。向上阅读时新日志到达仍保持旧行及滚动位置，回到底部继续显示最新匹配项。 |
| 旧版历史与分页 | 在两份成品中分别写入原版 gzip 和索引格式的 293 条历史，最近 160 条均为 INFO。单选 FATAL 可找到首条记录，叠加 WARNING 后显示前两条。单选 ERROR 后，最新两个块共显示 130 条，「更早日志」找到剩余一条，再返回最新页可看到原有的 130 条。 |
| 操作范围 | 即使列表仅显示历史中的 FATAL、WARNING 两条，文本和 JSONL 均导出所选会话范围内的 293 条。筛选时最低写入等级保持原配置。清理确认明确写出全部等级，确认后该会话各等级的记录均已清除。 |

本次成品通过类型检查、全部 133 项单元测试、双入口日志专项、完整离线浏览器回归及授权回归。两份 HTML 的长度和摘要见「交付文件」。

## glog 运行日志与压缩缓存

使用离线 Edge 157.0.4341.60。根目录以 1440 × 1000 中文浅色读取 `20261123174725.mcap`，`dist/` 以 390 × 844 英文夜间读取同名 record，窄屏由浏览器模拟。两者均索引出 23,405 个控制周期，初次选中控制序号 1248。日志 Worker 的索引计数与录包摘要一致，周期完成日志的序号与主时间轴一致。两次专项运行的 HTTP 请求数均为零。[浏览器专项](../analyzer/test/browser/runtime-logs.mjs)

| 检查 | 成品结果 |
| --- | --- |
| 新页与浮窗 | 对照高级配置的积分起点下拉框，日志等级选择框的字体、字号和圆角一致。两个日志分区各有一个快速跳转项。切页、浮出与原设置共用保存、取消和放弃流程，关闭设置后仍可从主时间轴选择周期。桌面按列显示，窄屏将消息放在时间、等级与来源下方。[桌面设置](../output/playwright/runtime-log-settings-zh-CN.png) · [窄屏设置](../output/playwright/runtime-log-settings-en.png) · [桌面浮窗](../output/playwright/runtime-logs-zh-CN.png) · [窄屏浮窗](../output/playwright/runtime-logs-en.png) |
| 采集与导出 | 桌面拖动滑块经过多次真实周期读取，松开后只新增一条最终周期完成日志。桌面快照 7 条、窄屏快照 6 条，两种导出格式的会话、序号、等级、消息及顺序逐行一致。单独调整日志选项时未向分析 Worker 发送 configure 请求，控制序号保持原值。 |
| 原生四级 | 用交付的 glog WASM 检查四个最低阈值。原生 sink 先收到 FATAL，再观察到 WASM 实例终止。成品向正在工作的分析 Worker 注入终止故障，接连导出 ERROR、FATAL、ERROR，致命条目仅一条。转换回归将同一损坏分段按拼接、逐文件模式处理，两次窗口中的话题和输出文件分别与对应的 WARNING 日志一致。[原生与存储单测](../components/logging/runtime-log.test.ts) · [转换回归](../analyzer/test/browser/data-conversion.mjs) |
| 缓存与清理 | 会话块解压后逐条往返一致。本机历史的每个块均有 gzip 文件头，容量与 Blob 实测字节之和一致。切回仅会话并刷新后，仅此前启用本机保存的三条记录可恢复。验证单会话超过 1 MiB 时的滚动淘汰、天数和会话数与总容量同时生效、手动清理所选会话或全部，以及存储被禁用和配额不足时的会话导出。 |
| 授权与依赖 | 延迟浮窗的真实日志解压后使设置授权到期，浮窗收起，在途导出取消，重新授权后导出成功。两份交付文件含同一份 87,543 字节的 glog WASM，`vendor:verify` 核对源码归档、许可、桥接及编译产物。独立目录离线安装成功，Emscripten 4.0.15 从随附源码重建 glog 的 JS 与 WASM，两者与归档逐字节相同。[授权回归](../analyzer/test/browser/access-check.mjs) · [独立构建](../analyzer/test/integration/standalone-check.mjs) · [原生来源](../components/logging/prebuilt/provenance.json) |

本次交付通过 `npm run check`、全部 132 项单元测试、`test:logs`、`test:browser`、`test:conversion`、`test:auth`、`test:proto`、`vendor:verify` 及独立目录 `test:standalone`。在日志列表上滚后追加记录，旧行内容和滚动位置保持不变，滚回底部后显示新记录。两份 HTML 的长度、SHA-256 和 SHA-512 已与上方交付表逐项核对。

## AEB 时刻与重规划当前项

`20261109_error.mcap`（SHA-256 `387a8d73287cddf1adc1d33cc22f6cb7a176184a8004cfc287bc8db79cfd9b9b`）共 48,668 条消息、3,000 个控制周期。独立解码 600 条 AEB 结果，596 条为 NONE，4 条为 MEDIUM。按录包内的 `AebResult.warning_level` 与控制的 `debug.input_debug.aeb_header` 对照，四个独立 MEDIUM 时刻共被 18 个周期消费。每个周期标出所属的同一项，列表跳到首次消费周期。[实包断言](../analyzer/test/integration/records.ts) · [各周期结果](../artifacts/record-validation.json)

| AEB 原始序号 | 首次消费控制序号 | 显示同一 AEB 时刻的控制序号 |
| ---: | ---: | --- |
| 54287 | 273757 | 273757～273760 |
| 54303 | 273836 | 273836～273840 |
| 54310 | 273871 | 273871～273875 |
| 54802 | 276331 | 276331～276334 |

同名 MCAP 和 record 在 `20261123174725` 均给出零个 AEB 端点和一个重规划端点。控制 1122 与 1123 重复消费规划 234，均标为同一单次事件。`20261125144025` 两种格式均给出零个 AEB 端点和 14 段重规划的 28 个端点，首段跳到控制 1336、1349。五份实包的读取警告均为零。[双格式对照](../analyzer/test/integration/records.ts)

在根目录中文浅色桌面（1440 × 1000）和 `dist/` 英文夜间窄屏（390 × 844），用同一合成 record、默认映射和控制周期 3 对照两个时刻按钮、表行和标记。LOW → HIGH → LOW 合为一段。两按钮同时显示段中，AEB 按钮显示 HIGH，列表首尾均显示实录 LOW 及「当前段」。AEB 的青绿色标记位于紫色重规划上方，两行的图形高度均为 8 px、命中高度均为 20 px。AEB 列表比重规划多一列告警等级。窄屏打开弹窗即可看到当前标识，其他列可横滚查看。[桌面按钮](../output/playwright/timeline-current-events-1440.png) · [窄屏按钮](../output/playwright/timeline-current-events-390.png) · [桌面列表](../output/playwright/aeb-event-list-1440.png) · [窄屏列表](../output/playwright/aeb-event-list-390.png)

在 304 个 AEB 端点的合成录包上按控制序号 1200 定位，打开列表的首批 128 行已包含并显示 AEB 序号 1400。加载更早或更晚的行仍保留唯一当前项。在信号映射页更换等级字段后，选中控制周期保持 1200，列表变为单个来源序号 103，恢复原字段后再次显示 1400。另覆盖了纯 AEB、纯规划、时间关联与过期、无法定位、多个文件、同一标记行的重叠候选和快速切换。实包正例为 MEDIUM，LOW、HIGH 与段内升降使用合成录包验证。[索引单测](../components/recording/replans.test.ts) · [成品浏览器回归](../analyzer/test/browser/replan-timeline.mjs)

Linux x86-64、Node.js 22.23.1、Microsoft Edge 157.0.4341.60 下，`npm run check`、127 项单测、上述五份输入的 `test:records`、完整离线 `test:browser` 及项目 Proto 回归均通过。键盘、鼠标及触屏核对了单点跳转、重叠候选、当前段标识及长文件名展开。两份 HTML 的长度、逐字节比较和完整摘要见本页「交付文件」。

## 切换时刻自动还原、悬浮按钮与加载标识

验收使用离线 Microsoft Edge 157.0.4341.60。根目录入口使用 1440 × 1000 中文浅色视口，`dist/` 入口使用 390 × 844 英文夜间视口。窄屏由同一浏览器模拟。

| 项目 | 成品操作与结果 |
| --- | --- |
| 双轴还原 | 在同一录包、同一坐标系和曲线勾选下，放大和平移后切换周期，读取新图的横纵轴刻度，再按「还原图表」逐轴比对。覆盖轨迹预览、轨迹序列三图、航向、速度、MPC、九张统计图和运行耗时图。重规划样本从 1336 跳到 1349 后双轴适配，叠加的 1336 和取消勾选的控制参考仍在。状态事件跳转后再打开轨迹页也获得新周期范围。固定区间继续使用手动视窗。[曲线回归](../analyzer/test/browser/browser-upgrade.mjs) · [重规划](../analyzer/test/browser/replan-timeline.mjs) · [状态跳转](../analyzer/test/browser/state-navigation.mjs) |
| 悬浮范围 | 在图中段和靠近底部的位置，用实际屏幕坐标命中三个还原按钮。滚到下一张轨迹序列图后，上一张的按钮和页标题的三图联动按钮已离开可操作区域。空图隐藏按钮，有标题的空图仍显示标题。[屏幕命中检查](../analyzer/test/browser/chart-viewport.mjs) · [桌面实包截图](../output/playwright/chart-reset-sticky-1440.png) · [窄屏实包截图](../output/playwright/chart-reset-sticky-390.png) |
| 时间轴与配色 | 加载标识排在周期计数之前，连同原八项信息在两种视口下垂直中心差均为 0 CSS px。来源文件位于末尾，长文件名样例在窄屏占 1,300 px，信息行可视宽度为 341 px。实包首次读取与切换时刻分别核对了琥珀色加载中、绿色完成的中英文文字。[时间轴成品检查](../analyzer/test/browser/replan-timeline.mjs) |
| 完成时机与失败恢复 | 用样例录包延迟真实 Worker 的回复。当前周期先返回或耗时结果先返回时，标识都等待另一项就绪。再分别延迟 MPC、CiLQR、运行状态、展开的故障原文和居中统计，逐页核对完成时机。新结果提交后注入旧请求的错误仍显示完成，当前读取失败显示红色，成功重试后恢复。另验空结果、取消、切页、关闭及重开。[异步加载回归](../analyzer/test/browser/timing-navigation.mjs) |

在 `20261123174725.mcap` 中，从控制周期 22664 切换到 22665 后，耗时图更新到 432.366780～433.366780 s，读取前后图顶位置偏移为 0 CSS px。多组件样例在 1200 × 760 和 390 × 640 视口经历延迟、表行数变化和迟到回复，阅读目标的最大偏移分别为 0.3125 和 0.40625 CSS px。

`npm run check`、125 项单元测试、覆盖两份成品的完整离线浏览器回归和四种网页／设置口令组合均通过。两份成品已用 `cmp`、SHA-256 和 SHA-512 核对，长度与摘要见「交付文件」。

## 时间轴控制状态、来源顺序与重规划标记尺寸

- **八项信息同排。** 信息行依次显示周期、控制序号、控制状态、录包时间、求解时间、轨迹模式、是否重规划和来源。根目录中文浅色桌面（1440 × 1000）与 `dist/` 英文夜间窄屏（390 × 844）中，八项的垂直中心差均为 0 CSS px。长文件名样例在窄屏占 1,197 px，可视宽度为 341 px，可用键盘或横滚查看最后的来源。页面宽度仍为 390 px。[桌面成品截图](../output/playwright/replan-control-state-1440.png) · [窄屏成品截图](../output/playwright/replan-control-state-390.png)
- **标记尺寸。** 在上述两种视口，使用同一合成 record、控件位置和主题逐图形测量。单次菱形由 10 × 12 缩至 6 × 8 CSS px，段首、段尾三角形由 7 × 12 缩至 5 × 8 CSS px。图形中心均在标记行纵向 10 px。新旧版的点击区域位置与尺寸逐项相同，桌面两组分别为 21 × 20 和 20 × 20 CSS px，窄屏重叠组为 28 × 20 CSS px。鼠标、键盘及触屏均能选择对应端点。[重规划样例](../testing/fixtures/replans.ts) · [成品回归](../analyzer/test/browser/replan-timeline.mjs)
- **控制状态。** 同名 MCAP 与 record 的 20261123174725 样本在控制周期 1119 显示静止，切换周期的同一界面操作即可读到新状态。点选重规划标记后在 1122 显示启动中。20261125144025 样本连续段末端 1349 显示正常。核对了中英文显示、原始枚举值、有效零值、自定义名称、隐藏控制卡片、恢复内置定义、缺失值和未匹配值 99。[状态名称单测](../components/analysis/runtime_state/state-events.test.ts) · [控制卡片对照](../analyzer/test/browser/browser-upgrade.mjs)

`npm run check`、125 项单元测试和完整的离线 Edge 浏览器回归均通过。根目录与 `dist/` 两份成品的逐字节比较、长度和文件摘要见「交付文件」。

本次尺寸对照的上一版交付文件为 626,500 字节，SHA-512 为 `ff786776ee519e264fdd2aea8ee24ad146559b136ef184a7564c93a5221e008609d8125e3e218fe47eaa5a94024afdefaa1c04a28c733eb291bcc5e7c5241f94`。

## 主时间轴点击定位与重规划跳转

在根目录中文浅色桌面（1440 × 1000）和 `dist/` 英文夜间窄屏（390 × 844）的离线 Edge 中，分别用同名 MCAP 和 record 检查列表、紫色标记和前后按钮。与手输控制序号对照，下列每个端点都关联到同一条规划原报文。四个输入各自索引完成，读取警告均为零。[逐端点数据](../artifacts/record-validation.json) · [实包回归](../analyzer/test/integration/records.ts)

| 录包 | 控制周期 | 观察到的重规划 | 首段或单次的跳转结果 |
| --- | ---: | --- | --- |
| `20261123174725` | 23,405 | 规划 234 为单帧，两种格式均只有一个端点 | 规划原时刻 1.935919707 s，控制 1122 录于 2.007111866 s。控制 1123 重复消费该帧，两周期均显示「是」。 |
| `20261125144025` | 25,955 | 42 个已标记的规划帧，14 个连续段，28 个端点全部关联到实际消费周期 | 规划 267、270 的原时刻为 13.268545582、13.523360633 s。标记与滑块分别落在控制 1336、1349 的 13.283284260、13.547123922 s。 |

- **点选与联动**　在滑轨首、中、末位置点选，同一中点与手输时间得到完全相同的七项信息。检查了鼠标拖放、触屏点选、滑轨方向键、Home/End、等距取早、重叠首尾候选，以及快速连点覆盖待处理的拖动。实包从 1336 跳到 1349 时，轨迹图已放大的刻度、叠加的 1336 和取消勾选的控制参考均保留，两视口的页面滚动偏移均在 2 CSS px 以内。[浏览器回归](../analyzer/test/browser/replan-timeline.mjs)
- **信息行**　两种视口中七项字段中心的纵向差为 0 CSS px。长文件名样例在桌面信息行占 1,335 px，在窄屏占 1,031 px，可视宽度为 341 px。窄屏可以横滚到最后一项，文档总宽保持为 390 px。与已有定位按钮和运行状态事件按钮对照了前后操作、字体、字号、圆角及边框。英文轨迹导出按钮在窄屏自动换行。[桌面截图](../output/playwright/replan-timeline-1440.png) · [窄屏截图](../output/playwright/replan-timeline-390.png)
- **关联边界**　合成录包覆盖文件和通道切换、断号、同刻、缺失和非布尔字段、未读帧断段、重复消费、早到的时间关联及稍后的实际消费。重配有效期或映射后重新核对端点。无关联事件保留原时刻，纯规划录包提供列表，空结果禁用前后定位。旧版 v1 配置自动补齐默认绑定。[单元测试](../components/recording/replans.test.ts)
- **交付检查**　`npm run check`、124 项单元测试、四个实包的 `test:records`、完整 `test:browser`、`test:proto` 和四种网页／设置口令组合的 `test:auth` 均通过。两份 HTML 的长度及完整摘要见本页「交付文件」。

## 转换时恢复类型并按话题跳过错误

在 Linux x86-64、离线 Edge 157.0.4341.60 中，从「数据转换」选择 `20261126_error` 的五个原始 record，按默认选项拼接并下载 ZIP。用用户指定目录的 `dist/cyber_record` 转换相同输入，再用独立 Python MCAP 读取器校验 ZIP、MCAP 块 CRC、全部频道名及描述符，逐条比较话题、纳秒时间与原始载荷。两份输出均按相同顺序通过。参考 CLI 的 SHA-256 为 `71530ba4980c9443e4a699051395ed9420976ddfc84554763268454da78cea3a`。[实包对照入口](../analyzer/test/integration/conversion-records.mjs) · [逐条比较](../analyzer/test/integration/verify-conversion.py)

| 输入及预期 | 写出消息 | 跳过消息 | 频道 / 类型定义 | 有序消息流 SHA-256 |
| --- | ---: | ---: | ---: | --- |
| 五个原始分片，恢复四个 Century 类型 | 293,578 | 0 | 61 / 45 | `94844192ca867cee33ece9fa86536efba38e1e8c380c0c8c584e6bd7fe318eda` |
| 仅末分片副本的 V2X 类型无法恢复，整份拼接移除该话题 | 292,218 | 1,360 | 60 / 44 | `1e243cc2fdcdd4fdc1ca87574dc142c253a3cd8b2f5cd0401775de6b5afd516a` |

原包的 `/century/v2x_info` 有 1,360 条，`/century/blocking_area_response` 有 3 条，`/century/borrow_response`、`/century/pass_stacker_response` 各保留一个零消息频道。四个根文件来自 Century 修订 `3e333770aee2681910c95a6b9dd55ab92118f158`，封存的描述符集 SHA-256 为 `910b8f38d7b4d4a26a5228bf7cb4d8e774325f75e25b40ae1ca5a2f6da70c0f2`。网页与参考程序的各分片根文件名、跳过条数及出错话题来源一致。[封存的类型来源](../third_party/cyber-record/src/README.md)

故障场景仅在 `20261126141140.record` 的临时副本中将该频道声明及索引缓存的 `century.planning.V2xInfo` 等长替换为 `century.planning.V2xFail`。原分片 SHA-256 为 `545a1931f097e4e3f9aaa483a5ebb4063b18fc16a5326fc6d9d37e66c94c811b`，故障副本为 `2ac00908e04012412f8d9add0c18003b097ffda2902ea84b3494c515e19ed37f`。网页只对 `merged.mcap` 的 `/century/v2x_info` 显示一条警告，指出末分片及缺失类型。表中两个场景的筛除和去重均为 0。

根目录中文浅色桌面（1440 px）和 `dist/` 英文夜间窄屏（390 px）均通过转换回归。同一窗口用相同文件切换「拼接」和「分别转换」，与加入提示及输出文件清单对照。两文件各有两条同名消息，第二个文件末条损坏。拼接时提示跳过四条并可下载空 MCAP，逐文件时只在第二份输出提示跳过两条。ZIP 文件名、条目与校验正确，清空后提示消失。单测另覆盖 MCAP 转 record、record 筛选另存、缺失必填字段、坏消息落在时间窗外、严格冲突、提升目标解码、跨文件去重、未声明话题、有效零值、CRC 损坏与写盘失败。[浏览器操作](../analyzer/test/browser/data-conversion.mjs) · [转换边界](../components/conversion/conversion.test.ts)

`20261123174725` 旧包通过 record→MCAP 和 MCAP→record 双向实包回归，各 166,769 条。两份 `20261021` 分片启用精确去重后的 40,735 条消息也与封存的参考 CLI 一致。类型检查、124 项工程单测、整页浏览器回归、离线依赖摘要核对、独立目录从空缓存安装构建及四种授权组合回归通过。本次运行环境为 Linux x86-64，浏览器实测范围为 Edge。与更新前 619,685 字节的成品交替运行五轮，当前成品冷启动中位数为 218.5 ms，首次激活转换 Worker 为 52.1 ms。[离线依赖清单](../third_party/manifest.json) · [成品启动测量](../analyzer/test/integration/release-startup.mjs)

## 自有 JS 混淆与开源依赖离线入库

该版交付文件为 619,685 字节，较 624,157 字节减小 4,472 字节（0.72%）。完整 SHA-512 为 `c36c0c167c2fa656cff58c6c63a413db55694ea50aa23b34aed72af91b7ce2f646724cb6dd145b133929d96c5568f011681d93e295c6ed8495d58a022404769f`。

- **混淆与加载。** 本次构建观察到 85 个自有模块进入 javascript-obfuscator，包括完整性引导、认证、主页面、两个 Worker 的业务入口、首消息初始化器、DOM 命名模块和 CommonJS 二进制适配。复建的五份脚本和全部业务成员与交付文件解包结果逐项相符。录包 Zstd WASM 为 412,634 字节，ACADO WASM 为 271,060 字节，与各自原件逐字节一致。浏览器直接加载两份交付 Worker，连续投递初始化和业务消息，分别收到取消确认及有效 MCAP 通道元数据。[构建和实包证据](../artifacts/obfuscation-validation.json) · [回归入口](../analyzer/test/browser/access-check.mjs)
- **参数对照。** 固定同一份最终源码和 XZ 6，英文词典使用字符串数组时业务段为 479,764 字节，直接保存词条时为 473,844 字节，节省 5,920 字节。发布设置页包括 26 个 npm 包版本和 4 项原生或参考来源。对照原许可页，在同一设置弹窗用键盘跳转到 ACADO，并分别核对两版 protobufjs 和两版 @foxglove/crc 的目录项。中英文、主题、动态 DOM、SVG 引用和公开导出字段通过两份入口的页面回归。[设置页验收](../analyzer/test/browser/section-navigation.mjs) · [浏览器回归](../analyzer/test/browser/browser-upgrade.mjs)
- **依赖与隔离安装。** 226 个 npm 压缩包共 324,265,742 字节，10 个 Python wheel 共 60,253,000 字节。Linux x86-64、Node 22.23.1、npm 10.9.8、CPython 3.12.3 下执行 `unshare -Urn npm run test:standalone`。临时工程从空缓存创建虚拟环境，完成安装、类型检查、117 项单测、加密构建及双域四种口令组合的离线 Edge 验收。分别移走和破坏 npm、Python 归档时，安装前均报告了包名和版本。独立复建的补丁版 cyber-record wheel 与随附 wheel 逐字节相同。[npm 归档](../third_party/manifest.json) · [Python 归档](../third_party/manifest.json) · [隔离回归](../analyzer/test/integration/standalone-check.mjs)
- **实包与计算。** 同一对 `20261123174725.record` 和 `.mcap` 都读出 166,769 条消息、23,405 个控制周期。根目录入口执行 record 转 MCAP，`dist/` 入口执行反向转换，分别核对 24 个有消息话题的每条载荷、顺序和时间。两个 20261021 原始分段的拼接结果与工程内的补丁版参考 CLI 逐条一致，共 40,735 条消息、23 个话题。前后两版的全包统计、全包耗时和两项 430～450 s 查询 SHA-256 全部相同。MPC 求解器、项目 Proto、双语页面、CSV/SVG/JSON 导出和目录拖放回归通过。[交叉验证](../analyzer/test/integration/conversion-records.mjs) · [输入指纹和结果摘要](../artifacts/obfuscation-validation.json)

在同一台 Linux x86-64 主机和 Edge 157.0.4341.60 上，新旧成品各运行五轮，轮流先测新、旧版本。冷启动和首次转换激活取单独的冷启动实验。其余指标使用同一对 record/MCAP 的性能回归。各耗时取五轮中位数，跳转及缩放取帧样本 P95。[逐轮启动数据](../artifacts/obfuscation-startup.json) · [录包性能对照](../artifacts/release-comparison.json)

| 指标 | 实施前 | 本次交付 |
| --- | ---: | ---: |
| 冷启动至工作区挂载 | 203.7 ms | 205.1 ms |
| 首次转换 Worker 就绪 | 91.9 ms | 51.3 ms |
| MCAP 导入 | 3,390.7 ms | 3,277.0 ms |
| record 导入 | 1,358.9 ms | 1,245.4 ms |
| 两包同时导入 | 4,490.2 ms | 4,331.2 ms |
| 全包统计 / 耗时查询 | 3,168.6 / 2,790.4 ms | 3,161.2 / 2,775.1 ms |
| 后台统计期间跳转 P95 / 图表缩放 P95 | 48.8 / 17.1 ms | 64.6 / 17.0 ms |

历史性能专项设定的 MCAP 导入提速 35%、全包统计及耗时各提速 25% 三个目标在这对相邻版本上未达到。跳转和缩放 P95、启动、record 导入以及三项渲染进程 PSS 均在原专项界限内。断网验收覆盖本机 Linux x86-64 和 CPython 3.12，其他平台的 npm 可选包已核对归档摘要。原生求解器复用工程内预编译 WASM。

## 离线转换窗口的目录拖放

该版交付文件为 624,157 字节，完整 SHA-512 为 `995ea6c0d211242147562ed2a9f3a1ee47b175772648f3451c68ed07fd7461594d88b3347635d0d4c76ea1ae0cb464f4fca9ae77be73b66e46eb28702adbd1ff`。

在 Edge 157.0.4341.60 中，用同一个磁盘目录分别拖入上版和本版的 `file://` 成品。目录只含一个 2,200 字节的 `sample.record`。上版显示 URI 错误，输入列表有 0 项。本版列出 1 个录包。根目录中文浅色桌面（1440 × 1000）和 `dist/` 英文夜间窄屏（390 × 844）都通过了真实目录拖放、转换与 ZIP 下载，页面 HTTP 请求数为 0。[浏览器回归](../analyzer/test/browser/conversion-drop.mjs)

- **目录内容与输出**　同一个「录包 B」目录中，本层分段含 2 条消息，子目录分段含 1 条。关闭递归得到 1 个输出、2 条消息，打开递归得到 2 个输出、3 条消息。大写 `.RECORD` 被过滤。桌面用 Enter 打开「添加文件夹」作为计算对照。Python 独立解压三个入口取得的 ZIP，逐项核对路径、CRC32 和 SHA-256。单独拖入制成的 MCAP 也能转回含 2 条消息的 record。[ZIP 校验](../analyzer/test/integration/verify-conversion.py)
- **部分失败与补选**　同时拖入目录 A、目录 B 和独立文件 C。A 含 9 个可识别分段和 1 个文件头无效的 `09.record`。两份成品都只列出 B 的录包和 C，提示 `目录 A/09.record` 及对应语言的补选入口。取消勾选 C、修正分段后，桌面通过「添加文件夹」补选 A，窄屏再次拖入 A，均新增 10 项且保留 C 的勾选状态。混合勾选文件和目录时只能逐文件转换。提示区与同窗的输出方式说明具有相同字体、字号和文字色，窄屏提示自动换行。[桌面截图](../output/playwright/conversion-drop-zh-CN.png) · [窄屏截图](../output/playwright/conversion-drop-en.png)
- **兼容与时序**　现代接口不可用或返回空句柄时，旧接口分别读完两批条目及末尾空批。注入目录拒绝访问、旧接口 `EncodingError` 和子目录文件读取失败，均按所属顶层项报告。空目录另行提示。两次连续拖入按操作顺序加入。读取目录期间清空，或在受口令保护的同载荷页面触发授权到期，迟到分段均未追加。本次磁盘拖放由 Chromium DevTools 协议投递，权限错误采用故障注入。[兼容用例](../components/conversion/conversion.test.ts) · [锁屏验收](../analyzer/test/browser/access-check.mjs)
- **回归与实包**　类型检查、117 项单元测试、转换专项、完整离线浏览器回归及四种网页／设置口令组合通过。在最终根目录和 `dist/` 成品上，用 `20261123174725.record` 和同名 MCAP 完成双向转换和 ZIP 下载。独立读取器对每个方向均核对了 24 个有消息的话题和 166,769 条消息，话题、纳秒时间、原始载荷与顺序全部一致。本次交付同时接入工作区已有的话题和时间筛选控件，以及固定的 ZIP 和保存目录按钮。[实包交叉验证](../analyzer/test/integration/conversion-records.mjs)

| ZIP 内的相对路径 | 解压字节 | CRC32 | 解压内容 SHA-256 |
| --- | ---: | --- | --- |
| `弯道 A.00001.mcap` | 1,015 | `48cf5aba` | `6d6d0ee61431f5ffc607ac975433787a56462d04e2bc10230fc3d8765a3a9f6a` |
| `子目录 #1/run.00002.mcap` | 994 | `aa2c7fc8` | `45971b2421e66d894357ed6c76daf83a61529ccd4ef9450cac0ab2aec048990f` |

两份实际发布文件各在五个新离线浏览器上下文中交替启动。导航到工作区挂载的中位数从 210.3 ms 变为 211.1 ms，首次点击「数据转换」到转换 Worker 就绪的中位数从 88.8 ms 变为 92.9 ms。[逐轮时间与完整摘要](../artifacts/conversion-drop-startup.json)

## 单文件 XZ 6 封装与压缩基准

该版每份 618,308 字节，比前版 1,634,094 字节减少 1,015,786 字节（62.16%）。SHA-512 为 `4ea1f10f6a159f01bc17950872af12c0a3e17b6840b345b8158857942ab39f382054e0b56b04c559fe4f40c8197664a792542cf9d2d58cefc7fb15906ef87f7c`。

从交付 HTML 的 v2 包读取并校验认证段、AES-GCM 业务段和全部二进制成员。认证段由 21,332 压至 8,468 字节，业务段由 2,806,330 压至 472,828 字节。两段都使用 XZ/LZMA2 6 级、8 MiB 字典和 CRC32，共用内嵌解码器。录包 Zstd WASM（412,634 字节）与 ACADO WASM（271,060 字节）分别与依赖及工程原件逐字节相同，在主脚本和 Worker 中也检查了重复嵌入。源码映射不随 HTML 发布。[格式](../components/security/release-payload.ts) · [构建](../build/release-assets.mjs)

### 19 组候选成品对比

运行 `npm run test:compression`。在 Intel Core i7-14650HX、Linux x86-64、Node.js 22.23.1 和离线 Microsoft Edge 157.0.4341.60 上，所有候选使用同一份 2,827,662 字节输入。每个候选携带自己的离线解码器，使用单独的随机加密材料生成完整 HTML。重新打开该文件并解密，核对其中的两段压缩字节，再用浏览器解码并比对原始 SHA-256。19 组均通过三轮字节校验、离线启动和打开设置，HTTP 请求及页面异常均为零。[基准入口](../analyzer/test/integration/compression-benchmark.mjs) · [环境、输入摘要和全部逐轮结果](../artifacts/compression-benchmark.json)

载荷节省率为 `1 − 两段压缩字节数 / 两段原始字节数`。完整候选 HTML 大小包含启动器、解码器、加密和文本编码。CPU、进程峰值 RSS、Edge 解压及渲染进程 PSS 增量取三轮中位数，CPU 占用以一个逻辑核为 100%。bzip2 使用 Python 标准库子进程，其余压缩在独立 Node 进程中运行，RSS 包含相应运行时。浏览器 PSS 使用约 12 ms 间隔和区间端点采样。整页冷启动另按下表的两份实际发布文件测量。

| 算法与等级 | 压缩载荷（字节） | 载荷节省率 | 完整候选 HTML（字节） | 压缩 CPU（ms） | CPU 占用 | 压缩峰值 RSS（MiB） | Edge 解压（ms） | Edge PSS 增量（MiB） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| LZMA1 调参 | 478,713 | 83.07% | 602,829 | 783.3 | 100.0% | 95.2 | 90.0 | 36.6 |
| LZMA1 6 | 481,140 | 82.98% | 605,810 | 789.0 | 100.0% | 103.9 | 86.8 | 36.6 |
| LZMA1 9e | 481,480 | 82.97% | 606,232 | 1003.1 | 100.0% | 151.2 | 88.0 | 36.7 |
| XZ/LZMA2 9 | 481,296 | 82.98% | 618,294 | 820.3 | 100.0% | 151.2 | 42.6 | 0.0 |
| **XZ/LZMA2 6（默认）** | 481,296 | 82.98% | 618,308 | 782.9 | 100.0% | 103.9 | 42.5 | 8.9 |
| XZ/LZMA2 9e | 481,636 | 82.97% | 618,706 | 983.6 | 100.0% | 151.4 | 42.8 | 0.0 |
| Zstandard 22 | 523,452 | 81.49% | 655,642 | 531.8 | 100.0% | 130.1 | 48.7 | 10.2 |
| Zstandard 19 | 523,474 | 81.49% | 655,660 | 444.4 | 100.0% | 114.1 | 53.1 | 10.9 |
| XZ/LZMA2 3 | 531,720 | 81.20% | 680,303 | 207.3 | 100.1% | 85.0 | 45.6 | 8.9 |
| Brotli 11 | 482,703 | 82.93% | 689,251 | 3209.8 | 100.0% | 116.1 | 32.4 | 12.0 |
| XZ/LZMA2 1 | 546,916 | 80.66% | 699,008 | 149.8 | 100.1% | 71.9 | 44.9 | 7.2 |
| Brotli 9 | 547,505 | 80.64% | 768,923 | 114.9 | 100.0% | 100.4 | 30.1 | 9.4 |
| Brotli 6 | 553,835 | 80.41% | 776,719 | 56.5 | 100.0% | 73.4 | 30.0 | 11.0 |
| Zstandard 3 | 635,791 | 77.52% | 793,793 | 8.4 | 100.1% | 69.2 | 54.1 | 9.4 |
| bzip2 9 | 721,766 | 74.47% | 932,002 | 126.9 | 100.0% | 25.2 | 150.3 | 17.6 |
| bzip2 1 | 801,830 | 71.64% | 1,030,452 | 125.6 | 100.0% | 20.1 | 139.0 | 16.2 |
| gzip 9 | 855,710 | 69.74% | 1,057,311 | 70.3 | 100.0% | 73.4 | 9.9 | 6.5 |
| gzip 6 | 856,787 | 69.70% | 1,058,639 | 46.7 | 100.5% | 73.4 | 10.1 | 6.4 |
| gzip 1 | 979,398 | 65.36% | 1,209,406 | 19.8 | 100.0% | 69.9 | 12.1 | 6.5 |

XZ 6 与 XZ 9 的压缩载荷均为 481,296 字节，压缩进程峰值 RSS 分别为 103.9 和 151.2 MiB。随机密文经 basE91 编码后，等长载荷的完整文件长度也可能略有差异。本轮体积最小的候选为 LZMA1 调参（602,829 字节）。正式发布固定选用 XZ 6。

### 实际发布文件与功能回归

两版各在五个全新离线上下文中交替启动。冷启动从导航开始计至工作区挂载，转换激活从按钮收到点击计至转换 Worker 报告就绪。两项均为中位数，页面全程零 HTTP 请求。[逐轮时间与两版完整文件摘要](../artifacts/compression-startup.json) · [对照方法](../analyzer/test/integration/release-startup.mjs)

| 交付文件 | 文件字节数 | 离线冷启动（ms） | 首次激活转换（ms） |
| --- | ---: | ---: | ---: |
| 前版 gzip | 1,634,094 | 233.0 | 97.3 |
| 本版 XZ/LZMA2 6 | 618,308 | 211.2 | 88.8 |

- **界面与标识。** 以压缩变更前的成品为参照，在 1440 × 1000 中文浅色和 390 × 844 英文夜间各对照空载主页和打开的设置弹窗，四组截图逐像素差异均为 0。浏览器回归核对十个分析页、六个设置页、鼠标和键盘跳转、焦点、动态控件、标签关联、SVG 裁剪引用及 CSV/JSON 标识。成品中的设置按钮、页签和动态曲线控件使用实际短 ID。[成品回归](../analyzer/test/browser/browser-upgrade.mjs) · [导航](../analyzer/test/browser/section-navigation.mjs)
- **实包与计算。** 同名 `20261123174725.mcap` 和 `.record` 各读取 166,769 条消息、23,405 个控制周期。两方向转换后的 ZIP 均由独立程序展开，24 个有消息的话题逐条核对字节、顺序、记录时间。覆盖浏览器中的 Zstd 后备解码、规划与控制序号关联、MPC 求解和导出。旧、新发布文件在同一 MCAP 上得到相同的全包统计、全包耗时及两项 430～450 s 区间查询摘要。[实包数据](../artifacts/record-validation.json) · [转换交叉验证](../analyzer/test/integration/conversion-records.mjs) · [求解器结果](../artifacts/wasm-validation.json)
- **认证与构建。** 类型检查和 115 项单元测试通过。根目录与 dist/ 两份离线入口均通过浏览器功能和转换回归，项目 Proto 通过独立专项。认证回归覆盖双域四种口令组合、到期恢复与篡改拒绝。隔离目录按锁文件安装、类型检查、单测、加密构建并通过独立授权测试。本轮浏览器实机范围为 Linux x86-64 Edge，窄屏使用浏览器视口模拟。[隔离构建](../analyzer/test/integration/standalone-check.mjs) · [授权回归](../analyzer/test/browser/access-check.mjs)

## 空载数据加载区滚动收起

该版每份 1,634,094 字节，SHA-512 为 `22ca429d17a8c0b45a1f7430f5cd7ef3118a55cad94f0c2b328bb1212aa15999c64d6a32b4da16e25da864e3206f3331c8feeb239ead9bc0bc8f77b45bcf6e8e`。

在离线 Microsoft Edge 157.0.4341.60 中，从两份 HTML 的轨迹预览页用滚轮下滚到中途、页底，再沿原路返回。与上一版在相同视口、语言及主题下对照，展开区高度以及目录按钮和复选框的尺寸、字体、圆角和配色一致。上一版滚到底后两个控件移出视口，本版说明移出，两个控件保持可见并可命中。页面中「打开数据包」只出现在页头。

| 成品与视口 | 展开高度 | 下滚中途可见高度 | 继续滚到底端 |
| --- | ---: | ---: | --- |
| 根目录，中文浅色，1440 × 1000 | 400 px | 227.59 px | 窄条高 56 px，标签栏紧接其下。[桌面截图](../output/playwright/recording-dropzone-zh-CN.png) |
| `dist/`，英文夜间，390 × 844 | 337.59 px | 196.75 px | 窄条高 56 px，标签栏紧接其下。[窄屏截图](../output/playwright/recording-dropzone-en.png) |

- 说明、目录按钮与复选框在中途的位移差小于 1 CSS px。回滚至同一位置和页首后，三者坐标复原，键盘焦点和勾选保留。抵达页底后继续下滚，窄条截图逐字节一致。切换十个分析标签、重复点选及使用右侧快速跳转时，目标保持可见。[滚动与导航回归](../analyzer/test/browser/section-navigation.mjs)
- 390 px 宽视口将控件字号调至 28 px 后，复选框换至下一行，窄条高 128.78 px。英文界面进一步缩至 320 px 时，按钮文字也换行，窄条与导航起点同为 172.17 px，按钮和复选框标签均完整显示。
- 同一份四周期样例分别提供 MCAP 和 record。目录本层一个分段读到 4 个周期，勾选「包含子文件夹」后两个分段共 8 个周期。窄条拖入两个 MCAP、混合拖入 record 与 MCAP、页头选择两个 MCAP 也均为 2 个文件、8 个周期。载入后窄条隐藏，导航吸顶位置归零，关闭后可重新导入。[录包样例](../testing/fixtures/upgrade-fixture.ts) · [成品导入回归](../analyzer/test/browser/section-navigation.mjs)
- 390 px 下用 Enter 打开了目录选择器。该宽度的无头 Edge 对成品和独立原生目录输入框都会取消目录提交，实际目录导入在 500 px 和 1440 px 宽视口完成。文件选择和滚轮由 Playwright 驱动。

最终成品通过 `npm run check`、全部 112 项单元测试及 `CENTURY_ROOT=/path/to/century npm run test:browser` 完整离线回归。两份入口各覆盖十个分析标签和六个设置标签，并分别用 `20261123174725.mcap` 与同名 record 完成实包导航回归。

## 全标签页快速跳转与多周期轨迹一致性

该版每份成品 1,634,714 字节，SHA-512 为 `966068ca3acf1738c84f5175846d00499e2e9cc1269077ae4f14e5f6f97888b60fdf0e1ccebdbf1aee02191ec26825d399e765b37ce7d3dac85f38992787a5e1`。

根目录和 `dist/` 两份成品均从本地文件启动。离线 Edge 的中文浅色、英文夜间两组回归在 1440 × 1000 逐一使用 Enter 跳到十个分析页及六个设置页的每个初始目录目标，核对落点可见和当前项高亮。统计页手动滚动后高亮随阅读位置移动。运行状态增删规划组件、运行耗时切换分图和同图、MPC 展开和折叠参数后，目录随窗体更新。设置中的 ACADO 入口滚动到其许可正文，返回顶部仅滚动弹窗。编辑悬停延迟后使用目录，草稿值可继续编辑。[成品回归](../analyzer/test/browser/section-navigation.mjs) · [耗时回归](../analyzer/test/browser/timing-navigation.mjs)

- **布局及操作**　分析正文宽度 1099 px 时收起目录，1100 px 时显示。设置正文分别在 900 px 门槛两侧核对，视口高度 599 px 时收起。390 × 844 下逐一切换分析标签，重复点击当前标签，露出的原拖放区底部均为 56 px，按钮中心可命中。导入条按钮与页头「打开数据包」的字体、字号、圆角、背景和文字色一致。分别用文件选择器和拖放导入两个同序号样例，显示两个不同文件的周期，关闭后可重新选择相同文件。文件选择由 Playwright 提交，原生文件管理器和物理触屏未实测。
- **表格及交互**　汇总表的表头字体、字号、颜色、背景、内边距、下边框与同一周期统计页的预测域表头一致。分别核对规划、控制参考、控制目标三项开关，隐藏、移除、清空和切换主选周期。地图和自车视图得到相同的六行结果。窄屏表格可横向滚动到同时完整显示 RMS 和最大距离两列。[桌面实包表格](../output/playwright/trajectory-consistency-zh-CN.png) · [窄屏实包表格](../output/playwright/trajectory-consistency-en.png)

同名 `20261123174725.mcap` 与 `.record` 各读取 166,769 条消息、23,405 个控制周期，读取警告为零。两份数据的 SHA-256 分别为 `87732b222d9026f3920870e369f60262012bc9adf539998faa07654339221975` 和 `b67bbfdd5a6328bdb79d53da8fa9127ac5b451563523e87e3ef4ffe2781959c7`。两种格式采用同一默认映射，主选控制序号 22665，消费规划 4498。下列八组的时刻数和全精度结果逐项相同。[实包检查](../analyzer/test/integration/records.ts) · [逐项结果](../artifacts/record-validation.json)

| 叠加控制序号 | 轨迹与范围 | 有效重叠（s） | 时刻数 | RMS（m） | 最大值（m） |
| ---: | --- | ---: | ---: | ---: | ---: |
| 22664 | 规划 4498，预测域 | 2.979854 | 76 | 0 | 0 |
| 22664 | 规划 4498，完整 | 9.399998 | 236 | 0 | 0 |
| 22664 | 控制参考 | 2.979854 | 60 | 0.000005138 | 0.000017775 |
| 22664 | 控制目标 | 2.979854 | 60 | 0.000219054 | 0.000348130 |
| 22667 | 规划 4499，预测域 | 2.960029 | 144 | 0.000398469 | 0.000870519 |
| 22667 | 规划 4499，完整 | 9.279999 | 428 | 0.000630659 | 0.001026165 |
| 22667 | 控制参考 | 2.960029 | 60 | 0.000398462 | 0.000867142 |
| 22667 | 控制目标 | 2.960029 | 60 | 0.000514351 | 0.001029099 |

独立对照从实录规划和优化节点读取地图 XY、节点相对时间、规划头时间和求解时刻。在各周期的 31 个控制时刻重采样规划得到参考，使用 NumPy 线性插值与逐段两点高斯求积核算，RMS 和最大距离与工具的差均小于 4 × 10⁻¹⁴ m。手算样例的位置差在 1 s 内从 (0, 0) 线性增到 (3, 4) m，最大距离 5 m，RMS 为 5/√3 m。增加不均匀的中间节点后两项数值相同。另覆盖两种匹配时基、缺失求解时间、重复节点时间、坐标缺口、单点相交和无重叠。[实包基准值](../testing/fixtures/trajectory-consistency.ts) · [边界单测](../components/analysis/trajectory/trajectory-consistency.test.ts)

Node.js 22.23.1 类型检查和 112 项单元测试全部通过。Microsoft Edge 157.0.4341.60 完成两份成品的离线浏览器回归、项目 Proto 及独立授权回归。多组件耗时样例在 1200 × 760 和 390 × 640 下切换周期时，阅读位置最大偏差分别为 0.3125 px、0.40625 px，实包 22664 切至 22665 时为 0 px。两组页内导航与轨迹表测试各记录零 HTTP 请求、零页面异常。[耗时定位验收](../analyzer/test/browser/timing-navigation.mjs)

## 转换结果 ZIP 下载

该版每份成品 1,634,294 字节，SHA-256 为 `ea590762b686708d8c0a3054b265b3e640365cc4a28ad3fcff329699797fcc00`，SHA-512 为 `495d65f9fa220d1cb957bc7cbdcb1bca50ca4be61e53884e3002c19628c94d21f94c59eabf7ff1823df99539eaf7b0dda3f53f7bed1c31ebe80e4a84f05ccd4c`。

根目录中文浅色桌面（1440 × 1000）和 `dist/` 英文夜间窄屏（390 × 844）均从 `file://` 启动，录包与打包全程零 HTTP 请求。相同视口、语言和主题下，ZIP 按钮与同窗口「添加文件」的字体、字号、圆角、背景和文字色相同。分别用鼠标单击和键盘 Enter 下载，结果区只提供一个 ZIP 下载入口。三项批量结果按原顺序包含 `one.mcap`、`run/弯道 A.mcap` 和 `two.00001.mcap`。目录另存结果与 ZIP 内同名文件的大小和 SHA-256 一致。打包中取消没有触发下载，重试只触发一次。[桌面](../output/playwright/conversion-desktop.png) · [窄屏](../output/playwright/conversion-mobile.png) · [浏览器回归](../analyzer/test/browser/data-conversion.mjs)

| 实包操作 | 包内文件字节数 | ZIP 字节数 | 解压后独立核对 |
| --- | ---: | ---: | --- |
| `20261123174725.record` 转 MCAP | 380,690,079 | 375,570,279 | 166,769 条消息、24 个有消息的话题 |
| 同名 MCAP 转 record | 879,243,908 | 442,274,945 | 166,769 条消息、24 个有消息的话题 |
| `20261021163445.record` 与 `20261021163545.record` 拼接 | 141,033,853 | 139,441,125 | 40,735 条消息、23 个有消息的话题，声明的通道和描述符与参考命令行一致 |

Python 标准库逐个解压浏览器实际下载的文件，检查 DEFLATE、条目名称及 CRC。解压后的录包与参考读取器逐条比较主题、纳秒、载荷和顺序，摘要与前次直接下载的验收值一致。[独立解压与比较](../analyzer/test/integration/verify-conversion.py) · [数据与摘要](../artifacts/conversion-zip-validation.json)

- **大文件边界**　在同一离线 Edge 的转换 Worker 内，单独传入 4,294,967,313 字节的组合 Blob 验证归档层。Python 完整解压并校验通过，ZIP64 版本标记为 45，CRC32 为 `8f2764c5`。另在关闭原生 CompressionStream 的测试环境中验证 JavaScript 回退仍使用 DEFLATE。系统解压器界面未作逐平台验证。
- **交付**　类型检查、112 项单测、数据转换专项、完整浏览器回归、认证和离线隔离构建均通过。测试覆盖空文件、路径校验、读取失败、目录写入与保留结果后重试。zip.js 版本及 BSD-3-Clause 许可可在网页「第三方组件与许可」查看。成品包含同期的分析页导航修改。最后一次重建后，已从根目录与 `dist/` 重新运行转换专项和真实录包归档验证。

## 本地数据转换与配置文件校验

该版每份成品 1,557,542 字节，SHA-512 为 `271589c8e6b2aa1cb40d62af32672e5705e4118d2225f660cbed56c8d4a7532fac4b5b12932a02bf8a7fe495703bbf4efcd746e5ec7c8f8df886f313ee7715be`。

在 Edge 157.0.4341.60 的离线新上下文中，从根目录 1440 × 1000 中文浅色和 `dist/` 390 × 844 英文夜间入口操作。打开转换前创建的 Worker 数为零，两个入口均记录到零 HTTP 请求。[浏览器检查](../analyzer/test/browser/data-conversion.mjs) · [机器可读结果](../artifacts/conversion-validation.json)

| 实包及操作 | 输入／输出消息数 | 实际核对 |
| --- | ---: | --- |
| `20261123174725.record` 转 MCAP | 166,769／166,769 | 24 个有消息的话题。参考 record 读取器按原文件顺序，与 MCAP 独立读取器逐条比较主题、纳秒和原始载荷 |
| 同名 MCAP 转 record | 166,769／166,769 | 24 个有消息的话题。按 MCAP 录包时间与参考 record 索引读取器逐条比较，输出头和索引可读 |
| `20261021163445.record`、`20261021163545.record` 拼接 | 40,735／40,735 | 与 `cyber_record convert --deduplicate` 对照，23 个有消息的话题。真实分段去重 0。全部消息顺序、纳秒、载荷、声明的话题名及描述符字节一致 |

两个方向的顺序 SHA-256 分别为 `84d18b11c6649d7b234654494e2031a01cd290f25d6e8216b2016de68e0c4ea8`、`21dad87421fc6a1619d3afa1992efcb8f5723ea73684cf38448ae4ce98ae8eae`，分段拼接为 `35434ace717c1bfb7750d3b7f6c78d600af18d72d209497be8c752df66a7f9cc`。分析页对两种原始格式各读取 23,405 个控制周期，读取警告均为零。[实包测试入口](../analyzer/test/integration/conversion-records.mjs) · [独立比较器](../analyzer/test/integration/verify-conversion.py)

- **输入与清除**　空页可直接打开转换。已加载文件默认全选，独立文件与目录分段混选输出 3 份 MCAP、4 条消息。取消勾选独立文件后可拼接目录中的两个 record，保留 1 条、去重 1 条。清空后重开，转换列表仍为空，分析文件、选中周期、叠加、曲线开关、坐标系和已放大的坐标刻度均与清空前一致。换分析包保留手动添加项，运行中清空及网页授权到期均取消对应任务。
- **外观与操作**　在同一视口、语言和主题下，对照「添加文件」与页头「设置」、「开始转换」与「打开数据包」的字体、字号、圆角、背景及文字色，结果一致。用键盘 Enter 打开窗口，再以鼠标勾选并切换输出方式。窄屏弹窗自身无横向溢出，英文轨迹预览底页在旧版和本版的 390 像素视口中均测得宽度 407 像素。[桌面](../output/playwright/conversion-desktop.png) · [窄屏](../output/playwright/conversion-mobile.png)
- **目录与受限项**　桌面从实际目录递归读取。390 像素桌面 Edge 会抑制系统文件夹对话框，窄屏以目录拖放事件样例检验同一递归路径。输出目录测试使用浏览器实际的临时目录及文件句柄，替代系统选目录对话框。已核对相对路径、重名拒绝、写入中断回滚、注入配额错误后的临时库清理和逐项下载。目录逐文件提交，若其他程序并发修改目标，无法确认归属的输出需要单独检查。
- **数据边界**　覆盖无索引 record、严格索引、损坏数据与 CRC、空载荷、零时间戳、uint64 上界、同文件重复保留、跨文件精确去重、兼容／严格定义及同文件描述符恢复。对于仅在 5 ns 有一条消息的 MCAP，起止均填 5 ns 时网页转换选中 1 条，参考命令行选中 0 条。网页两端均包含，符合本次确认的筛选口径。[专项单测](../components/conversion/conversion.test.ts)
- **配置**　跨离线浏览器上下文导入带摘要的配置成功。无摘要 v1 文件正常载入并标出旧版。修改字段、删除摘要、损坏 JSON 或无效结构均回退默认草稿。慢导入失败时，先前排队的保存不会覆盖已应用配置。已检查放弃和保存两个出口。SHA-512 为免口令摘要，文件持有人可修改内容后重算。
- **体积和启动**　工作区基线为 2,530,674 字节，本次成品为 1,557,542 字节，减少 973,132 字节（38.45%）。两版各用 5 个新浏览器上下文，从导航到工作区挂载的中位数分别为 251.1 ms、283.9 ms。首次点击至转换 Worker 就绪在桌面和窄屏分别为 85 ms、66 ms。该批与其他回归并行。随后单独交替打开两版各 7 次，挂载中位数分别为 235.1 ms、219.4 ms。两批均未清理系统文件缓存。
- **回归**　类型检查、107 项单元测试、转换专项、全页浏览器、独立授权、项目 Proto 和实包交叉检查均通过。隔离源码目录在 npm 离线模式下完成锁定依赖安装、类型检查、单测、构建与授权测试。成品包含构建时工作区已有的 MPC 实录分析改动。

## MPC 录包查看与调参复算

加载录包后，MPC分析显示当前控制消息的原始状态、目标函数、KKT、求解尝试次数、QP 工作集重算次数、耗时和优化轨迹。参数表单与高级 JSON 共用覆盖配置，明确的零权重有效。点击「重新计算」后可以同页查看新结果。对完整输入快照保留逐节点及终端权重、参考、几何和边界。两套结果使用同一个控制消息 ID，跨来源差值需要对应目标定义一致。[录包解析](../components/analysis/mpc/recorded.ts) · [参数与复算](features/mpc.md#录包输入与求解)

| 控制序号 | 录包目标函数 | 录包 KKT | 尝试次数 / QP 工作集重算次数 | 已发布轨迹点 | 默认离线复算末值 | 复算轮次 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 727 | 0.0006375194443112016 | 0.00543652137381 | 1 / 0 | 31 | 0.000637520166271 | 4 |
| 1510 | 0.0001109940332718514 | 0.00166879741522 | 1 / 0 | 31 | 0.0135979193509 | 4 |


`20261124151605.mcap` 与同名原始 record 得到相同的表中结果。两个周期均缺少逐节点 ACADO 快照，13 项录包分项显示「无数据」。周期 727 的车身航向权重手动设为 0 后，浏览器复算总值约为 0.0006366499043，录包总值仍为 0.0006375194443，跨来源代价差标注「口径未核实」。已核对单独导出录包、同时导出两组结果、切帧保留手改项、重置、换包清空，以及迟到的读取和复算回包。

完整快照样例验证了逐节点 W、独立 WN、控制界及 30×10 仿射边界的内存布局。13 项输入一致时允许显示包括 0 在内的差值。单独改动一项权重时该项和总值提示「目标口径不同」，只改约束仍可以比较同目标的代价。缺字段、冲突快照、异常时间网格、发布值 100、失败状态和打印精度误差有独立断言。[录包单测](../components/analysis/mpc/mpc-recorded.test.ts) · [求解器回归](../analyzer/test/integration/solver-check.mjs)

类型检查、107 项单测、WASM 求解器、桌面与窄屏的完整离线浏览器回归通过。另核对同批次数据转换回归及 `20261123174725.mcap` 和 record 的既有集成断言。四种原有实验在冻结样例的最终状态、控制量、参考、初始代价、逐轮轨迹和原汇总字段与变更前逐项一致。390 px 英文夜间视口下，摘要表在视口内完整显示，多列代价对照在表内横向滚动，航向图和图例位于页末。[浏览器验收](../analyzer/test/browser/mpc-cost.mjs) · [实验结果](../artifacts/wasm-validation.json)

## MPC 逐轮代价分项与页末图表

该版每份成品 2,530,674 字节，SHA-512 为 `f5a3b226bc48d0eae2fd0c80a6f990732ab4413984ae004f7a87040997e8bdb26823685ac82256637a0c21b4cd8cb37a2a8ce8b6305740c94963e4e4a342924b`。

打开录包并选择控制周期，在「MPC分析」点击「运行优化」。页面默认显示本次复算的末轮，可回看初始解和每一轮的 13 项加权代价。「较上一轮」按本轮减上一轮计算，初始解仅显示本轮值。航向图、缩放按钮和图例在页末。选择表格轮次和排序时，图轴继续保持当前视窗。[分项计算](../components/analysis/mpc/cost.ts) · [网页回归](../analyzer/test/browser/mpc-cost.mjs)

同名 `20261124151605.mcap` 和 `.record` 在控制周期 727 的基准复算均执行 4 轮。初始 Total Cost 为 1.796432386080086，末轮约为 0.0006375201663。第 1 轮按变化量绝对值排序时，纵向位置项减少约 1.33870757，速度项减少约 0.344697584。桌面中文和窄屏英文逐行核对了表格、实验 JSON、排序、键盘选轮和图表位置，并验证了切换周期后旧结果清空。

对冻结控制周期 23278 的四种实验，逐轮将 13 项之和与同一求解状态的 ACADO 目标函数对照，最大绝对差为 8.88e-16。四种实验的最终状态、控制输入、参考、轨迹及汇总结果与之前的复算结果逐项一致。单轮上限样本标为未收敛，反馈求解失败样本显示返回码及该轮工作区的代价。类型检查、95 项单测、WASM 求解器校验和完整离线浏览器回归均通过。[求解器回归](../analyzer/test/integration/solver-check.mjs) · [四组实验结果](../artifacts/wasm-validation.json)

## 实际迭代轮次与工作区页首

该版每份成品 2,514,886 字节，SHA-256 为 `dcbe54a019f53f075d64c9a7ed2a1089091abccf91135dd729708a10e6137d1a`，SHA-512 为 `ce7a1abe40d88a9b00563f2e3a5d2be00a30aa229e156731dc4d3eea1c9cb264b1bb146c8f016c616a8fbc0c54d64b811a425ecdb41072c8f7d77b8355810be8`。

离线 Edge 用同名 `20261124151605.mcap` 和 record 核对实际菜单选项。控制序号 727 的帧尝试 6 轮，菜单为「0 · 初始解」及 1–6。控制序号 998 的第 4 轮线搜索未接受候选，原编号可选。控制序号 1510 的帧尝试 28 轮，菜单为 0–28。切换新帧默认显示末轮，在同一规划帧内保留已选轮次。[双格式回归](../analyzer/test/browser/cilqr-cost.mjs)

另用录包样例核对四种边界。明确零次且有初始代价时，菜单只显示初始解。只有帧级最终代价时，空菜单禁用，摘要可读。没有计数、仅记录第 3 和第 9 轮时，菜单依次显示 3 和 9。记录尝试 32 轮时可选到第 32 轮。[轮次单测](../components/analysis/cilqr/cilqr-cost.test.ts)

中英文页首均显示产品标题和操作按钮。原介绍文案已删除。1440 px 桌面视口的标题计算字号为 32 px，390 px 窄屏为 28 px，按钮与标题各自完整可见。根目录和 `dist/` 两份离线入口均通过检查。类型检查、93 项单测及完整浏览器回归通过。[网页验收](../analyzer/test/browser/browser-upgrade.mjs)

## 分析页签标题

该版每份成品 2,514,210 字节，SHA-256 为 `696c4322a8d7f97a68da341bc228a8741aaa7222658fcf000002a9e985aafd1d`，SHA-512 为 `1598f46dc0d4ea7872fc3e2d482392306ddf30500471c2931133d0e6d28bc794f954cb053be9f3ba98ff9acea7b0af7e3b27102e59611ccfe7804af689d333b1`。

离线 Edge 在根目录和 `dist/` 两份成品中逐一核对了页签、页内标题、设置列表和启动页选项。中文显示「CiLQR分析」和「MPC分析」，英文显示「CiLQR Analysis」和「MPC Analysis」。MPC 对照图的 SVG 导出标题随界面语言更新。类型检查、93 项单测及离线浏览器回归通过。[标题回归](../analyzer/test/browser/cilqr-cost.mjs) · [导出回归](../analyzer/test/browser/browser-upgrade.mjs)

## CILQR 总代价分析

该版每份成品 2,517,862 字节，SHA-256 为 `d0c32943ad2cffdf2b2fd9a3f1c073e50e63a249511a4d7190ca423a22e7880e`，SHA-512 为 `004caf3166249276f2199caf5efe39692a4b600a1c4886f8886448945234500e48b1ee861947125db2166baef324958c9d859f58dc77078e3c257ae09672471a`。

`20261124151605.mcap` 与同名原始 record 的三个控制周期均匹配到相同的规划帧与 CILQR 帧，规划起点的六个状态量逐项吻合。旧包保留逐轮总值，分项显示「无数据」。MCAP 的 SHA-256 为 `75dc68a49a2579013559a8f940071e05e84d27841fec569d59882e18111d2708`，record 为 `a4265242df3ffaeb6ae58a96c1ffe1cd476142d2924769ee5852b67fac0d0f45`。[双格式实包回归](../analyzer/test/integration/cilqr-cost.ts)

| 控制序号 | 规划序号 | CILQR 帧 | 尝试次数 | 验收观测 |
| ---: | ---: | ---: | ---: | --- |
| 727 | 150 | 67 | 6 | 初始值约 1.53515567，第 6 轮为 0.3085488475220719，7–28 置灰。 |
| 998 | 204 | 121 | 10 | 第 4 轮线搜索未接受候选，与第 3 轮同为 1.248301556154238，总变化量为 0。 |
| 1510 | 305 | 222 | 28 | 初始解和 28 个尝试轮均可选，第 28 轮为 0.20926469309305085。 |

新协议样本由 Century 的 `CilqrOptimizerCoreTest.RecordsRetainedCostOfEveryAttempt` 实际求解，经 `CilqrDebugPublisher` 序列化。初始总代价为 90.92650000000005，第 1–4 轮分别采用步长 1、0.5、0.5、0.125。第 4–6 轮均保留 72.7934437264811。初始及 6 轮的完整分项与同次总值逐轮相符，第 5、6 轮未更新解的分项和总值变化均为零。将同一发布载荷分别装入 MCAP 和带索引的 Cyber record 后，网页引擎解出的 7 份快照逐字段相同。另用受控输入触发反向求解失败，核对保留解及失败状态。

网页通过类型检查和 93 项单测。离线 Edge 在根目录以 1440 像素中文浅色、在 `dist/` 以 390 像素英文深色对照 MPC 优化页面板和原生下拉外观，核对键盘选轮、两种排序、迟到消息、切帧默认末轮、同帧保留选择、有效零、缺失值和数值列宽。完整浏览器回归另覆盖十页签的拖拽、显隐、启动页及配置迁移。[数值与匹配单测](../components/analysis/cilqr/cilqr-cost.test.ts) · [网页验收](../analyzer/test/browser/cilqr-cost.mjs)

Planning 的发布器、逐轮代价和规划调试传递共 22 个定向用例通过。完整优化器组件测试在修改前的 HEAD 和本次版本记录了相同的 28 个失败项，均停在 `OptimizeShouldKeepLateralGateWhenLegacyLineSearchGateDisabled`。本次新增的逐轮代价用例在完整套件中也通过。

在网页工程设置 `CENTURY_ROOT` 后，运行 `node --import tsx analyzer/test/integration/cilqr-cost.ts` 可复查上述历史录包。运行上述 Planning 代价用例后，将其 Bazel 测试输出 `test.outputs/cilqr-cost.pb` 的路径赋给 `CILQR_COST_PROTO`，再运行 `npm run test:browser` 可复查生产载荷与离线页面的对接。

## 运行状态快速跳转

该版每份成品 2,482,906 字节，SHA-256 为 `f91a632d649c5a75c87864a8d36d7afbc354ebcd47353f8e454bd5cd49ce1dd4`，SHA-512 为 `bca47633746ac901d52bd645c987450a092aea8bc55529af63f2b06bd3322b7e9fd500b1448ef49c0f3dc80a4878c77c18a194d692eaadbf28b5094a51b1af0a`。

`20261123174725.record` 与同名 MCAP 各读取 166,769 条消息和 23,405 个控制周期，读取警告均为零。逐条核对相邻原始状态、控制序号及录包纳秒时间，得到相同的五次进入。MCAP 的 SHA-256 为 `87732b222d9026f3920870e369f60262012bc9adf539998faa07654339221975`，record 为 `b67bbfdd5a6328bdb79d53da8fa9127ac5b451563523e87e3ef4ffe2781959c7`。[双格式断言](../analyzer/test/integration/records.ts) · [结果](../artifacts/record-validation.json)

| 控制序号 | 状态转移 | 录包相对时间（s） |
| ---: | --- | ---: |
| 1106 | ERROR → STATIONARY | 1.688109172 |
| 1107 | STATIONARY → ERROR | 1.704564545 |
| 1119 | ERROR → STATIONARY | 1.945867982 |
| 1122 | STATIONARY → STARTING | 2.007111866 |
| 1248 | STARTING → NORMAL | 4.526724730 |

- **操作与显示**　在离线 Edge 157.0.4341.60 中，从根目录 HTML 用 1440 × 1000 中文浅色打开 MCAP，从 `dist/` HTML 用 390 × 844 英文夜间打开 record。手输 1106、1119 与按进入 STATIONARY 往返定位所得时间轴、原始状态、UML 节点、箭头、转移摘要及转移表高亮一致。连续点击两次「下一次」最终停在 1119。两视口中定位按钮的阅读位置偏移均为 0 CSS 像素。与主时间轴对照了控件字体、字号、边框与圆角，并验证窄屏无页面横向溢出。实包跳转后，已放大的轨迹刻度、叠加周期 1248 及曲线勾选得到保留。[桌面实包](../output/playwright/state-navigation.png) · [窄屏实包](../output/playwright/state-navigation-mobile.png)
- **条件与关联**　实包的 1248 能确认进入 NORMAL。其实际命中分支缺少可验证输入，列表显示「具体条件未知」。带原始调度输入的样例分别命中最长驻留和误差确认，两个条件同时满足时最长驻留优先。另核对等于阈值、零与假、版本冲突、缺值、状态别名、重复序号和跨文件。底盘 12 有事件且无关联控制周期，底盘 13 被两周期消费并定位到第一个。验证了自环执行证据、多分支箭头、键盘、组件独立筛选和定义切换时的迟到回复。[事件单测](../components/analysis/runtime_state/state-events.test.ts) · [成品回归](../analyzer/test/browser/state-navigation.mjs)
- **验收范围**　Node.js 22.23.1 的类型检查、90 项单测、指定双格式实包回归、完整离线网页回归及项目 Proto 回归通过。独立授权回归使用随附录包样例，覆盖两域四种口令组合、到期及恢复。授权脚本固定读取的历史 `20261116153634.mcap` 在本机缺失。运行状态的双格式实包验证使用上表对应的 11 月 23 日录包。
- **事件查询耗时**　在已建好索引的同一 MCAP 上，使用 Node.js 22.23.1 连续调用控制组件的 `stateEvents` 七次，每次返回相同五条记录。查询耗时中位数为 1.181 ms，范围 1.130～1.904 ms，计时区间为方法调用至返回五条事件。
- **开发约束**　按既有需求、README、当前源码和历次验收记录整理外观、操作和算法约定。新界面须用同视口对照控件、用同一输入核对计算，并记录差异和受限项。现行约束索引见本地指南 `docs/AGENTS.md`。

## 轨迹预览曲线与英文文件名

该版两份 HTML 各 2,432,266 字节，SHA-256 为 `5df97517edc241ed7d2a70914a7a63b054a54ea26f86ea19b144fcefd365cd53`，SHA-512 为 `670bc596dc607c8bd63bf70ca22f445777a0783bca2b301058683758304b62f2d76b677f0141ee28d369162bb86a3a7c0a36860b45b13fd09a6677b4ee23b2b3`。

预览选择卡片与曲线图例使用相同的三个名称。英文依次为 Planned trajectory、Control reference trajectory 和 Control target trajectory。构建脚本将英文产品名转换为小写下划线基名，独立构建回归使用同名工程目录及 HTML 入口。网页标题使用当前界面语言。Node.js 22 类型检查和 85 项单元测试通过。[轨迹预览](../analyzer/app/main.ts) · [发布路径](../build/paths.ts)

离线 Edge 从英文文件名入口打开 `20261123174725.mcap`，叠加序号 22652 与 22653。在中英文界面逐项比对卡片名称、两个周期的六项图例、CSV 的 `series` 列和 SVG 图例，结果一致。项目 Proto、访问授权和独立临时目录的锁文件安装、构建及双副本校验均通过。[实包网页回归](../analyzer/test/browser/browser-upgrade.mjs) · [独立构建回归](../analyzer/test/integration/standalone-check.mjs)

## 成品文件及网页更名

该版根目录和 `dist/` 各包含一份名为 `自动驾驶性能分析.html` 的交付页面，每份 2,431,290 字节，SHA-256 为 `bdb6527f93076176a4ce03d9b6fbfc0908eadacd1b5cb8b9455a641f3397209a`，SHA-512 为 `9c814778af3a2e4cee81b90afc0d4edc65a9b82e779dd76f7bd3129c9ae7683f137b7347d8ed32361e44c7f52917f8802c42b29694f0890e92de83cb45f198a2`。分别读取两份成品，在运行 JavaScript 前核对 HTML 的 `<title>` 为「自动驾驶性能分析」。两个文件逐字节一致。Node.js 22 类型检查、85 项单元测试及基于已有周期快照的四种 MPC 对照实验通过。[构建入口](../build/build.mjs) · [名称词条](../base/i18n/product.json)

离线 Edge 157.0.4341.60 从两个中文文件名入口打开实包。工作区页头、浏览器标签、航向 SVG 的中文标题及轨迹 SVG 的英文标题与所选语言一致。带口令页面切换到英文后显示 Autonomous Driving Performance Analysis，解锁并切回中文后，页头和标签均显示「自动驾驶性能分析」。在同一测试浏览器和临时目录内更名后重开，已保存的英文偏好和分析配置名称均成功恢复。[网页及导出回归](../analyzer/test/browser/browser-upgrade.mjs) · [解锁窗口回归](../analyzer/test/browser/access-check.mjs)

项目 Proto 的本地文件及 HTTP 测试入口均使用新文件名。独立临时目录从锁文件安装依赖，通过类型检查、单测、加密构建和授权回归，并核对新文件名、启动标题及双副本内容。[项目 Proto 回归](../analyzer/test/browser/browser-proto.mjs) · [独立构建](../analyzer/test/integration/standalone-check.mjs)

## 坐标、航向角与车速独立选择积分起点

该版两份交付文件各 2,427,616 字节，SHA-256 为 `122d7d635fe6b0c7e2a0477eb6ac249f3ad355eb15c64201b2fcd9d61e0885b8`，SHA-512 为 `5bae4131cfc205c9719e8b36fe1fdd49efe87a41de88660823f82935f003022750eacaee2aadd98de91ee901a3c89b12026be6fe064e770b6d2757e189fe356b`。

用 `20261123174725.mcap` 和同名 record 核对控制序号 1248。表中的时间同时对应平面坐标、两条航向和车速的首个积分节点。规划起始点使用 `debug.cilqr_data.x0`，按位置吻合的零里程节点对齐。时间和位置匹配分别使用本周期实际消费规划对应的两个调试点。[双格式数据](../artifacts/record-validation.json)

| 起点 | 起点预测时间（s） | 地图 X（m） | 地图 Y（m） | 起点车速（m/s） |
| --- | ---: | ---: | ---: | ---: |
| 规划起始点 | 0.330263615 | −2379.290342 | 2219.425214 | 1.258193135 |
| 时间匹配点 | 0 | −2378.917421 | 2219.316452 | 1.095033883 |
| 位置匹配点 | 0.018814564 | −2378.937576 | 2219.322314 | 1.104282970 |

两种格式全部坐标及航向积分结果的 SHA-256 同为 `169cedc3e43b709972d340438dca68517fb1e96ba170d4a0b2a85c25623f0cb5`。含三个起点的速度数据均为 `fa047fd6c18b7c92ad94053fc342c5c6f1f8986c59dac7f4e147df632f4d6669`。Node.js 22.23.1 下类型检查和 85 项单测通过。专项用例覆盖倒挡符号、从窗前累计到零点、跨越 ±π、缺少部分 `x0` 字段、旧版规划路径和旧配置独立迁移。[起点专项](../components/analysis/trajectory/integration-start.test.ts) · [实包核对](../analyzer/test/integration/records.ts)

离线 Edge 157.0.4341.60 从根目录 HTML 打开 MCAP，从 `dist/` HTML 打开 record。三页的悬停窗口和高级配置均按指定顺序显示三个选项。在 1440 px 中文桌面视口，各起点下拉框均为 93 × 27 CSS px；在 390 px 英文窄屏视口，均为 117 × 27 CSS px。逐个与原间距比较，选框向右移动 6 px，均位于窗口内。说明窗口最大宽度 420 px，长说明可滚动。窄屏触控使用桌面浏览器模拟。[实包截图](../output/playwright/speed-integration-1248.png) · [布局测量](../analyzer/test/browser/speed-series.mjs)

网页回归验证了从两条航向曲线任一入口修改后同页同步，坐标、航向和速度分别保存。高级配置一次提交三种不同的选择后，逐页重开均读到对应值。旧配置、导入导出、刷新、取消、切换中的周期及缩放、按新起点导出的航向 CSV 均通过。仅更改起点时，Worker 重新配置请求为 0。独立设置口令与项目 Proto 回归通过。[离线回归](../analyzer/test/browser/browser-upgrade.mjs) · [授权回归](../analyzer/test/browser/access-check.mjs)

## 速度序列与积分起点

该版两份交付文件各 2,403,680 字节，SHA-256 为 `7471627f92fd8ca88b79b8c0eb3abca1ea837de1ec5b1e0befa12a1e846f45df`，SHA-512 为 `a4a08e036ffadbcaebf4d5d4ce2b0020ed53cf227303ef91ba623bfc9554c4fc98be255dab12c92835b09558eeeb801108cdaa3190b3f44764d7c6a2a5f6cd13`。

使用同名 `20261123174725.mcap` 和 `.record` 的控制序号 1248。两种格式均读取 166,769 条消息和 23,405 个控制周期，读取警告为零。独立从原始点逐段核对加加速度和积分车速，包含两种积分模式在内的全部速度数据得到相同 SHA-256 `d798cf2838045e2b68610f2f2d013e0ec52abfd59cefaeae37b467895449fa97`。[双格式结果](../artifacts/record-validation.json) · [逐节点核对](../analyzer/test/integration/records.ts)

| 积分起点 | 起点预测时间（s） | 起点车速（m/s） | 加速度差分段数 | 末节点积分车速（m/s） |
| --- | ---: | ---: | ---: | ---: |
| 位置匹配点 | 0.018814564 | 1.104282970 | 16 | 2.602483993 |
| 时间匹配点 | 0 | 1.095033883 | 17 | 2.602108405 |

预测域内 75 个原始规划节点中有 17 个缺少 `da`。位置匹配点起步较晚，首段使用位置匹配点已录的加加速度。两个起点的曲线都保留在同一个控制预测时间轴上。

Node.js 22.23.1 类型检查与全部 81 项单元测试通过。专项用例覆盖不等间隔、正倒挡、有效零、缺失加加速度、窗前起算、局部截断、匹配时间冲突、旧配置、缺失地图位姿、ACADO 终端行和部分求解输出。[速度单测](../components/analysis/speed/speed.test.ts)

离线 Edge 157.0.4341.60 从根目录 HTML 打开 MCAP，在 1440 × 1000 中文浅色视口核对四条曲线。从 `dist/` HTML 打开 record，在 390 × 844 英文夜间视口复测，并以桌面浏览器的触屏模拟打开积分说明。鼠标可移入窗口，键盘可选择起点并用 Esc 关闭，差分区间可展开查看。四个积分提示均通过默认 1 s、0.8 s 和立即显示的延迟检查。[速度页实包截图](../output/playwright/speed-integration-1248.png) · [成品回归](../analyzer/test/browser/browser-upgrade.mjs)

两个入口切换起点后均保留当前序号、勾选和缩放，Worker 重新配置次数为 0。验证了设置草稿放弃、刷新恢复、缺少新字段的 v1 配置导入，以及带时间匹配选择的 JSON 往返。隐藏控制目标时，CSV 仍有四条序列和各节点来源，SVG 使用当前语言并只画可见曲线。速度图的单轴缩放、平移、还原以及空图隐藏按钮均通过。独立口令回归验证悬停修改经设置授权生效，取消授权保留原值。项目 Proto 回归通过。[双入口测试](../analyzer/test/browser/speed-series.mjs) · [授权测试](../analyzer/test/browser/access-check.mjs)

## 设置退出与切页确认

该版两份交付文件各 2,349,612 字节，SHA-256 为 `e0c93875deb9171e75aa5ef04cb069fb215b6c53c752fdaad74b1e4fefce7be3`，SHA-512 为 `4f636c3293d6ea66292d06c84466447ce7ed7b24b52df41c1615b01d8387f6e68687c65fa5249578fbceff39860673486303c192b400d0c72fbc57ff5f898190`。

- 使用离线 Edge 157.0.4341.60 验证根目录成品的 1440 × 1000 中文浅色界面，以及 `dist/` 成品的 390 × 844 英文夜间界面。四种退出入口均在修改后弹框，改回原值后直接关闭。核对了三键顺序、「取消」默认焦点、Esc 回到原标签、保存后刷新、放弃后恢复，以及取消后 JSON 输入和滚动位置。框内留白和从输入框拖至框外均保留设置窗口。窄屏触控使用 Playwright 模拟。[设置交互回归](../analyzer/test/browser/settings-leave.mjs)
- 高级 JSON 未勾选时，保存会提示勾选并保留文本。勾选后保存语法错误的 JSON 会在原页显示解析原因，修正后保存进入目标标签。延迟读取导入文件时连续请求两个设置标签，读完后弹框指向最后选择的标签，保存使用导入后的值。[设置交互回归](../analyzer/test/browser/settings-leave.mjs)
- 项目目录保存后进入信号映射页，放弃替换目录后恢复原选择。取消候选索引扫描和注入 Worker 读取错误均保留当前标签及输入，重试成功提交一次。授权回归用测试时钟覆盖确认框打开时网页到期，以及点击「保存」后设置授权到期，重新验证后可继续编辑原草稿。[项目 Proto 回归](../analyzer/test/browser/browser-proto.mjs) · [授权回归](../analyzer/test/browser/access-check.mjs)
- 在 `20261123174725.mcap` 打开期间，通过切页确认保存标签布局。当前周期、叠加周期、自车坐标和图轴刻度均保留，布局回归中 Worker 的配置请求增量为 0。类型检查、74 项单元测试、离线浏览器、项目 Proto 和授权回归全部通过。[实包浏览器回归](../analyzer/test/browser/browser-upgrade.mjs)

## 故障筛选行与表内阻断汇总

该版两份交付文件各 2,342,504 字节，SHA-256 为 `6437d22a87b65448c8a197fbefc0ba3fcb33bf627d442a567474289b55d3d37f`，SHA-512 为 `1dda0f99c7280a8e90966afffc9963a49a9b5146a5b0a9fc1fc330850b7590e0a40c44badbbb2a002e94d9d5dc61ef49abc5d0a1b4ab432f3e10e7acb4ee9446`。

- 在离线 Edge 157.0.4341.60 验证中英文界面，根目录入口使用 1440 × 1000 桌面视口，`dist/` 入口使用 390 × 844 窄屏。桌面状态筛选与导出范围在同一行，窄屏按控件宽度换行。另在 320、390、420、768、1024、1280、1440 CSS 像素宽度逐行测量，导出控件的右边缘与筛选行右边缘偏差均为 0，页面横向溢出均为 0。全包导出期间出现的取消按钮也与该右边缘对齐。[布局与导出回归](../analyzer/test/browser/mpc-diagnostics.mjs) · [取消导出回归](../analyzer/test/browser/browser-upgrade.mjs)
- 实包 `control.mcap` 序号 158 的底盘挡位阻断显示为一条汇总和一条可查看原因的故障明细。序号 206 的 12 项阻断只生成一条汇总，按 `chassis.input.gear` 搜索后汇总数量为 1。清空控制来源、关键词无匹配或切到只有警告的周期均隐去汇总。首行参与分页，翻到第二页后不会重复显示。[序号 158 实包截图](../output/playwright/faults-toolbar-control-158.png)
- 旧协议实包 `20261123_control_error1.mcap` 的序号 219345 在 JSON 中保留原始整周期阻断标志 `true`，95 个故障槽位的逐项阻断均为 `null`。只勾选控制并筛选「是否阻断 → 是」时，明细和汇总行均为零。
- Node.js 22 类型检查、全部 74 项单元测试和离线浏览器回归通过。成品回归核对了当前周期及全包 CSV／JSON、应用筛选、切换周期和取消导出。布局测量使用桌面浏览器和模拟窄屏视口。

## 固定航向曲线名称

该版两份交付文件各 2,342,532 字节，SHA-256 为 `c60221eb58e8038acb4121e6c00415ddded1f05f02bc86bc70f7e33c4e4b7130`，SHA-512 为 `073dbad1f22874b811bb98658ff66b9c23b326818fe53088e066d8bea98934a80c2d8c8ccc93f008919c964824d7c466a321d6fc7e47d63a5c2210a5cec31b8a`。

- 根目录成品的设置菜单包含六个标签。在「信号映射」按向右键直接进入「标签页显示」。「高级配置」生成的 JSON 草稿只包含可编辑项。从旧本地配置启动、导入含自定义名称的文件、导入缺少 `labels` 的配置，以及在高级 JSON 中手填名称后应用、导出并刷新，均得到同一组八条内置名称。其他可编辑字段和标签布局可随配置保存。[设置与导出回归](../analyzer/test/browser/tab-layout.mjs)
- 离线 Edge 157.0.4341.60 从 `dist/` 成品载入预置了八个自定义曲线名称的旧配置，打开 `20261123174725.mcap`，跳至控制序号 22652。中英文界面的八个选项和导出的 SVG 均使用对应语言的内置名称，两种界面的 CSV 均写入内置中文名及对应的 `series_key`。浏览器页面错误数为零。[图例与导出](../analyzer/app/main.ts)
- 通过 Node.js 22 类型检查、全部 74 项单元测试、record／MCAP 回归、离线浏览器及项目 Proto 回归。单测覆盖旧配置名称迁移、额外标签键、信号映射自定义显示名，以及直接将带旧名称的配置传给序列重建的情况。[名称与序列回归](../components/analysis/heading/travel.test.ts) · [成品回归](../analyzer/test/browser/browser-upgrade.mjs)

## MPC 完整故障清单及阻断归因

该版两份交付文件各 2,344,428 字节，SHA-256 为 `24fd70cfd2b839f560691376c8af9d3771daf6b2efea0c9cf6a4f9b81241a820`，SHA-512 为 `c9d1ef9dfd6720f4db7c7e1dc6c3d215e2553f900fe5a1c426c82ddba62c4401e69dfb6d17d4d63026c6b54abb8f5e037634d11fc96b12934e3b4587b35b4768`。

- 实现时 Century 本地检出为 `5ac65a3df`。诊断发布逻辑、信号注册表和消息协议与方案基线 `0df4807cd` 逐字节相同。生成器核对了 97 个故障枚举与 97 个注册项，并提取 3 个独立的信息枚举。来源 SHA-256 已写入生成字典。[生成字典](../components/recording/catalog.json) · [旧版字典](../components/recording/legacy-control-catalog.json)
- 在内嵌 98 个故障槽位的历史控制进程录包 `data/analysis/mpc_diagnostics_20261123_0DIVZE/control.mcap` 核对了下表。该文件 SHA-256 为 `ee834c29ceaae1ba45037ca7abdc54ebce0c413f506c1f66b4cfc6dafd4e9a71`。[成品中的阻断故障及原因](../output/playwright/mpc-blocking-control-158.png) · [实包回归](../analyzer/test/integration/records.ts)

| 控制序号 | 录包依据 | 本周期 MPC 是否阻断 | 逐项结果 |
| ---: | --- | --- | --- |
| 0 | 警告位 10，信息位 0、1 | 否 | IMU 整路消息缺失，记录原因为 `kMissing`，阻断为否 |
| 56 | 信息位 1 | 否 | 等待首次路由请求，阻断为否 |
| 107 | 等级 NONE，各位图显式为零 | 否 | 全部槽位未触发，阻断为否 |
| 158 | 错误位 18，低字为 262144 | 是 | `chassis.input.gear` 阻断为是，原因为 `kOutOfRange\|kLifecycleViolation` |

- `20261123174725.record` 和同名 MCAP 各读到 166,769 条消息、23,405 个控制周期，读取警告均为零。序号 23278 的 335 行诊断内容逐项一致，含 98 个故障槽位和 3 个信息槽位，明细 SHA-256 为 `2de6180ea2a2aaed476f440eb5e9dfcee8dfbd3979c7b8ca74e627d38522915c`。位号 36 在该录包对应 `aeb.input.ready`，在当前定义对应 `enhancer.status.cycle`。旧汇总格式实包 `20261123_control_error1.mcap` 的序号 219345 上报整周期阻断为是，95 个旧故障项的逐项阻断均为未知。[双格式结果](../artifacts/record-validation.json)
- Node.js 22.23.1 类型检查和 74 项单元测试全部通过。混合版本同主题、配置历史字典、项目 Proto 与录包冲突、位 63／64、未映射位 127、字段缺失、位图冲突、全零及无故障描述均有回归。当前 97 槽版本使用与源码枚举一致的 MCAP 样例，历史 98 槽和旧汇总格式均使用了实际录包。[边界用例](../components/analysis/faults/mpc-diagnostics.test.ts)
- 将当前 Century 控制单测基准 `modules/control/testdata/mpc_controller_test/result_stop_overshoot_0.pb.txt` 中的完整诊断字按当前枚举展开，得到 100 个槽位。警告位为 10、24、34、35、66、72，信息位为 1、2，两段错误字均为零，本周期阻断为否。
- 从根目录和 `dist/` 的加密 HTML 在离线 Edge 157.0.4341.60 中验收了 1440 × 1000 和 390 × 844 视口。两份成品默认均显示当前协议的 100 个槽位，六帧样例全包均导出 601 条槽位记录（含一个额外的已置位未知槽位）。已验证中英文、浅色和夜间模式、摘要独立于筛选、CSV/JSON 三态、后台切换周期、取消导出，以及项目 Proto 回归。隔离临时目录从锁文件安装依赖，使用随工程携带的字典完成独立构建和口令回归。[成品回归](../analyzer/test/browser/mpc-diagnostics.mjs)
- 在 `dist/` 成品打开 `20261123174725.mcap`，使用默认的全包 JSON 导出全部来源。浏览器向测试文件写入接口送出 10,818 块、3,059,316,785 字节，共 4,272,809 条诊断。其中 2,293,690 条为故障槽位，70,215 条为信息槽位，分别等于 23,405 个控制周期乘以 98 和 3。导出期间成功跳到控制序号 22652。独立 Node 流式核对得到相同的字节数、总行数和槽位数。大包验收在文件写入接口逐块计数，实际 CSV/JSON 下载使用小包核对。系统保存对话框和同体量 Blob 下载未实测。[导出实现](../components/analysis/faults/fault-export.ts)

## 耗时页阅读位置与标签切换验收

此前在 1200 × 760 视口查看第 3 张耗时图时，选择下一周期会使文档滚动位置从 2274 px 跳到 308 px，查询完成后才回到原处。新版在离线 Edge 157.0.4341.60 上得到以下结果，位移单位均为 CSS 像素。[滚动回归](../analyzer/test/browser/timing-navigation.mjs)

| 视口 | 多组件样例的最大阅读位置偏差 | 更新后表内保留的横向 / 纵向位置 | 实包切换周期时图的最大位置偏差 |
| --- | ---: | ---: | ---: |
| 1200 × 760 | 0 | 0 / 170 | 0 |
| 390 × 640 | 0.40625 | 100 / 170 | 0.40625 |

- 在多组件样例中延迟实际 Worker 回复，等待期间从图滚到表内，随后先交付最新回复、再交付旧回复。上方规划表的 24 个项目退出时窗后，文档滚动量在两个视口分别补偿 536 px、517 px，查看的组件图保持在原处。检查了曲线消失后的相邻图、空结果、取消查询、中英文时窗提示和切回同图对比后的坐标范围。
- 在时间轴收起及载入数据后切换标签，检查了八个分析页与吸顶导航之间的 14 px 间距。深处再次点击当前标签，以及离开耗时页后收到旧回复时，所读位置均得到保留。[导航入口](../analyzer/app/main.ts) · [耗时面板](../analyzer/webui/pages/timing/timing-panel.ts)
- 实包采用指定的 `20261123174725.mcap`，共 166,769 条消息、23,405 个控制周期，文件 SHA-256 为 `87732b222d9026f3920870e369f60262012bc9adf539998faa07654339221975`。从控制序号 22664 切至 22665 时，对查询发起至显示结果逐帧采样。新时窗为 432.366780～433.366780 s，共 28 项耗时。另核对 430～450 s 的 1,000 个控制样本和 200 个 CILQR 样本，总耗时均值分别显示为 3.556 ms、13.655 ms。
- Node.js 22.23.1 下通过类型检查、70 项单测、独立加密构建及完整离线浏览器回归。两个成品入口均覆盖。旧样本 `20261116153634.mcap` 本轮未取得，其专属校验值保留在同一回归入口。[浏览器回归](../analyzer/test/browser/browser-upgrade.mjs)

## 多状态机向下排布验收

- 在 1440 像素宽的离线 Edge 页面依次勾选控制、底盘、规划。上一版前两张卡片各宽约 662 CSS 像素，并按来源顺序显示。新版三张卡片均宽 1338 CSS 像素，左边缘均为 51 CSS 像素，按控制、底盘、规划从上到下排列。取消控制再勾选后，顺序为底盘、规划、控制。[组件编排](../analyzer/webui/pages/runtime_state/runtime-state-panel.ts) · [布局样式](../analyzer/webui/resources/style.css)
- 从 `dist/` 成品检查 390、1099、1100、1440、1920 像素五种视口，三张卡片均占满一行、逐张向下排列，页面无横向溢出。多组件 MCAP 样例同时高亮控制的 `OFF → STATIONARY` 和规划的 `DEFAULT → PREPARE`。取消并重新勾选已导入文件的组件后，来源和子图得到保留。[中文纵排效果](../output/playwright/upgrade-component-uml-stacked.png) · [英文夜间效果](../output/playwright/upgrade-component-uml-stacked-dark.png)
- Node.js 22.23.1 下通过类型检查、70 项单元测试和独立加密构建。从根目录及 `dist/` 入口运行的离线网页回归在 Linux Microsoft Edge 157.0.4341.60 通过。[网页回归](../analyzer/test/browser/browser-upgrade.mjs)

## 组件多选与 UML 状态图验收

该版成品每份 2,276,560 字节，SHA-256 为 `5b23e0ed50014f518dcb4342fae65d3d6159c540a61b4c5f99b5143c1c9c28f6`，SHA-512 为 `fef127a3909cc0291d5c4cf00b69e7bb0e44a9e413b3f2e4fbced2c1f0b93130ed70b09bd929ad7165218313863c542ba37a5ad2ae382450ea25306ee40b1ea1`。

- 控制图保留六个状态和含起点在内的 18 个方向，来源显示「默认控制组件状态机」。规划图逐项对照 `OverTakeFsm::InitOverTakeFsm` 中注册的 22 个条件、`FsmCondition` 的实现和 `ADCTrajectory.OvertakeReportState` 的八个编号。图中有一个起点、八个状态和 14 个跨状态方向，另以节点活动表示八个同状态处理。箭头高亮依据可比较的相邻消息。四个恒假守卫保留 `[false]` 标注。[控制定义](../components/analysis/runtime_state/mpc-state-machine.ts) · [规划定义](../components/analysis/runtime_state/planning-state-machine.ts) · [拓扑与布局回归](../analyzer/session/core.test.ts)
- 所读 Century 规划文件 `lane_overtake_fsm.cc` 的 SHA-256 为 `ab3a342d9d1131fba3b84bec5898f55b39e150478ac450dd3e35182dc6797433`，`lane_overtake_condition.cc` 为 `c5714de453d38807f220c499414462a318a60c9c669a7e98d51689370a027725`，`planning.proto` 为 `d106e9994155bd726cd0bdd0fc3ea7f00ed51b633acccd04e1c21fcd520a31fc`。这三个文件分别给出转移顺序、守卫逻辑和发布枚举。
- 原始 `20261116153634.record` 和 `20261116153634.mcap` 各含 29,551 个控制周期。在控制序号 2066，两种格式均读到控制的 `STARTING → NORMAL`，关联底盘序号 4859 为 `COMPLETE_AUTO_DRIVE`、定位为 `NORMAL`、CILQR 为 `kSuccess`。关联规划序号 421 缺少 `overtake_state`。规划架构完整显示，该周期的规划高亮留空。规划正向跳转的显示使用带字段的 MCAP 样例验收。[实包回归](../analyzer/test/integration/records.ts) · [多组件样例](../testing/fixtures/upgrade-fixture.ts)
- 从根目录成品验证默认选中控制、复选及全部取消、单卡展开、再次勾选恢复文件和子图。控制与规划各自导入文件、恢复默认及处理异步读取。规划文件延迟返回期间切换到底盘，结果仍归属规划。中英文切换后两个默认来源及规划守卫正常翻译，同页各 SVG 箭头标识均唯一。[离线网页回归](../analyzer/test/browser/browser-upgrade.mjs) · [英文夜间效果](../output/playwright/upgrade-component-uml-dark.png)
- 从 `dist/` 成品载入多组件 MCAP 样例，同一控制周期内，控制高亮 `OFF → STATIONARY`，规划高亮 `DEFAULT → PREPARE`，底盘独立高亮数值 `0 → 2`。对应序号分别为 1 → 2、100 → 101、12 → 13。模拟 `OVERTAKE → FAIL` 时保留观测摘要，并提示源码守卫禁用。1440 像素宽度下两卡并排且节点文字实测均至少 12 CSS 像素，390 像素宽度下卡片纵向排列、页面无横向溢出。另验证了 65 状态、64 个方向的观测图完整展开及收起。[并排效果](../output/playwright/upgrade-component-uml-comparison.png) · [卡片与录包回归](../analyzer/test/browser/browser-upgrade.mjs)
- 在 Node.js 22.23.1 和 Linux Microsoft Edge 157.0.4341.60 下，类型检查、70 项单元测试、独立加密构建、两种格式的实包回归、离线浏览器回归及项目 Proto 刷新回归均通过。

## 未加载录包时的拖放区验收

该版成品每份 2,211,608 字节，SHA-256 为 `9e4d324bd1da150188b7bd94cbbcaf5b1189913df148140490a30fc279d070e7`，SHA-512 为 `e5181cdfe2358d381999000002408426aea8aceca69c22b36ccd46ecb3a916df7e74b18d49d25375d0d777d042e162e72db57d51adc4c69498046270d9a68092`。

- 离线打开根目录成品，在 1440 × 1000 视口实测拖放区为 1380 × 400 像素，上一版高度约 155 像素。打开 `dist/` 成品，在 390 × 844 视口实测为 370 × 337.6 像素，上一版高度约 177 像素。844 × 390 与 1920 × 1440 视口分别测得 200 和 480 像素高。窄屏切至英文夜间模式后，提示换行并保持居中。[尺寸回归](../analyzer/test/browser/browser-upgrade.mjs)
- 从两个成品的拖放区右下边缘拖入无效文件后，可在原区域重新拖入两个 MCAP 分段，共读到 2 个文件、8 个控制周期。载入后拖放区收起，点击「关闭数据集」后恢复至原高度。另在窄屏回归中从左下边缘拖入单个 MCAP 并读取当前状态。拖放和窄屏验收使用 Linux 上的 Playwright 和离线 Microsoft Edge 157.0.4341.60。[录包样例](../testing/fixtures/upgrade-fixture.ts)
- Node.js 22.23.1 下通过 `npm run check`、全部 67 项单元测试、`npm run build` 和 `npm run test:browser`。

## 内置 MPC 控制器状态机验收

该版成品每份 2,211,172 字节，SHA-256 为 `f7395541326f3d17828b69005dd911d0b0a7da4b63c15c623e5f9481baf6119b`，SHA-512 为 `615a12567fc46506c363de467cc892f807633b92d3bce5351558a961c94062e8cda11ab9008e99ea5b6a991208ad82e89a6b523ccb2ff6812167901f308fd78a`。

- 源码取自 `CENTURY_ROOT/modules/control`。核对了 `Reset`、`Schedule`、全局及各状态转移判定、静止转角门控和状态动作。所读 `controller/mpc_controller.cc` 的 SHA-256 为 `ddd8f162df33d6bbcf336f626c40417dc9ebf93f3f0b32bdeaa9bbcb913c65e7`，`proto/control_cmd.proto` 为 `3227a122a7ff43b1ae476f4f18e7a68df2c775aefa8194b634836adba8fc72cb`。内置映射的六个名称及编号与 Proto 一致。包含起点在内的全部 18 个方向也与同一检出目录中 `docs/technical_documents/control_mpc_state_machine_detailed_design_cn.md` 的生命周期图和故障入口图逐项一致。[内置定义](../components/analysis/runtime_state/mpc-state-machine.ts) · [拓扑与数值回归](../analyzer/session/core.test.ts)
- 离线 Edge 从根目录成品打开「运行状态」，未载入录包时显示六个状态、一个起点及 18 条边，无节点或边高亮。验证了 JSON、Mermaid 与多图切换，首次和已有自定义图时导入无效文件均保留当前显示。恢复内置图后仍选中原控制周期，刷新后默认使用内置图。英文界面的内置状态动作和转移条件随语言切换，自定义说明保留文件原文。[网页回归](../analyzer/test/browser/browser-upgrade.mjs)
- 原始 `20261116153634.record` 和 `20261116153634.mcap` 各含 29,551 个控制周期。在录包相对时间 8.422216689 s，两种格式均读到序号 `2065 → 2066` 的 `STARTING → NORMAL`。在 MCAP 页面核对当前节点、箭头和转移表的高亮，下一周期状态保持时箭头高亮消失。该记录确认了跳转方向，具体由最长驻留还是双误差收敛触发，需要对应版本及周期输入判定。[实包回归](../analyzer/test/integration/records.ts) · [浏览器图像](../output/playwright/upgrade-builtin-mpc-state.png)
- 从 `dist/` 成品在 390 × 844 视口载入数值状态 MCAP。原始值 0、1 分别高亮 `OFF`、`STATIONARY` 及其跳转。自定义文件将 0 映射到另一节点时，时间轴和状态图同步更新，恢复内置图后重新显示 `OFF`。缺失值和未知值 99 均无节点高亮，原始值栏分别显示 `—`、`99`。另在同一窄屏的英文夜间界面人为延迟文件读取，分别验证恢复内置及随后导入新文件两种情况，较晚返回的旧文件均未覆盖当前选择。[数值状态样例](../testing/fixtures/upgrade-fixture.ts) · [双入口回归](../analyzer/test/browser/browser-upgrade.mjs)
- Node.js 22.23.1 下 `npm run check`、67 项单元测试、`npm run build`、`npm run test:records` 和 `npm run test:browser` 均通过。浏览器实测环境为 Linux 上的 Microsoft Edge 157.0.4341.60。

## 空图隐藏还原按钮验收

此版成品每份 2,174,400 字节，SHA-256 为 `d89ecf946e18b39e4069379e8513eb229268a78c4aa66fbe8e7f6d4077003f3d`，SHA-512 为 `9e95fdd9ad3c822f114b7cc0aa2592b7c2925041f337220fdde4dc6f4eb407604172d26abcfab55df00954dc9382366dce4513dade2db019a1077692f778f157`。

- 原成品在空白轨迹预览页显示 3 个禁用图标。新版在同一用例中显示 0 个，并收起仅放按钮的空行。两个交付文件分别从实际路径在离线 Edge 打开，载入七周期航向样例、关闭全部曲线、重新显示以及关闭录包后，可见图标数依次为 3、0、3、0。[航向 MCAP 样例](../testing/fixtures/travel-fixture.ts)
- 使用 `20261116153634.mcap` 在轨迹序列页关闭四项曲线，三张图及页标题的还原按钮均隐藏，X、Y 坐标序列标题仍可见。只勾选一条有效曲线即可恢复三组按钮和联动按钮。MPC 求解前为空图，求解成功后可逐轴还原。在只含 5 个控制周期的统计窗口，频谱图隐藏按钮，同页误差时序图显示三个按钮。[离线浏览器回归](../analyzer/test/browser/browser-upgrade.mjs)
- `npm run check`、66 项单元测试、独立加密构建及 `npm run test:browser` 通过。本次浏览器验收环境为 Linux 上的 Microsoft Edge 157.0.4341.60。

## 曲线图按轴还原验收

本节对应上一版成品，每份 2,174,688 字节，SHA-256 为 `d9a8c7512bc465147f6d8392358ea9aeff847fce4d5c179294619b513ff62cb7`，SHA-512 为 `45abd9427b17e70fd4bc9b2f8c674e44df628f42a338405668a8842bc1e977343767138b9f2ac5a5d31282d26584beadb2f10d3996d98848f5c57d2fb150e6f7`。

- Node.js 22.23.1 下通过 `npm run check`、全部 66 项单元测试和 `npm run build`。设置 `CENTURY_ROOT` 指向实包所在的 Century 工程后，`npm run test:browser` 在离线 Edge 157.0.4341.60 通过。
- 使用原始 `20261116153634.mcap` 及多组件 MCAP 样例逐图缩放、平移并比对刻度。覆盖轨迹预览、三张轨迹序列图、航向序列、九张统计图、MPC 优化，以及控制、规划、底盘的耗时分图和同图对比。三个按钮分别还原相应范围，轴线、刻度和轴名可直接点击。验证了轴交界判定、轴上双击、拖出后回到起点、绘图区双击、单图隔离和三图联动。[实包与多组件交互回归](../analyzer/test/browser/browser-upgrade.mjs)
- 在 1440 × 1000 和 540 × 720 视口验证按钮与轴操作，覆盖空图禁用、中英文悬停说明、键盘聚焦及 Enter、空格操作。自车与地图坐标均通过，平面轨迹整图还原后横纵每米的屏幕长度相同。英文夜间 SVG 的刻度与单轴还原后的屏幕视窗一致，密集误差曲线导出保留 1,000 个节点。[图表与导出回归](../analyzer/test/browser/browser-upgrade.mjs)
- 在两个交付文件的实际路径分别离线启动工作区，载入七周期航向样例。在 540 × 900 视口使用浏览器模拟触摸，点击纵轴名和横轴按钮后，刻度分别恢复。触摸验收环境为 Linux 桌面 Edge 的设备模拟。[航向 MCAP 样例](../testing/fixtures/travel-fixture.ts)

## 标签页排序、启动页与布局迁移验收

本节对应成品为 2,167,608 字节，SHA-256 为 `1a389db2fdce823d03372415a1a81c7e04d8a11d12e67bc611532575f80cfd5f`，SHA-512 为 `4373d840af4536af0e1e1be4895d2d227f137072180809e6a823c3d38fea57c53e204f4ce6c67198a19fa0af676a84a0b1663d34faf63cd3ca0d9dcc0dfe4292`。

- Node.js 22.23.1 下通过 `npm run check`、全部 66 项单元测试和独立单文件构建。单测覆盖旧显隐偏好、重复或未知 ID、缺项补齐、无效启动页，以及旧 JSON 保留当前草稿。[兼容用例](../analyzer/common/upgrade.test.ts)
- Linux 上的离线 Edge 157.0.4341.60 从 `file://` 打开加密成品，验证拖拽、键盘上下移、首末按钮状态、取消、刷新恢复、启动页隐藏后回退及全部隐藏后的恢复。将导出的 JSON 导入另一独立浏览器环境，在 390 px 视口核对顺序、显隐和启动页。高级 JSON、恢复默认、旧配置和禁用本地存储时的会话内应用及导出均通过。跨环境迁移使用同机隔离浏览器存储。[布局回归](../analyzer/test/browser/tab-layout.mjs)
- 主回归使用原始 `20261116153634.mcap`，在控制周期 23279 叠加周期 23278 后缩放轨迹图。英文夜间界面调整排序和启动页、隐藏和恢复当前页后，主选时间、叠加、自车坐标和缩放刻度保持一致。布局操作期间发往 Worker 的 `configure` 请求为 0。项目 Proto 目录及四种网页与设置口令组合的离线回归通过。[实包网页回归](../analyzer/test/browser/browser-upgrade.mjs) · [Proto 回归](../analyzer/test/browser/browser-proto.mjs) · [授权回归](../analyzer/test/browser/access-check.mjs)

## 网页运行效率验收

本节性能测量使用此前 2,161,952 字节的成品，SHA-256 为 `e9b888c09b4dc4389941fadc68ad7985e05dc0a129dce0356ac4b12e4002ba25`，SHA-512 为 `bc3beda96ba3fa683e3cf36214a0c491f27d16ab5bc6c245dae21bbc58fb4049fcb9046f9abccc9b8e72bbae9cf22868514759b28707d3aaba70de6acd3ef164`。该版比性能对照版增加 213,144 字节。内嵌 ZSTD WASM 原始大小为 412,634 字节，gzip 压缩为 104,381 字节。

使用 Intel Core i7-14650HX、Linux、Node.js 22.23.1 和离线 Microsoft Edge 157.0.4341.60，视口为 1440 × 1000。原始 MCAP 和 record 的长度及 SHA-256 见下文「真实数据」。对照 HTML 为 1,948,808 字节，SHA-512 为 `4d8f7302ba1096bd2ea49526065934d2a3d4138b292be002d22bfccdeef17c6affeaa0426dc6d1efb83ceede6423781726b1630b18e5282d3032c131c7eea0c7`。核对时 Century 的工具根入口、dist 和两个历史分析入口都对应这个对照版本。

- `npm run check` 和 64 项单元测试通过。专项覆盖 JS 解压后备、损坏块 CRC、原始 64 位值、显式零和缺失字段、复杂投影退回完整解码、晚到的描述符、等时边界和不同文件的重复消息。[专项单测](../analyzer/session/performance.test.ts)
- `test:records` 对 MCAP 与 record 各读出 205,055 条消息及 29,551 个控制周期，读取警告均为 0。两种格式在周期 23278 均得到 31 个参考与 31 个目标节点、237 条故障明细。430～450 s 共 1,000 个控制周期，车身误差与参考的带内相关系数为 0.9974410403。`test:solver` 的四种实验均在 4 次迭代后收敛。[实包验证](../analyzer/test/integration/records.ts) · [求解验证](../analyzer/test/integration/solver-check.mjs)
- 离线网页从真实入口连续选择 12 个不同周期，只发出首末两次周期读取，隐藏分析页的子节点变更计数为 0。展开故障树和设置字段预览能读取所选来源。400 px 视口验证悬停命中屏幕抽样省略的节点，导出误差曲线的 1,000 个节点与宽屏 SVG 逐点一致。折叠的 200 条规划更新事件展开后按原序补齐。另在离线 Worker 中模拟 gzip 资源展开失败，验证仅尝试一次 WASM 初始化，JS 后备成功读取压缩 MCAP 的 4 个控制周期。网页、Proto 目录、双口令四种组合、锁屏恢复和隔离目录独立构建回归均通过。[浏览器验收](../analyzer/test/browser/browser-upgrade.mjs) · [独立构建](../analyzer/test/integration/standalone-check.mjs)

新旧版对真实 MCAP 的全包与 430～450 s 窗口分别执行统计、耗时查询。对返回对象按同一 JSON 数值规则序列化，四组输出的 SHA-256 分别相同，覆盖逐样本误差、频谱频点、带内序列、规划更新事件以及各计时序列和汇总值。逐轮数据与结果摘要保存在 `artifacts/performance-validation.json`。

性能对照使用新旧成品各五轮，轮次交替先后顺序。每种文件组合使用新的浏览器上下文，操作系统文件缓存沿用本机当前状态。打开时间从文件选择事件计到选中周期和轨迹图可见。周期跳转在全包统计已开始后发出，统计覆盖提交到画面更新的延迟。缩放在已更新 SVG 后的下一动画帧计时。内存每约 250 ms 汇总本次浏览器渲染进程的 PSS，各轮取采样最大值。复现命令使用已核对指纹的对照 HTML。[性能测试脚本](../analyzer/test/browser/performance.mjs)

| 场景 | 对照成品 | 本次成品 | 相对变化 |
| --- | ---: | ---: | ---: |
| 打开 MCAP | 11.68 s | 3.86 s | -67.0% |
| 打开 record | 1.94 s | 1.28 s | -34.0% |
| 同时打开 MCAP 和 record | 13.38 s | 4.97 s | -62.8% |
| 全包误差统计 | 9.86 s | 3.80 s | -61.4% |
| 全包运行耗时查询 | 13.08 s | 3.51 s | -73.2% |
| 统计期间未缓存周期跳转 P95 | 9832.2 ms | 48.5 ms | -99.5% |
| 全包误差图缩放 P95 | 55.4 ms | 17.2 ms | -69.0% |
| 空页启动 | 220.5 ms | 232.1 ms | +5.3% |
| 导入 MCAP 时渲染进程 PSS | 610 MiB | 378 MiB | -38.0% |
| 导入 record 时渲染进程 PSS | 584 MiB | 311 MiB | -46.7% |
| 同时导入两份录包时渲染进程 PSS | 675 MiB | 592 MiB | -12.3% |

表中导入、查询和启动采用五轮中位数，内存采用五轮采样峰值的中位数。每版完成 30 次后台统计期间的未缓存跳转、80 次全包图缩放，P95 按样本顺序统计。MCAP 导入的进度消息从每轮 16,543 条降至 36～38 条。全包统计默认折叠的规划更新表由 5,847 行降至 0 行，展开时从完整结果构建。

MCAP 导入降幅目标为 35%，两项全包查询各为 25%，跳转及缩放 P95 上限分别为 250 ms 和 50 ms。启动、record 导入和三种组合的渲染进程内存均在允许的 10% 回退范围内。空页启动中位数增加了 11.6 ms。本次性能数据适用于上述实包、主机与浏览器。

```bash
export CENTURY_ROOT=/path/to/century
npm run test:performance -- /path/to/previous-release.html 5
```

## 空密码入口验收

- 类型检查、56 项单元测试、单文件构建及三项离线 Edge 回归通过。对已发布的网页和设置分别验证了空字符串与本域完整验证值匹配。[单元测试](../components/security/security.test.ts)
- 从全新浏览器上下文覆盖双空、仅网页有密码、仅设置有密码及双密码四种组合。监测密码框实际打开次数，双空时首次加载、打开设置、使用设置快捷入口、跨过七天边界及 IndexedDB 不可用时刷新均为零次。单侧启用密码时仅由受保护入口触发提示。[访问回归](../analyzer/test/browser/access-check.mjs)
- 免密成品载入原始 MCAP 后完成网页交互回归，项目 Proto 的目录选择、重读、授权恢复与清空通过。[网页回归](../analyzer/test/browser/browser-upgrade.mjs) · [Proto 回归](../analyzer/test/browser/browser-proto.mjs)

## 独立源码、双密码与完整性验收

- 源码按 `apps/`、`packages/`、`native/`、`scripts/`、`tests/`、`vendor/` 和 `docs/` 归档。个人目录中运行 `test:standalone`，在临时目录清除 `CENTURY_ROOT`、按锁文件安装依赖，通过类型检查、55 项单元测试、原生求解器重建、单文件独立构建及离线 Edge 安全回归。[独立工程验收](../analyzer/test/integration/standalone-check.mjs)
- 随附的 13 个原生编译单元与历史来源 SHA-256 全部相符。宿主 C++ 编译、链接和求解器初始化通过。使用 Emscripten 7.0.0 在两个不同源码路径构建，`acado.mjs` 和 `acado.wasm` 均逐字节一致。交付 WASM 的 SHA-256 为 `2ff68a783efc02db295c2f3877b1fdcd2504556a6d04b6d7af13262176cdd97a`。[编译来源](../components/analysis/mpc/prebuilt/provenance.json)
- 实包 record 和 MCAP 各解出 205,055 条消息、29,551 个 Control 周期。在序号 23278 对齐到相同的参考与目标，四种 ACADO 对照实验均收敛。最终加密 HTML 的原始 MCAP 全页回归及项目 Proto 目录回归通过。[实包](../analyzer/test/integration/records.ts) · [复算](../analyzer/test/integration/solver-check.mjs) · [网页](../analyzer/test/browser/browser-upgrade.mjs) · [Proto](../analyzer/test/browser/browser-proto.mjs)
- 用不同的测试密码核对主页面和设置的首次验证、错密拒绝、168 小时的边界及存储不可用时重开。真实 MCAP 在锁屏后恢复周期、固定曲线和设置草稿。到期时浏览器端尚在写入的导出被中止，已经准备的 Worker 配置在设置授权到期时未提交。[授权与导出回归](../analyzer/test/browser/access-check.mjs)
- 普通版本更新继续使用原有有效授权，分别轮换两处口令仅使对应授权失效。修改授权密文、修改发布盐或业务密文、回拨已观测到的时钟均触发拒绝或重新验证。SSO 为预留类型接口，企业平台联调另行进行。[密码学边界](../components/security/security.test.ts) · [SSO 契约](../components/security/access.ts)

## 悬停提示延迟步长验收

- 类型检查和单文件构建通过。离线 Edge 验证方向键按 0.1 s 增减、最小值为 0，保存后重开页面可恢复所选值。

## 标签页显示开关验收

- 类型检查、52 项自动测试、单文件构建和两项离线 Edge 回归通过。验证八个标签页默认开启、独立关闭、关闭当前页后切换、刷新记忆、全关恢复和取消编辑。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs) · [browser-proto.mjs](../analyzer/test/browser/browser-proto.mjs)
- 原始 MCAP 中隐藏并重新显示轨迹预览后，控制周期、叠加轨迹和缩放刻度保持一致。英文界面显示「Tab visibility」。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 统一悬停提示延迟验收

- 类型检查、52 项自动测试、单文件构建和离线 Edge 回归通过。单元测试验证旧默认值 0.5 s 升级为 1 s，其他有效旧值和 `0` 可迁移，新字段优先，保存及导出的延迟字段为 `defaults.tooltipDelaySec`。[core.test.ts](../analyzer/session/core.test.ts)
- 浏览器逐一验证轨迹坐标、车身航向、轨迹航向三处积分提示。默认在 999 ms 隐藏、1000 ms 显示，统一改为 0.8 s 后三处均在 799 ms 隐藏、800 ms 显示，值为 `0` 时立即显示。原始 MCAP 的公式、键盘交互和语言切换验证通过。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 运行状态与轨迹坐标积分提示验收

- 类型检查、52 项自动测试、真实 record/MCAP、四种 ACADO 复算和两项离线 Edge 回归通过。两种录包均显示控制序号 2065 → 2066 在 8.422217 s 从启动中进入正常。[records.ts](../analyzer/test/integration/records.ts)
- Edge 验证文件留空、JSON 和 Mermaid 导入、多个状态机切换、文件缺少对应边时保留录包跳转、无效文件保留上一份框架和清空文件。使用当前 MPC 状态机设计文档得到六个生命周期状态、一个初始伪状态和 18 条有向边。`STARTING → NORMAL` 在图和表中均高亮，390 px 视口及夜间主题通过。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)
- 浏览器按测试时钟验证积分提示在 499 ms 尚未显示，500 ms 显示。设置改为 0.8 s 后，在 799 ms 尚未显示，800 ms 显示。检查实际录包悬停显示字段路径、曲率变化率和辛普森公式，按 Esc 关闭。旧配置补齐默认值、零延迟可保存和无效延迟拒绝通过单元测试。[core.test.ts](../analyzer/session/core.test.ts) · [browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 轨迹坐标序列验收

- 类型检查、48 项自动测试、真实 record/MCAP、四种 ACADO 复算和两项离线 Edge 回归通过。单元测试用独立自适应积分结果核对普通和斜行坐标，覆盖有效零值、必要字段缺失、起点不匹配和预测域截断。[core.test.ts](../analyzer/session/core.test.ts)
- 两种录包在控制序号 23278、录包时间 432.668490 s 处读取同一 `debug.cilqr_data.x0`。积分从预测时间 0.271761417 s 的规划零里程节点到 3 s，共输出 70 个有效坐标点。[records.ts](../analyzer/test/integration/records.ts)
- 离线 Edge 验证“轨迹预览 → 轨迹序列 → 航向序列”顺序、共享周期、四项颜色和来源标签、独立开关、坐标切换、三张新增图的逐轴缩放与适配范围。缺少积分初始状态时显示“不可用”。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 完整规划来源标签验收

- 类型检查、46 项自动测试和离线 Edge 回归通过。验证空页面的四张卡片均显示「不可用」，原始 MCAP 中完整规划未勾选时仍显示「录包」并提供与规划期望相同的来源提示，勾选后标签和完整范围均正确。英文切换回归通过。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 轨迹来源标签验收

- 类型检查、46 项自动测试、真实 record/MCAP、四种 ACADO 复算和离线 Edge 回归通过。覆盖轨迹的直接读取、从规划采样重建、补齐节点时间、历史参考缺失及无效目标时间。
- 浏览器验证空页面显示「不可用」，原始 MCAP 的主选周期分别显示「录包」「重建」「录包」，控制参考提示包含规划点字段，英文主题切换后来源标签正确刷新。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 轨迹选择框样式验收

- 类型检查、45 项自动测试和离线 Edge 回归通过。默认视口验证轨迹选择框与航向页共用四列卡片，四个选项的原顺序和初始勾选值通过。用原始 MCAP 核对三个色标的颜色和线型，并验证完整规划开关可切换绘制范围。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 航向分行与配色验收

- 类型检查、45 项自动测试和离线 Edge 回归通过。使用原始 MCAP 验证第一行车身、第二行轨迹，每行依次为规划输出、规划积分、控制参考、控制目标。选择区、曲线绘制和航向 CSV 顺序一致。
- 浅色及夜间主题的每行明暗接近，车身组亮于轨迹组，八条曲线采用不同颜色。色标与曲线一致，夜间 SVG 导出包含八个色阶。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 规划积分航向配色验收

- 类型检查、45 项自动测试和离线 Edge 回归通过。使用原始 MCAP 验证车身和轨迹积分曲线在浅色及夜间主题中采用不同橙色色阶，曲线和图例颜色一致。夜间 SVG 导出保留两个色阶。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 航向选择布局与积分提示验收

- 类型检查、45 项自动测试和离线 Edge 回归通过。1440 px 视口验证八项按规划输出、规划积分、控制参考、控制目标顺序排列为两行，每行四项。
- 使用原始 MCAP 验证两条积分项延迟显示、初值区分、输入路径和公式。移入提示时可继续阅读，按 Esc 或切换页面可关闭。键盘聚焦及 420 px 英文视口内的提示定位通过。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 统计初始区间与故障来源布局验收

- 类型检查、45 项自动测试及离线 Edge 回归通过。空页面、原始 MCAP 和短录包的初始区间均为 0～10 s。短录包按该区间统计了实际记录的 4 个周期。手动分析 430～450 s 及居中快捷窗口的回归通过。
- 1440 px 和 420 px 视口均验证「全选」和「清空」与首行诊断来源对齐，清空按钮位于来源行最右侧。全选、清空和多选导出回归通过。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs)

## 规划积分航向验收

- 类型检查及 45 项自动测试通过。积分测试覆盖正负车速、实际节点间隔、窗口边界、角度跨越 ±π、零值、断点重启和旧配置名称迁移。
- 真实 record 与 MCAP 的控制周期 23278 均验证两条积分曲线覆盖完整预测域，两条初值分别等于对应规划航向，首个积分步与梯形公式一致。原录包及四种 ACADO 复算回归通过。
- 离线 Edge 验证新的规划轨迹航向名称、两条曲线绘制、车身与轨迹筛选及 CSV 导出。原有界面和项目 Proto 目录回归通过。[browser-upgrade.mjs](../analyzer/test/browser/browser-upgrade.mjs) · [browser-proto.mjs](../analyzer/test/browser/browser-proto.mjs)

## 项目 Proto 目录验收

- 类型检查和 42 项自动测试通过。新增样例覆盖 record/MCAP 的字段合并、原有值与类型保留、缺失值、映射冲突、保留位号、目录取消和项目描述符补全。
- 真实 record 与 MCAP 分别配合项目中 411 个 `.proto` 验证。均保留 29,551 个周期，430～450 s 区间有 1,000 个控制样本。46 个 Protobuf 通道都可解码，其中 DreamviewRuntimeConfig 补入 1 个字段。默认空目录的真实录包回归与四类 ACADO 计算回归通过。
- Edge 离线文件页验证了文件夹选择、更换、清空、字段树、冲突来源提示和当前周期恢复。记忆目录、重新扫描、重新授权和取消回归使用 Chromium 管理的真实文件系统句柄及 IndexedDB，测试接管目录选择和授权状态。原有离线浏览器回归通过。[browser-proto.mjs](../analyzer/test/browser/browser-proto.mjs)

## 界面验收

- 类型检查、36 项自动测试、原始 record 和 MCAP 回归、四种 ACADO 对照实验通过。
- 离线 Edge 使用原始 MCAP 的 430～450 s 验证中英文切换、夜间模式、曲线配色与 15 个图表实例的单轴缩放。切换语言和主题时保留选中周期、坐标系、轨迹叠加及缩放范围。导出的夜间 SVG 包含独立的背景、线色和英文轴名。
- 带控制、底盘和规划样本的 MCAP 验证普通模式、三组件分图、四条曲线同图比较和空时窗提示。重新打开同一页面可恢复语言与主题。

## 运行耗时验收

真实 record 与 MCAP 的 430～450 s 区间内，控制总耗时为 1,000 点，均值 3.661720057 ms。CILQR 执行总耗时为 200 点，均值 17.793747965 ms。规划组件总耗时在该区间标为未记录。离线 Edge 验证了新标签顺序、时窗、缺失项与多曲线对比。36 项自动测试通过，涵盖纳秒计时、报告加权统计、区间选择及图表峰值保留。

## 单轴缩放与源码验收

从网页工具源码运行 `npm run build`，生成的三个离线 HTML 逐字节一致。当前源码包含逐节点航向来源、预测域六项偏差和设置末尾的许可信息。类型检查、34 项自动测试、真实录包和 ACADO 复算检查通过。

在离线 Edge 中逐张检查航向图、轨迹图、求解图和九张统计图。横轴和纵轴的滚轮缩放各自保留另一轴范围，绘图区内可同时缩放两轴。交界、刻度、窄窗口、自车反向横轴及轨迹等比例复位均已验收。

## 轨迹、诊断与统计验收

类型检查和 18 项自动测试通过。两种真实包在 430～450 s 均有 1,000 个控制周期，直接字段的区间 RMS 与独立计算一致。

| 里程（m） | 横向（m） | 加速度（m/s²） | 前轴参考转角（°） | 后轴参考转角（°） |
|---:|---:|---:|---:|---:|
| 0.00249615 | 0.00098531 | 0.00674368 | 0.71732901 | 0.69856977 |

2,000 帧底盘消息均缺少独立前后轴车速反馈，两项轴速误差各有 0 个有效样本。独立 MCAP 测试样本覆盖倒档的幅值差、零误差、重复或中断的采样时间、左右轮平均转角，以及使用本窗口前一帧计算变化率。

在离线 Edge 中，单独复制的 HTML 通过以下检查。

- 自车图以车头向上、车左在左绘制。以轨迹 CSV 的物理坐标复核 31 个节点，横纵轴像素比例一致。悬停与 SVG 导出均使用相同的坐标约定。
- 窗口为 1440 × 1000 或 540 × 720 时，滚动后时间轴与功能标签都可操作。九张统计图各自提供适配范围按钮，单图复位可保留其他图的缩放。
- 16 项指标进入统计表、时序图及分析导出。选中 432.668490 s 的 1 s 档得到 432.168490～433.168490 s。快速切换周期后，0.1 s 档得到最后选中周期附近的 5 个样本。文件边缘按实际可用区间截取。
- 当前周期导出覆盖全部分页，可同时选择控制和规划。完整导出按源消息读取，测试包中两个控制周期之间的 Monitor 短时故障得到保留。两个重叠文件保留各自的消息身份。诊断 JSON 和 CSV 对含逗号、引号、换行的文本以及 64 位位图均可还原。全包导出时仍可选择周期并取消导出。

真实 MCAP 的全包 CSV 编码校验覆盖 161,154 条配置来源消息，展开 2,637,636 行，共 828,864,640 字节。离线 Edge 在独立测试来源内，以真实浏览器文件句柄流式写出全包 CSV，文件字节数与独立编码校验一致，并验证了最后一行的完整性。测试使用预选文件句柄代替操作系统的路径选择界面。小样本的 CSV 和 JSON 经独立解析后，62 行、26 列逐值一致。

结果记录在 `artifacts/upgrade-full-export.json`、`artifacts/upgrade-browser-full.json`、`artifacts/upgrade-real-records.log`、`artifacts/upgrade-browser.log`。离线浏览器回归命令为 `node --import tsx analyzer/test/browser/browser-upgrade.mjs`。

## 轨迹模式增量验收

复用 `planningDiagonal` 绑定，在共享时间轴中显示八字 / 斜行 / 未知及来源，添加“配置模式信号”快捷入口。默认信号为规划消息的 `need_diagonal`，明确区分未记录与布尔 `false`。仅时间关联或历史参考的来源单独注明。

类型检查、原有 15 项自动测试和单文件构建通过。Edge 离线加载真实 MCAP 后，Control 23278 显示斜行，原始值为 `true`；快捷入口选中 `planningDiagonal` 并显示原始值。浏览器中临时绑定记录值为 `false` 的 `is_backward_trajectory` 验证八字显示分支（仅用于界面测试，不是该周期实际轨迹模式），随后用不存在的字段验证未知显示，再恢复 `need_diagonal`。配置应用及标签页切换保持时间选择，控制台 0 error、0 warning。

证据：`artifacts/trajectory-mode-*.log`、`artifacts/trajectory-mode-browser.txt`、`artifacts/trajectory-mode-settings-browser.txt`、`artifacts/trajectory-mode-console.txt`；截图：`output/playwright/trajectory-mode.png`、`output/playwright/trajectory-mode-settings.png`。求解器源码与 WASM 未变，本次没有重复原生求解或闭环验证。

## 自动检查

`npm run check`、`npm test`、`npm run build` 均通过。18 项测试覆盖 record 无压缩/BZ2/ZSTD、MCAP 无索引/LZ4、精确 uint64、有效零值、残缺文件提示、128 位故障、未求解状态、故障等级、因果时间关联、正倒档、自车坐标原点、角度跨界、FFT 和采样范围边界。Butterworth 双向滤波与 SciPy 对照的最大差小于 `1e-10`。

开发验证环境：Node.js 22.23.1、Python 3.12.3、SciPy 1.18.0、zstandard 0.25.0。WASM 编译器为 Emscripten 7.0.0，来源及哈希保存在 `components/analysis/mpc/prebuilt/provenance.json`。

## 真实数据

| 输入 | 字节数 | 消息数 | 控制周期数 | 读取提示 |
|---|---:|---:|---:|---:|
| `20261116153634.mcap` | 473,416,855 | 205,055 | 29,551 | 0 |
| `20261116153634.record` | 1,088,155,160 | 205,055 | 29,551 | 0 |

输入 SHA-256：

- MCAP：`fa2a86df3c76315cd378ecbc1bac97ae039fda3cee9f15f9eb0628dd20616c41`
- record：`2456130b392bc7f8b356e97d731ecc03d628741c901b672719d8ff665151701a`

两种格式的 Control 23278（432.668490 s）均得到 31 个控制参考节点及 31 个控制目标节点；参考航向与历史 CSV 的最大差为 `1.74354e-7°`。该周期展开为 237 行诊断明细，其中每个位图字段仅按显式规则解析一次。

430～450 s 共 1,000 个控制周期：车身航向误差 RMS 为 `0.1353933346°`，轨迹航向误差 RMS 为 `0.0137618242°`。5～20 Hz 的车身参考/误差相关系数为 `0.9974410403`，初始车身航向带内 RMS 为 `0.0004259357°`。这些是录包描述统计，不能单独证明物理共振。滤波使用实际中位周期与上下文网格。[统计、频谱与导出](features/statistics.md#统计频谱与导出)

数据检查可复现命令为 `npm run test:records`，结果保存在 `artifacts/record-validation.json` 与 `artifacts/statistics-validation.json`。

## ACADO 复算

冻结 Control 23278 输入、相同显式约束、零控制初始化，四种实验均在 4 次非线性迭代后满足 KKT `< 1e-12`：

| 实验 | 车身航向差 RMS（°） | 最大绝对差（°） |
|---|---:|---:|
| 原参考基准复算 | 0.210141973 | 0.387746168 |
| 变化率参考置零 | 0.100194702 | 0.167147263 |
| 车身航向权重 × 10 | 0.114784486 | 0.241274893 |
| 空间 heading 插值 | 0.015019324 | 0.022914651 |

各实验按自身有效参考计算误差。代价分项之和与求解器目标函数差小于 `1e-10`。基准目标函数为 `0.0111277937`，与前序原生复算结果的差约 `1.5e-8`。迭代上限设为 1 时明确显示未收敛，未误报收敛。

命令：`node analyzer/test/integration/solver-check.mjs`。结果：`artifacts/wasm-validation.json`。这是当前源码模型的单周期敏感性实验；逐节点权重/约束调度及原进程热启动未完整录制，不能声称位级重放。

## 离线浏览器验收

Microsoft Edge 157.0.4341.60，1440 × 1000 视口，独立临时浏览器配置。将最终 HTML 单独复制到 `/tmp`，通过 `file://` 打开，并将浏览器网络设置为 offline。验收通过：

- 完整导入 record、MCAP；同时导入同源两个文件时保留 410,110 条消息及 59,102 个控制周期。
- 按 Control 序号定位，六条航向曲线开关，关闭部分曲线后 CSV 仍导出全部六条序列。
- 设置名称/信号显示名，配置 JSON 导出及重新导入，配置保存后时间轴保持不变，旧统计结果清空。
- 地图/自车坐标切换，Control 23278 与 23288 的轨迹叠加，切换故障标签保持当前时间。
- 430～450 s 统计结果与命令行一致；浏览器内完成基准、空间插值及迭代上限实验，并导出完整实验 JSON。
- 导入中取消、关闭数据集，确认时间轴和错误状态清空。
- 浏览器请求记录只有本地 HTML 与 Blob Worker，无 HTTP(S) 资源请求；最终控制台 0 error、0 warning。

截图位于 `output/playwright/headings-final.png`、`trajectories-final.png` 和 `solver-final.png`；交互、网络及取消检查记录位于 `artifacts/browser-*-validation.txt`、`browser-final-solver-result.txt`、`browser-network-final.txt`、`browser-errors-final.txt`。

Chrome、Firefox、Safari 及其他操作系统未在本次实机验收。索引仍占用浏览器内存，大文件上限取决于本机资源。控制目标轨迹航向的缺失节点默认留空。开启 XY 补点时，切线估算逐点标明来源，静止点留空。
