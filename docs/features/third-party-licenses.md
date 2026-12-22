# 第三方组件与许可

设置标签键为 `licenses`，面板 ID 为 `thirdPartyLicenses`。本页离线展示实际打入成品的 npm 包名、版本和许可原文，以及随附原生组件和适配来源的声明。查找同名不同版本时，右侧快速跳转可分别定位每个版本。[设置页面](../../analyzer/webui/settings/licenses.html) · [标签注册](../../analyzer/webui/settings/settings-tabs.tsx)

## 从构建输入到可见条目

1. 发布构建汇集启动壳、授权、工作区以及分析、转换、日志 Worker 的 esbuild 输出，按实际贡献字节的包目录查找其 `package.json`。两种 Web Crypto 构建均随 HTML 提供 @noble/hashes 2.4.0 和 @noble/ciphers 2.4.0，许可页分别列出两项 MIT 原文。构建还显式登记单独嵌入 WASM 的 `@foxglove/wasm-zstd`。用包名加版本去重，因此同名不同版本可并列显示。[收集逻辑 runtimeNotices](../../build/release-assets.mjs)
2. 从各包目录读取适用的 LICENSE、COPYING、NOTICE 原文，按工程登记补入或回退到本地归档的原文。独立原生组件如 glog、acados、libzip 和 protocompile 使用工程内各自的声明。[离线归档清单](../../third_party/manifest.json) · [原生组件声明目录](../../third_party/notices/)
3. 构建将各条目嵌入设置页。每项有独立标题和 `data-jump`，原文之间用全宽分隔线隔开。中英文切换保留包名、版本与许可原文。[页内快速跳转](../../ui/section-navigation.ts)

录包解码使用随浏览器页面交付的模块。`@foxglove/wasm-zstd` 的本工程构建采用 Zstandard 1.5.7，BSD 许可随源码和 HTML 提供。在许可页还可按名称查找 fzstd、lz4js 和 seek-bzip。[源码与构建版本](../../third_party/foxglove-wasm-zstd/source.json) · [Zstandard 许可](../../third_party/notices/Zstandard.txt)

排查某个依赖是否应显示时，先核对本次构建是否有该版本的实际输出，再对照页面标题和本地许可文件。现有回归逐项核对原文、分隔线和页内定位。[许可原文与布局回归](../../analyzer/test/browser/action-performance.mjs) · [离线设置页回归](../../analyzer/test/browser/ant-design.mjs) · [功能索引](README.md)

## 许可范围与源码

面板包含自研代码的 Apache-2.0、第三方说明、GPLv3 及两份 LGPL 原文。见[组件范围和重新链接说明](../../THIRD_PARTY_NOTICES.md)。公开构建不分发 Live2D SDK，只有本地启用版附加运行时的原始声明。
