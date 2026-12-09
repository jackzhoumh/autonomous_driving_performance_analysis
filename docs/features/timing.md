# 运行耗时

在表格曲线勾选项和普通／全屏图例查看来源文件、计时话题、字段和显示单位，区分调用样本与报告均值。[曲线来源与交互](chart-interaction.md)

工作区标签键为 `timing`。从录包中读取组件总耗时、计时报告、规划阶段和控制器内部计时。有控制周期时默认查选中时刻前后各 0.5 s，起点最低为 0 s。也可指定来源文件、起止时间或选择全包。查询使用录包时间闭区间。[窗口与页面 TimingPanel](../../analyzer/webui/pages/timing/timing-panel.ts) · [查询 readTiming](../../components/analysis/timing/timing.ts) · [页面模板](../../analyzer/webui/pages/timing/page.html)

## 样本和报告如何汇总

| 数据来源 | 处理口径 |
| --- | --- |
| 逐次调用或阶段耗时 | 读取明确的耗时字段，如 `latency_stats.total_time_ms`，或由 `LatencyRecordMap` 的 `end_time − begin_time` 求得时长。有效的零毫秒进入统计。逐次样本可算 P95。 |
| `LatencyReport` 聚合报告 | 以报告的录包时间入窗，记录其调用次数、均值和最值。跨报告均值为 `Σ(报告均值 × 调用次数) / Σ调用次数`，最大值取报告最大值。每份报告的曲线点为其均值，报告行的 P95 显示为「—」。 |
| 自定义 `timingSignals` | 每项指定 `topic`、`path`、`label`、`component`、`group`、`unit`。`group` 可选 `component`、`planning` 或 `control`。按 s、ms、us 或 ns 换算为毫秒。文件、话题、字段、分组、组件、名称和报告类型参与区分序列。 |

规划和控制的阶段计时可能重叠，组件总耗时使用该组件自己的测量。缺少计时记录的组件显示「本时窗未记录耗时」。规划内部可查看任务和 CILQR 计时，控制内部可查看控制器调用顺序及 MPC 准备、反馈和优化计时。表格勾选后，页底默认按组件分图，可切换到同图对比。各图可分别还原横轴、纵轴或整图，表格汇总使用有效样本全集。[数据提取](../../components/analysis/timing/timing.ts) · [加权聚合](../../components/recording/query-database.ts)

## 切换周期时的阅读位置

新查询进行期间，界面标明当前显示结果的时窗和来源。表格与仍存在的图按稳定标识复用，更新后补偿屏幕位置并恢复表内滚动。旧图消失时就近定位同区现存图，全部消失时显示空结果。排查滚动跳动可用同一录包在相邻时刻反复切换。[计时数值用例](../../components/analysis/timing/timing.test.ts) · [阅读位置回归](../../analyzer/test/browser/timing-navigation.mjs) · [网页按钮耗时](runtime-logs.md) · [功能索引](README.md)
