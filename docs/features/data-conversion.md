# 本地数据转换

页头「数据转换」可在空载时打开，也会带入成功打开的分析录包并默认勾选。追加文件或文件夹时按顶层项目处理，同一目录中有匹配分段读取失败就列出该目录与失败路径，其他可读项目照常加入。单文件按文件头识别，目录按相对路径收集小写 record 及其数字分片，可选择是否递归。[输入与拖放](../../analyzer/webui/conversion/conversion-directory.ts) · [窗口 ConversionPanel](../../analyzer/webui/conversion/conversion-panel.ts)

首次打开转换窗口时加载转换 Worker。下载 ZIP 时再读取 libzip，输出采用 DEFLATE 6。写出 record 时，在每个原有数据块内分批编码再按消息次序拼接。块边界、头部索引、时间戳和消息内容与同一输入的既有输出一致。

record 与 MCAP 的 Zstandard 块均通过共享读取器解压。WASM 不可用时，备用路径在录包声明预算内逐帧验证和解码。[录包解码边界](recording-session.md) · [有界 Zstandard 解码](../../components/recording/bounded-zstd.ts)

预览宿主拒绝创建转换 Worker 或拒绝加载其脚本时，转换窗口显示在系统浏览器打开原 HTML 的提示，设置和其余可用界面可继续使用。[启动检查与能力限制](access.md#三种启动检查)

## 选择输出

| 勾选的输入 | 可用输出 |
| --- | --- |
| 一个 MCAP | 另存为 record。 |
| 一个 record | 转为 MCAP 或筛选后另存 record。目录只含一项时也提供逐文件模式，可保留相对路径。 |
| 多个 record | 同为文件来源或同为目录来源可拼接一个 MCAP，也可分别转 MCAP。文件、目录来源混合时只可逐文件转换。 |
| 多项中含 MCAP | 此组合没有批处理模式，可重新勾选。 |

筛选按原话题及 uint64 纳秒闭区间执行。拼接按录包时刻、输入及物理消息顺序稳定排序，去重是可选项。逐文件输出遇到路径重名会给出原因。[模式与路径](../../components/conversion/conversion-options.ts) · [转换 convertRecordings](../../components/conversion/convert.ts)

## 描述符如何恢复，话题何时跳过

1. record 的声明缺失时，按职责链在当前分片依次找同类型频道、嵌入目标类型的定义与依赖闭包、四个已登记的 Century 根类型。后者仅覆盖 `century.planning` 的 `V2xInfo`、`BorrowResponse`、`BlockingAreaResponse` 和 `PassStackerResponse`，依赖仍来自本分片。[候选构造](../../components/conversion/conversion-schema.ts) · [根类型](../../components/conversion/century-planning-roots.ts)
2. 同优先级有多个有效版本时，用本话题**全部原始载荷**核验，包括时间窗外的消息。空话题只有在同类型非空频道一致唯一选中同版时才能复用。转换 Worker 按编译选项及本环境的 SHA-256 能力计算指纹，原生和 JavaScript 使用同一份描述符字节。成功结果的 `method`、`schema_sha256`、`message_count` 和证据话题贯通界面明细、INFO 日志和 MCAP 元数据。[版本判定](../../components/conversion/descriptor-resolution.ts) · [逐条核验](../../components/conversion/payload-validation.ts)
3. 无法转换的话题按每份输出、每个原话题报警一次，并报告来源、原因与实际跳过数量。拼接移除所有分片中的该话题，逐文件只影响对应输出。即使全部话题都跳过也可下载空录包。

输出优先使用 OPFS 同步文件句柄。走 IndexedDB 暂存时，Dexie 以 ArrayBuffer 保存输出分块和回填的 record 文件头，组装下载可读取 Blob 和 ArrayBuffer 两种块值。[转换暂存](../../components/conversion/conversion-store.ts)

下载将本次全部结果装入一个 ZIP，保留相对目录。选择保存到目录则直接写出各结果文件。清除全部会取消当前转换、释放结果，已打开的分析会话可继续使用。[ZIP 实现](../../components/conversion/conversion-zip.ts) · [描述符恢复回归](../../analyzer/test/browser/descriptor-recovery.mjs) · [目录拖放回归](../../analyzer/test/browser/conversion-drop.mjs) · [ZIP 回归](../../analyzer/test/browser/conversion-zip.mjs) · [功能索引](README.md)
