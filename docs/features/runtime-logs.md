# 运行日志

设置标签键为 `logs`。设置页和非模态日志浮窗浏览同一批网页会话记录。网页、分析、转换和存储事件带有会话标识、递增序号、时间、等级、来源和按操作提供的上下文。需要查询录包中的规划／控制组件耗时时，另见运行耗时页。[日志模型与默认值](../../components/logging/runtime-log.ts) · [日志页面](../../analyzer/webui/logging/log-panel.ts) · [运行耗时](timing.md) · [页面模板](../../analyzer/webui/settings/logs.html)

工作区就绪时，日志组件记录本次启动校验结果。完整检查通过记为 INFO，飞书或金山预览检查通过记为 WARNING，遵循当前最低写入等级。预览警告也可直接在解锁页和工作区页首查看。[启动判定](access.md#三种启动检查)

## 一次按钮操作怎样计时

`ButtonTiming` 观察激活事件，以 `performance.now()` 起算，等待该操作登记的异步工作、Worker 回复或可见页就绪后才记录 INFO。用 `context.operation = button` 和 `actionId` 对应一次操作，查看 `button`、`trigger`、`outcome`、`durationMs`。文件选择可另记 `pickerWaitMs`，保留零值。Worker 自己报告的耗时可用同一操作标识关联，前台总耗时还包含选择、排队和结果处理。[按钮计时](../../analyzer/webui/logging/button-timing.ts) · [日志写入 Worker](../../analyzer/workers/logging/worker.ts)

日志等级、容量及保留策略作为分析配置保存，恢复后才初始化日志组件。「配置管理」可查看这些设置的缓存位置。历史日志块写入独立的日志仓储。[网页设置缓存](configuration.md#当前缓存位置)

## 写入、查看与导出

| 设置或操作 | 影响 |
| --- | --- |
| 最低诊断等级 | 控制进入 glog 的记录，默认 INFO。可写等级为 INFO、WARNING、ERROR、FATAL。 |
| 显示等级 | 四项精确多选，默认全选。会话与等级决定翻页可见记录。旧块缺少等级计数时按需解压。 |
| 保留与容量 | 默认仅本次会话、100 MiB，可组合容量、天数和会话数。记录封成 gzip JSONL 块，启用本机历史后通过 IndexedDB 保存。存储失败时可继续使用会话内缓存。 |
| 导出与清理 | 作用于所选会话范围的全部已写等级，导出为文本 .log 或 JSONL。导出先固定快照，导出操作本身的耗时随后产生。 |

核对“筛选后条目消失”可先查看写入阈值，再勾选该等级并切换历史页。检查异步按钮耗时可按 `actionId` 对齐前台结果与 Worker 完成记录。[会话与压缩块](../../components/logging/log-store.ts) · [日志回归](../../analyzer/test/browser/runtime-logs.mjs) · [按钮耗时回归](../../analyzer/test/browser/action-performance.mjs) · [功能索引](README.md)
