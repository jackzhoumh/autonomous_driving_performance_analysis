# 构建、发布与验证

以下命令均从工程根目录运行。使用随仓库交付的网页时，可直接打开成品并导入录包。[基本使用](../README.md#基本使用)

## 构建环境与离线依赖

在项目根目录使用 Node.js 26.15.1 和带 venv 的 CPython 3.15.3。可用 Node 自带的 npm 启动脚本，项目安装依赖时使用独立校验的 npm 12.2.3 和 pip 26.3.1。`npm run build` 首次运行时按锁定摘要准备所需依赖，并展开目标需要的源码包。完整浏览器验收使用 Playwright 和主机上的 Microsoft Edge。附件预览回放也支持通过 `--executable` 指定本机的 Playwright WebKit。[依赖清单](../package.json) · [锁定版本](../package-lock.json) · [版本变更及兼容性例外](dependency-versions.tsv)

Linux 宿主只有系统 Python 3.12 时，可按 GitLab 流程安装开发头文件，执行 `python3 -B buildtools/prepare-cpython.py` 从本地归档编译 CPython 3.15.3。构建脚本优先使用显式的 `ANALYSIS_BOOTSTRAP_PYTHON`，然后查找 `out/cpython/bin/python3`。Windows 和 macOS 使用对应架构的标准 CPython 3.15。切换 Python 小版本后需使用新的虚拟环境。旧版离线包与新锁文件不匹配时，请从已备齐依赖的环境重新执行 `npm run vendor:bundle`。

Linux 实测使用 GCC 16.2.0、GNU Make 4.4.1、Go 1.27.5、CMake 4.5.2、Ninja 1.13.2 和 Emscripten 7.0.5。LLVM 和 Binaryen 的修订必须与 [Emscripten SDK](../buildtools/wasm-tools.json) 配套。Protobuf C++ 7.37.1 通过 CMake 链接本地 Abseil 20260817.0 和 utf8_range。构建 ACADO 时只在工作副本上应用兼容 CMake 4 的补丁。acados 0.6.2 使用 t_renderer 0.3.0。在生成单阶段求解器的临时目录中，构建程序补上 Tera 2 的命名参数和路径转义，移出使用旧版 `concat` 的多阶段及 MATLAB 模板。显式提供 `--renderer` 或 `TERA_PATH` 时由调用方配套模板。上游 0.3.0 标签的 Cargo 文件仍写着 0.2.1，以[各平台发行件摘要](../third_party/tera-renderer/source.json)为准。

本机和构建服务器共用一个锁文件，npm 归档路径均从工程根目录解析，使用 `file:third_party/…`。在新检出目录只需安装 npm 依赖时，按以下顺序核对锁文件、准备归档和安装。

```sh
node tools/vendor/offline-deps.mjs --verify-npm-lock
python3 -B tools/vendor/build-inputs.py npm
python3 -B buildtools/package_managers.py npm node ci --offline --include=dev --include=optional
```

`npm run vendor:outdated` 联网只读核对锁定版本。使用 `npm run --silent vendor:outdated -- --json` 输出机器可读记录。命令需要已安装的项目依赖、Python 和 Git。npm 排除预发布和弃用版本，分别报告最新正式版、所有父包同时允许的最高正式版及超出范围的父包。无交集时 `compatible` 为 `null`。工具会单列随 SDK 固定的修订、授权组件、定制源码和发行轮的来源记录。查询失败会返回非零状态，离线安装和构建不会触发该检查。

离线安装使用已校验的 esbuild 和 lzma-native 预编译件，禁用两者的安装脚本。需要重建 Node 兼容包时，从相应 `source.json` 中的 `projectBuild.upstreamDistribution` 取得原包，用 `python3 tools/vendor/repack-compat.py <库目录名> <原包> <输出包>` 重打包。工具核对上游摘要和调用次数。将产物与 [npm 清单](../third_party/manifest.json) 中的 SHA-512 对比，再运行 `node --import tsx --test tools/vendor/compatibility.test.ts`。

Python lz4 4.4.5 缺少 CPython 3.15 的三平台发行轮。优先使用离线包内的项目轮。缺失时，联网准备验收环境会尝试使用锁定的 Zig 和宿主 Python 开发头文件编译，再按清单验收摘要。三平台基准轮在 Linux x64 上用 Zig 0.17.1 和 liblz4 1.12.0 生成。独立复编前用 `python3 -B tools/vendor/build-inputs.py source python-lz4 liblz4` 展开源码，再运行 `python3 tools/vendor/lz4_wheel.py <平台> --zig <Zig路径> --include <Python头文件目录> --output <输出目录>`。平台取 `linux-x64`、`win32-x64`、`darwin-arm64`。Windows 需同时提供相邻的 `libs/python315.lib`。按[头文件来源及摘要](../third_party/python-lz4/source.json)核对 SDK，生成文件与[三平台清单](../third_party/manifest.json)一致后才可放入 `third_party/python-lz4/distfiles/`。

每个库使用 `third_party/<库>/`，清单和构建目标 ID 记录唯一版本。小于 90 MiB 的源码归档可随 Git 交付。需要大型归档时，构建复用已校验缓存，缺件时优先按锁定 URL 联网下载至 `out/vendor-cache/`。联网失败可回退到 `ANALYSIS_DEPS_BUNDLE` 指定的离线包或默认的 `out/vendor-inputs.tar.gz`。用 `npm run vendor:bundle` 导出经过校验的依赖包，用 `npm run deps:offline` 验证离线安装。更新依赖时同步维护锁文件、摘要、配方和许可。[第三方清单](../third_party/manifest.json) · [构建输入准备](../tools/vendor/build-inputs.py)

Tera 渲染器 v0.3.0 未附再分发许可，仅保留[来源与校验值](../third_party/tera-renderer/source.json)。普通网页构建使用项目预生成的求解器，无须该工具。重新生成模型时才按宿主从上游获取工具。生成器源码、本地可执行文件和 SDK 私有部分不得进入 Git、公开网页或对外分发的离线包。

## 本地与服务器构建

| 场景 | 命令 | 默认结果 |
| --- | --- | --- |
| 开发机 | `npm run build` | 默认编入 Live2D，同时写入 `dist/index.html` 和 `dist/autonomous_driving_performance_analysis.html` |
| GitHub Actions 或 GitLab CI | `npm run build` | 不含 Live2D 的公开网页 |
| 任意环境的公开版 | `npm run build:no-mascot` | 生成发布副本，双免密时更新根首页 |
| 具备 Core 的开发环境 | `npm run build:local-mascot` | 强制编入 Live2D，写入同一对 `dist/` 文件，保留根首页 |

`mascot.enabled` 默认是 `"auto"`。本地按摘要核验 Web Framework，可从上游取得或由 `LIVE2D_FRAMEWORK_ARCHIVE` 指定。Core 由使用者提供，设置 `LIVE2D_CORE_DIR` 指向官方 Core 所在目录，或使用已校验的本地缓存。详见[运行时准备与开关优先级](features/mascot.md)。站点登记和预演一律使用公开版。

## 发布口令与输出文件

`npm run build` 在交互终端分别读取网页和设置口令，输入时关闭回显。直接回车即将该入口设为免密。非交互构建可通过 `CONTROL_ANALYSIS_PAGE_PASSWORD` 和 `CONTROL_ANALYSIS_SETTINGS_PASSWORD` 提供口令。变量未设置时，有效的免密记录及无记录的新检出默认使用空值，已登记非空口令的入口要求显式提供对应变量。构建将盐与验证值保存在 Git 忽略的 `out/auth-credentials.json`，用于同一口令的后续构建。

**本地完整版**在一次构建中完成一次编译、加密与启动摘要封装，随后将同一份 HTML 写入 `dist/index.html` 和 `dist/autonomous_driving_performance_analysis.html`。两份文件使用相同的网页和设置口令，可以用 `cmp dist/index.html dist/autonomous_driving_performance_analysis.html` 比较。两次独立构建的密文和摘要可以不同。默认构建不再写入旧的 `out/local-mascot/` 副本，也不会覆盖根首页、同步至 Century 或发布到 Pages。缺少 Core 时构建失败，保留原成品。

**公开构建**显式运行 `npm run build:no-mascot` 会替换这两个 `dist/` 文件。双免密时还会更新根目录 `index.html`，三份文件逐字节相同。任一口令非空时保留原根首页。要恢复本地完整版，再执行 `npm run build`。公开发布前请确认选用不含 Live2D 的构建，登记时会核验两个授权域。

指定 `--out` 可隔离临时测试。含看板娘的单文件测试用 `npm run build:local-mascot -- --out out/local-mascot/check.html`，显式指定任一标准 `dist/` 文件仍会成对更新。无看板娘的自定义输出沿用原规则。测试命令 `test:startup`、`test:preview` 默认检查两份 `dist/` 网页，遇到双免密公开构建时同时核对根首页。用 `--release <文件>` 单独验收指定成品。[输出规则](../build/release-files.ts) · [发布与回滚测试](../build/release-files.test.ts)

需要同步到 Century 工具目录时，先通过 `CENTURY_ROOT` 指定其源码检出目录。从独立目录运行 `npm run build:century` 会把同一次加密生成的 HTML 同步到 Century 工具目录及其 `dist/` 中原有的产品同名文件，以及本机映射 `legacy-output` 指定目录中的两个分析入口。未配置该目录时只更新工具目录和它的 `dist/`。在 Century 原工具目录构建时也会同步这些入口。[构建脚本](../build/build.mjs)

## 静态站点托管

GitHub Pages 与 GitLab Pages 优先复用仓库根目录的双免密成品。准备脚本先核对 Git 暂存区构建输入的 SHA-256、登记的 HTML SHA-512 和文件中的免密标记。缺少成品或清单、输入或摘要不匹配时，流水线重新构建，并在所选完整性检查中加入普通浏览器所需的 `full`。[发布清单](../deploy/pages/manifest.json) · [准备脚本](../tools/pages/release.mjs)

平台启用方式与站点入口见[工程部署](../README.md#工程部署)。手动发布 GitHub Pages 时，在「Actions → Deploy GitHub Pages」选择默认分支 `main`。GitLab 项目可在「Build → Pipelines」选择默认分支运行。托管访问范围由各平台的 Pages 设置控制。GitHub Actions Secrets 和 GitLab CI/CD Variables 均支持`CONTROL_ANALYSIS_PAGE_PASSWORD` 和 `CONTROL_ANALYSIS_SETTINGS_PASSWORD`。任一口令非空时，流水线使用提供的口令重新构建。GitHub 的 PR 工作流单独核对依赖锁、类型和发布相关测试。[GitHub Pages](../.github/workflows/pages.yml) · [GitLab Pages](../.gitlab-ci.yml) · [PR 检查](../.github/workflows/validate.yml)

要复用本机构建的成品，先用普通浏览器打开它并验证能进入工作区，再将对应构建输入加入 Git 暂存区。执行下列命令登记根目录 `index.html`，随后一并提交该 HTML 和发布清单。

```sh
node --import tsx tools/pages/release.mjs register
node tools/pages/release.mjs prepare
```

`prepare` 可以在本地预演。`out/pages/` 仅包含发布首页，可直接作为静态站点根目录。用对应流水线日志中的 SHA-512 核对站点下载的文件。仅更新根 README、`docs/` 或流水线配置时，匹配的成品可继续复用。

## 单文件封装

发布构建固定使用 **XZ 容器、LZMA2 标准 6 级、8 MiB 字典和 CRC32**。最小 HTML 壳执行 SHA-512 自检，随后用内嵌解码器展开认证代码。网页授权通过后，工作区首先解密主页面、样式、交互脚本和日志资源。分析与转换 Worker、G2 图表、Mermaid 状态图及各项 WASM 以独立加密分片保存。录包导入时并行准备 DuckDB 和扫描文件，项目 Proto、求解器和 ZIP 模块在首次使用时读取。按内容摘要登记的二进制可在同一授权页面复用。各段在 HTML 中采用 basE91 文本编码，双击打开即可使用。工程源码保留原名，公开配置、Protobuf 信号与导出字段沿用原值。[构建入口](../build/build.mjs) · [资源组装](../build/release-assets.mjs) · [XZ 参数](https://tukaani.org/xz/man/xz.1.html) · [离线解码器许可](../third_party/notices/xz-decompress.txt)

自有 JavaScript 经 javascript-obfuscator 处理，业务逻辑的字符串抽取概率为 0.75。启动、认证、工作区、渲染器、看板娘与 Worker 共用混淆设置。构建同时压紧 HTML 与 CSS，并缩短内部 DOM ID、类名及对应引用。英文词典直接保存词条并参与混淆。分析和转换 Worker 在首条消息中接收二进制资源，再安装业务消息处理器。[混淆配置](../build/protect-build.mjs) · [Worker 启动](../analyzer/workers/worker-bootstrap.ts) · [随包许可](features/third-party-licenses.md)

按宿主选择启动校验集合时，例如可运行 `npm run build -- --integrity-checks=full` 或 `npm run build -- --integrity-checks=feishu,kdocs`。用 `npm run build -- --with-startup-diagnostics` 可将启动诊断默认设为显示。Web Crypto、启动诊断和看板娘的构建开关及优先级见各专题。[启动保护](features/access.md) · [看板娘编译选项](features/mascot.md)

## 登记求解模型

acados 后端可从模型生成脚本或已导出的 C/H 源码构建，ACADO 后端可从 C++ 生成器构建。模型脚本从环境变量 `ADPA_MODEL_OUTPUT` 取得输出目录，并在其中生成 C/H 源码和 `model.json`。已有 C/H 源码可用清单中的 `acados.description` 指定其生成描述文件。ACADO C++ 入口在独立临时目录编译和执行，`acado.exportDirectory` 指向它在该目录的输出。可用 `--emcc`、`--python`、`--renderer`、`--wasm-sdk` 指定现有工具或已编译的 HPIPM SDK。

```sh
npm run build:model -- --manifest components/analysis/mpc/models/century-4ws/model.json --backend both --toolkit-source /path/to/ACADOtoolkit
npm run build:model -- --manifest components/analysis/mpc/models/century-4ws/model.json --backend acados --generated-dir /path/to/exported-c --framework-source /path/to/acados
npm run build:model -- --manifest components/analysis/mpc/models/double-integrator/model.json --backend acados
npm run build
```

构建成功后，新模型的源码与产物摘要写入 `out/<平台>/release/models/<模型标识>/`。常规 HTML 构建读取登记结果和随工程归档的模型。生产四轮转向 ACADO 生成器为 `mpc_4ws.cpp`，SHA-256 为 `0a436fa53b786d94a19596f6958b22c5a7076754a27e1f3c1148fe23f7b7ddba`。[模型清单和来源](../components/analysis/mpc/models/century-4ws/model.json) · [ACADO 代码生成](https://acado.github.io/cgt_overview.html) · [acados 代码生成](https://docs.acados.org/embedded_workflow/)

模型生成的离线 Python 3.15 wheel 按三个宿主平台分别登记，每个平台按清单校验并安装 16 个包。登记模型的通道含义、录包输入和双后端对照见 [MPC分析](features/mpc.md)。[生成依赖](../third_party/model-python.json)

## 重编原生组件

日志 WASM 使用项目统一的 Emscripten 7.0.5 SDK 和 Google glog 0.7.1。运行 `npm run build:logging` 可从源码重建，`npm run test:logs` 可检查成品的日志与压缩缓存。若提供 `ANALYSIS_EMCC`，构建会核对 Emscripten、LLVM 和 Binaryen 修订。[构建来源和哈希](../components/logging/prebuilt/provenance.json) · [原生许可](../third_party/notices/glog.txt)

源码包带有重建求解器所需的 ACADO 生成源码、桥接层及 qpOASES 源码。重编时安装 Emscripten，可用 `ANALYSIS_EMCC` 指定 `emcc`。

```bash
npm run build:solver
npm run build
```

本版求解器 WASM 使用 Emscripten 7.0.5 和工程相对路径构建。迁移前 Century 的 `modules/control/controller/acado/` 对应本工程的 `components/analysis/mpc/native/acado/`，`third_party/qpoases/` 对应 `third_party/qpoases/src/`，工具桥接文件对应 `components/analysis/mpc/native/solver_bridge.cpp`。迁移时已核对全部 13 个编译单元的 SHA-256。[原生构建记录](../components/analysis/mpc/prebuilt/provenance.json)

## 构建与回归验证

模块构建、离线全量编译、平台验收和代码审查分别使用 `build:target`、`build:all`、`validate:platform` 和 `review`。全量入口先检查源码与编译依赖的可追溯性，当前放行状态见[重构验收](VALIDATION.md#工程架构重构验收)。[目标目录与命令](ARCHITECTURE.md) · [独立审查记录](review/README.md)

跨平台编译验证默认关闭。在 Linux x86-64 上运行 `npm run build -- --with-cross-platform-validation` 可在发布前执行完整 Docker 验证，`--no-cross-platform-validation` 可单次关闭。命令行优先于环境变量 `ANALYSIS_CROSS_PLATFORM_VALIDATION=0|1` 和 `crossPlatformValidation.enabled`。首次启用时按需准备镜像和校验过的工具链，随后在断网容器内编译三个目标，并执行 Linux 与 Windows Wine 的求解器回放和独立网页构建。[构建配置](../config/build-options.json) · [Docker 验证说明](../testing/docker/README.md) · [验收记录](VALIDATION.md#跨平台编译验证开关)

准备好离线依赖包后，可依次安装依赖、运行类型检查与单元测试、构建成品并检查网页入口。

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

图表专项用五个控制周期的合成 MCAP 测试缩放、全屏、时间轴回车定位和状态浮层，覆盖有曲线与空图两种情况。命令末尾可追加 `sample-b.record` 的路径，在 `dist/` 英文夜间窄屏入口逐张测量七幅预测图、九幅统计图、两幅组件耗时图和一幅耗时对比图。实测尺寸与成品摘要见验收记录。[图表专项](../analyzer/test/browser/chart-display-controls.mjs) · [验收记录](VALIDATION.md)

迁移目录或变更依赖后，运行 `npm run test:standalone`，在临时目录中先检查缺失和损坏的归档，再用独立缓存和 Python 环境完成离线安装、类型检查、单测、构建及密码回归。支持用户网络命名空间的 Linux 可用 `unshare -Urn npm run test:standalone` 复验全程断网。该测试使用随机的临时口令。提供与工程锁定修订一致的 `ANALYSIS_EMCC` 后，从随附源码重编对应原生组件，按编译器版本及修订逐字节核对生成的 JS 与 WASM。

测试使用临时浏览器配置。测量结果在 `artifacts/`，截图在 `output/playwright/`。模块临时文件以及离线归档的跟踪范围由分层忽略规则控制。[忽略规则回归](../tools/review/gitignore.test.ts) · [验收记录](VALIDATION.md)

## 使用真实录包验证

独立目录可直接用随源码提供的诊断字典、许可文本和已编译的 WASM 构建。需要刷新 Century 来源时，指定源码检出目录。实包回归按下方的本机样例映射查找输入。以下命令中，`test:records` 还会生成 `test:solver` 所需的周期快照。

```bash
export CENTURY_ROOT=/path/to/century
npm run catalog:refresh
npm run test:records
npm run test:solver
npm run test:browser
```

### 本机样例映射

公开用例以稳定的样例编号选择预期值。把配对文件放在 `out/samples/` 下，命名为 `sample-b.mcap` 和 `sample-b.record`，或创建本机专用的 `out/recording-samples.local.json`。同一组文件共用一个不含扩展名的路径，其他资源填写完整路径。相对路径从映射文件所在目录解析。原始录包、地图及映射均留在本机。

```json
{
  "sample-b": "/path/to/samples/pair",
  "sample-o": "/path/to/samples/reverse",
  "road-map": "/path/to/maps/base_map.bin",
  "horizons": "/path/to/references/horizons.csv",
  "legacy-output": "/path/to/optional/output"
}
```

| 样例编号 | 回归用途 |
| --- | --- |
| `sample-a`、`sample-b` | 两套双格式基线，分别为 29,551 和 23,405 个控制周期。`sample-a` 用 `horizons` 对照航向，`sample-b` 与 `road-map` 配对。 |
| `sample-c`、`sample-d` | CiLQR 代价和连续重规划 |
| `sample-e`、`sample-f`、`sample-g` | AEB 端点、规划等级变化和环线回放 |
| `sample-h`、`sample-i`、`sample-j` | 倒挡航向、障碍物分片和控制误差 |
| `sample-k`、`sample-l` | 两种格式的控制参考字段 |
| `sample-m`、`sample-n` | 故障槽位及旧协议阻断标记 |
| `sample-o` | 倒挡斜行与积分对比 |

`npm run test:records` 默认选择首个可用的完整基线对。也可运行 `npm run test:records -- sample-b.mcap sample-b.record`。已映射文件可以直接传入路径，仍按编号执行专项断言。该命令对未映射的其他文件仅执行通用检查。对比录包名称时读取当前输入文件名，报告使用样例编号。验收记录中的 `sample-p` 至 `sample-u` 分别标识其他分片和专项输入。命令行相对路径沿用所配置的 Century 根目录，未配置时使用当前工作目录。

浏览器回归按本机映射依次查找 `sample-a.mcap` 和 `sample-b.mcap`，使用对应录包的周期、时间和指标校验值。也可直接指定其中一份文件，例如 `npm run test:browser -- /path/to/samples/sample-b.mcap`。桌面与窄屏的耗时阅读位置另外用多组件样例核对。[浏览器回归](../analyzer/test/browser/browser-upgrade.mjs) · [耗时与导航回归](../analyzer/test/browser/timing-navigation.mjs)

配置好样例映射后，运行 `node --import tsx analyzer/test/browser/trajectory-view.mjs` 可用同名的 `sample-b.mcap` 和 record 核对七张预测图。最后可追加冻结版 HTML 的路径。脚本按各版轴名识别车辆横向，逐点核对控制目标的物理坐标、横向跨度和地图等比例，比较轨迹与速度 CSV 的完整摘要，并列出航向 CSV 的摘要。[轨迹视野与零时刻节点回归](../analyzer/test/browser/trajectory-view.mjs)

控制参考与统计专项回归可运行 `CENTURY_ROOT=/path/to/century node --import tsx analyzer/test/browser/reference-reconstruction.mjs`，可在命令末尾指定修复前的冻结 HTML 做同包对照。[专项成品回归](../analyzer/test/browser/reference-reconstruction.mjs)

从真实录包复验转换时，可运行 `npm run test:conversion:records -- /path/to/base [分段一.record 分段二.record]`，其中 `base` 对应同名的 record 和 MCAP。额外的分段会同时交给网页和参考命令行做精确去重拼接。只有分片时，可运行 `npm run test:conversion:records -- --merge-only /path/to/segments/*.record` 按默认设置拼接。验收逐条比较话题、纳秒时间、消息原始字节与顺序，并核对全部频道、描述符、分片计数、补全来源和跳过话题。有多候选恢复结果时，另将 MCAP、转换窗口和 INFO 日志逐项对照，并检验单文件、逐文件及空话题另存为 record。参考读取器默认取随工程封存的 `cyber-record 0.1.13+local.20260929`，拼接使用 `.venv` 中同版 CLI。设置 `CYBER_RECORD_ROOT` 可与指定参考目录及其 `dist/cyber_record` 对照。向 `npm run test:conversion -- /path/to/previous.html` 传入旧成品可测量前后两版的离线冷启动。旧成品路径后可再指定 JSON 报告路径，分别归档每次对照的逐轮数据。

## 性能与版本对照

使用 `npm run test:workflow -- 旧版.html 当前版.html artifacts/workflow-performance /path/to/sample-b` 可复测整段操作。准备同名的 record 和 MCAP，最后一个参数省略扩展名。脚本在离线 Edge 中交替运行五轮，核对周期索引和查询摘要，记录首次打开、刷新、导入到首周期、全包查询、切周期、缩放及双向转换到 ZIP 下载完成的耗时。各轮数据及汇总按两版 SHA-512 分目录保存。

`npm run test:migration` 从根目录和 `dist/` 的 HTML 遍历十三个分析页、公开版七个设置页或带角色的本地版八个设置页及两种维度的模型。`npm run test:equivalence -- <旧版HTML> --migration` 对照页面、所选周期和 CSV。`npm run test:performance -- <旧版HTML> 5 --migration` 记录冷启动、内存、索引、查询、交互耗时以及逐字段浮点差异。[迁移验收](VALIDATION.md#ant-design-迁移与原项目复评)

本次跨计算版本的比较在 `test:workflow` 参数末尾加 `--analysis-v2`。脚本逐轮核对各版本原始查询结果的一致性，再对照时域样本、统计、规划更新、耗时和索引。明确分离新增来源字段、求解相对时钟、频谱网格和派生统计。另测重复查询及渲染进程 PSS。常规同版本对照仍执行完整摘要比较。用 `node --import tsx analyzer/test/browser/analysis-consistency.mjs` 核对跨页结果、诊断归并和物理流选择。Linux 可通过 `node --import tsx analyzer/test/browser/analysis-memory.mjs 旧版.html index.html` 测量导出、控制误差、追加录包及故障历史中的渲染进程 PSS。

性能对照使用上一个已发布的 HTML。配置好样例映射后运行 `npm run test:performance -- /path/to/previous-release.html 5`。脚本交替测试两个版本，保存输入到页面显示的耗时、未缓存周期跳转和缩放的延迟，以及 Linux 渲染进程 PSS 采样。逐轮结果和两个成品的 SHA-512 保存在 `artifacts/performance-validation.json`。对两份发布版本单独采样时，可在轮数后加 `--measure` 输出 `artifacts/release-comparison.json`。该模式仍核对查询摘要和两份文件指纹，原性能优化专项的目标单独列在报告中。

`npm test` 检查生产默认参数、XZ 头和 CRC32、文本及二进制往返和损坏输入。独立运行 **`npm run test:compression`** 可比较 gzip、bzip2、Brotli、Zstandard、XZ 和 LZMA1 的 19 组参数。基准冻结一次混淆输入，默认每组运行三轮，临时生成可启动的加密 HTML。终端列出完整文件字节数、载荷节省率、压缩 CPU 时间及占用、进程峰值 RSS、浏览器解压及启动时间、Linux 渲染进程 PSS 增量。机器和依赖版本、样本摘要及逐轮数据保存到 `artifacts/compression-benchmark.json`。正式构建固定运行 XZ 6。提供上版成品给 `npm run test:conversion -- /path/to/previous-release.html` 可交替测量两版各五轮冷启动和首次转换激活，结果写入 `artifacts/compression-startup.json`。[基准测试](../analyzer/test/integration/compression-benchmark.mjs) · [成品测量](VALIDATION.md)

## 许可与分发边界

仓库首页和 Pages 使用公开构建。SDK、角色素材与带运行时的本地页面分别由 [本地构建说明](features/mascot.md) 管理。公开发布前核对 [许可及重新链接步骤](../THIRD_PARTY_NOTICES.md)，检查网页中的许可全文和第三方归档。Pages 登记仅接受不含角色运行时、网页和设置均免密的根首页。

## 预览基线与离线回放

发布格式 v4 为原始 HTML、飞书和金山文档分别保留 SHA-512 摘要。原始网页保留 CSP，金山入口要求在对应位置出现已登记的完整替换注释。飞书入口从同一次启动快照核验四个实际节点的完整内容、属性和次序，然后校验带位置标记和宿主指纹的整页。任一校验不通过就停止。预览结构校验不能证明文件来源，分发时请另行核对可信渠道提供的整文件摘要。

正常构建、发布和打开网页均不需要飞书原始脚本。只有回放真实宿主的测试需要将环境变量 `FEISHU_TEST_CAPTURE` 指向仓库外的、获准用于测试的 gzip 样本。测试在使用前核对固定的 SHA-512，缺失或不符时会明确报错。不要把宿主脚本、样本或含样本的测试网页加入仓库。测试记录需要区别本地回放与真实客户端结果。

## 工作台回归与同版本数值对照

在公开版和本地版成品生成后运行 `npm run test:workbench`。等待可用的页面和求解结果后，再运行 `npm run test:equivalence -- 旧版.html index.html --workbench`。同一版本的两份网页均须包含 13 个分析页，使用 `sample-c` 的双格式文件验证选择、导出和 MPC 后端状态与控制向量。旧迁移模式用于历史页面集合。

工作台性能对照命令为 `npm run test:workflow -- 旧版.html index.html artifacts/workflow-performance /path/to/sample-b --workbench`。保持跨版本完整查询摘要一致，并在五轮交替测量中采集重复查询、逐场景渲染进程 PSS 和交互延迟。报告保留既有相对改善目标和当前阶段使用的绝对目标。性能门槛未通过时，命令返回非零，须在验收记录中保留差异。
