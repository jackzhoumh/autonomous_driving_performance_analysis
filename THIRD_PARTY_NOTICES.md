# 自动驾驶性能分析工具的第三方许可与源码

本项目自研部分采用 Apache-2.0。保留各上游组件的版权和许可，包含原许可下的派生文件。页面的“设置 → 第三方组件与许可”提供原文。[同版本项目源码](https://github.com/jackzhoumh/autonomous_driving_performance_analysis) 包含重建所需的应用代码、桥接层、来源记录与脚本。

## 随页面提供的组件

- 页面组件、数据解析和图表库包括 React、Ant Design、Apache Arrow、ECharts、DuckDB 等。构建按实际输出收集许可和 NOTICE，见 [npm 出包清单](third_party/shipped-npm.json) 及 [来源索引](third_party/manifest.json)。MIT、ISC、BSD、Apache 等声明分别保留，双许可按原选择条款适用。
- cyber_record 转换和 schema 兼容逻辑适配为 TypeScript，保留其 Apache-2.0 声明。录包、转换和日志的原生模块按 WebAssembly 目标构建，涉及 Zstandard、Google glog、libzip、zlib、Go、protobuf、protocompile 等。详见 third_party/notices/ 和各库目录下的 LICENSE、source.json、build.json。
- Protobuf C++ 使用随源码锁定的 [Abseil](third_party/notices/abseil-cpp.txt) 和 [utf8_range](third_party/notices/utf8-range.txt)，许可原文随离线网页交付。
- [ACADO Toolkit](https://github.com/acado/acado) 和 mpc_4ws.cpp 保留 LGPL 3 或后续版本。用户输入数据和独立生成内容按生成声明区分，直接来自工具源码的部分仍按原许可。生成文件及与本项目桥接的代码见 components/analysis/mpc/native/。
- [qpOASES](https://github.com/coin-or/qpOASES) 固定快照以静态库形式与上面的求解器链接。源文件注明 LGPL 2.1 或后续版本。另一个求解器 [acados](https://github.com/acados/acados) 使用 BSD-2-Clause，配套 BLASFEO 和 HPIPM 各自保留原始版权和许可。
- Live2D 仅供具备相应使用权限的本地构建。Cubism Core 06.00.0001 适用 Live2D Proprietary Software License，仓库仅保留 [Framework 5-r.6 的来源、摘要和许可](third_party/live2d-cubism-web-framework/README.md)。接收者须承继 [Live2D Open Software License 第 2.2.3 条](https://www.live2d.com/eula/live2d-open-software-license-agreement_cn.html)规定的同一协议，使用或再分发须保留上游声明。该归档不适用本项目的 Apache-2.0。专有 Core 及示例角色不随仓库提供，公开网页不包含 Live2D 运行时。用户模型保留原有授权。详见 [本地角色说明](docs/features/mascot.md) 与 [上游发行条件](https://www.live2d.com/zh-CHS/sdk/license/expandable/)。
- 离线归档包括仅供开发、编译和测试的独立组件，如 GPL-3.0-or-later 的 patchelf。复制或再分发第三方目录时一并保留相应许可、来源和修改记录。网页只使用实际构建进成品的组件。

## 重新链接求解器

仓库 LICENSES/ 保留 LGPL 2.1、LGPL 3 和 GPL 3 全文。允许为自己修改和重新链接相应库，允许为调试此类修改进行逆向工程。修改版可以使用自己的构建参数重新生成完整性记录和独立网页，无须原始发布口令。

1. 按 docs/BUILD.md 准备 Node.js、Python 和 Emscripten。第三方源码归档是 third_party/acado/source.tar.gz 和 third_party/qpoases/source-snapshot.tar.gz。先用 `npm run build:solver` 生成与当前工程匹配的工作树和编译器配置。
2. 在独立工作区复制 qpOASES 源码或 ACADO 生成文件并修改。设置 `ANALYSIS_QPOASES_SOURCE` 指向含 INCLUDE 和 SRC 的目录，`ANALYSIS_ACADO_GENERATED` 指向生成的 C/C++ 源目录，未改的部分可不设。运行 `ANALYSIS_NATIVE_OUT="$PWD/out/relinked" npm run build:solver`。脚本编译库、桥接层和生成文件，重新链接 acado.wasm。
3. 在该工作区运行 `ANALYSIS_RELINKED_SOLVER="$PWD/out/relinked" npm run build:no-mascot -- --out out/relinked/index.html`。自定义构建复用本地修改后的求解器文件，输出新的 HTML。可用 `npm test` 验证计算及页面逻辑。重新分发时请标记修改并附对应源码与构建步骤。
