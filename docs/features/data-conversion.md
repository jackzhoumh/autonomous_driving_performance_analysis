# 本地数据转换

页头「数据转换」可在空载时打开，也会带入成功打开的分析录包并默认勾选。追加文件或文件夹时按顶层项目处理，同一目录中有匹配分段读取失败就列出该目录与失败路径，其他可读项目照常加入。单文件按文件头识别，目录按相对路径收集小写 record 及其数字分片，可选择是否递归。[输入与拖放](../../analyzer/webui/conversion/conversion-directory.ts) · [窗口 ConversionPanel](../../analyzer/webui/conversion/conversion-panel.ts)

首次打开转换窗口时加载转换 Worker。下载 ZIP 时再读取 libzip，输出采用 DEFLATE 6。写出 record 时，在每个原有数据块内分批编码再按消息次序拼接。块边界、头部索引、时间戳和消息内容与同一输入的既有输出一致。

record 与 MCAP 的 Zstandard 块均通过共享读取器解压。WASM 不可用时，备用路径在录包声明预算内逐帧验证和解码。[录包解码边界](recording-session.md) · [有界 Zstandard 解码](../../components/recording/bounded-zstd.ts)

预览宿主拒绝创建转换 Worker 或拒绝加载其脚本时，转换窗口显示在系统浏览器打开原 HTML 的提示，设置和其余可用界面可继续使用。[启动检查与能力限制](access.md#三种启动检查)

向分析工作区追加录包时，转换清单只加入读取成功的新来源，已有勾选保持原值。在分析工作区更换数据集时，转换窗口更换随分析页带入的条目，手动加入的文件、文件夹及勾选保留。选择「添加文件夹」默认只取本层，先勾选「包含子文件夹」才递归。失败目录可修正文件或读取权限后单独补选。

## 选择输出

| 勾选的输入 | 可用输出 |
| --- | --- |
| 一个 MCAP | 另存为 record。 |
| 一个 record | 转为 MCAP 或筛选后另存 record。目录只含一项时也提供逐文件模式，可保留相对路径。 |
| 多个 record | 同为文件来源或同为目录来源可拼接一个 MCAP，也可分别转 MCAP。文件、目录来源混合时只可逐文件转换。 |
| 多项中含 MCAP | 此组合没有批处理模式，可重新勾选。 |

「筛选与高级选项」支持勾选话题、填写相对秒或绝对纳秒。相对零点是本次勾选输入的最早消息，两端均计入。「清除设置」恢复话题和手填时间的默认值。拼接按录包时刻、输入及物理消息顺序稳定排序，默认保留重复并选用可覆盖旧版的已录定义。可单独开启跨文件精确去重、严格消息定义，或要求有效 record 索引。逐文件输出遇到路径重名会给出原因。[模式与路径](../../components/conversion/conversion-options.ts) · [转换 convertRecordings](../../components/conversion/convert.ts)

## 描述符如何恢复，话题何时跳过

1. record 的声明缺失时，按职责链在当前分片依次找同类型频道、嵌入目标类型的定义与依赖闭包、四个已登记的 Century 根类型。后者仅覆盖 `century.planning` 的 `V2xInfo`、`BorrowResponse`、`BlockingAreaResponse` 和 `PassStackerResponse`，依赖仍来自本分片。[候选构造](../../components/conversion/conversion-schema.ts) · [根类型](../../components/conversion/century-planning-roots.ts)
2. 同优先级有多个有效版本时，用本话题**全部原始载荷**核验，包括时间窗外的消息。空话题只有在同类型非空频道一致唯一选中同版时才能复用。转换 Worker 按编译选项及本环境的 SHA-256 能力计算指纹，原生和 JavaScript 使用同一份描述符字节。成功结果的 `method`、`schema_sha256`、`message_count` 和证据话题贯通界面明细、INFO 日志和 MCAP 元数据。[版本判定](../../components/conversion/descriptor-resolution.ts) · [逐条核验](../../components/conversion/payload-validation.ts)
3. 无法转换的话题按每份输出、每个原话题报警一次，并报告来源、原因与实际跳过数量。拼接移除所有分片中的该话题，逐文件只影响对应输出。即使全部话题都跳过也可下载空录包。

展开「描述符恢复明细」可查看采用的 SHA-256、证据话题与样本数、候选版本和来源。恢复成功的零消息频道也写入 MCAP。单文件或逐文件 MCAP 把依据写在频道的 `cyber_record.descriptor_resolution`，拼接时写在 `cyber_record.merge.v1` 的 `sources[].descriptor_resolutions`。另存 record 的恢复明细也可从窗口和导出的 INFO 日志查阅。类型恢复失败、严格模式冲突或窗内解码失败会列出输出名、话题、出错输入和原因。文件截断、块校验或写盘失败会中止转换。[参考读取器归档](../../third_party/cyber-record/README.md) · [根类型来源](../../components/conversion/century-planning-roots.ts)

MCAP 输出使用 ZSTD，record 输出为无压缩 1.x 并生成索引。消息载荷保留原字节，MCAP 转 record 时使用 `log_time`。独立的发布时间、消息序号、附件与自定义元数据受目标格式限制。TypeScript 编排通道、文件和索引，C++/WASM 按 cyber_record 语义读写 ChunkBody 并核对候选描述符的消息证据。[转换实现](../../components/conversion/convert.ts) · [参考实现许可](../../third_party/notices/cyber_record.txt)

输出优先使用 OPFS 同步文件句柄。走 IndexedDB 暂存时，Dexie 以 ArrayBuffer 保存输出分块和回填的 record 文件头，组装下载可读取 Blob 和 ArrayBuffer 两种块值。[转换暂存](../../components/conversion/conversion-store.ts)

点击「下载 ZIP 压缩包」将本次全部结果装入一个 ZIP。单个输出 `a.mcap` 下载为 `a.mcap.zip`，多个输出为 `conversion-results.zip`。包内保留数字分片和相对目录，如 `run/a.00001.mcap`。libzip 支持 UTF-8 路径和 ZIP64，打包可取消并重试。「保存到目录」直接写出各结果文件，同名时提示冲突。清除全部会取消当前转换、释放结果，并清空警告、描述符明细和下载入口。同一数据集下再次打开转换窗口仍可从空列表开始，已打开的分析会话可继续使用。[ZIP 实现](../../components/conversion/conversion-zip.ts) · [描述符恢复回归](../../analyzer/test/browser/descriptor-recovery.mjs) · [目录拖放回归](../../analyzer/test/browser/conversion-drop.mjs) · [ZIP 回归](../../analyzer/test/browser/conversion-zip.mjs) · [功能索引](README.md)
