# CiLQR分析

## 同轮冲突

同帧相同索引下重复且完全相同的代价记录只使用一次。若总值、任一分项或轮次状态冲突，本轮显示冲突，保留各份证据，停用依赖该轮的相邻差值。

工作区标签键为 `cilqrCost`。本页回答某次规划优化尝试了几轮、每轮留下了什么代价，以及哪个分项变化。选择控制周期后，先找到控制实际消费的规划消息，再在该规划所属文件中定位 `cilqr` 调试消息及 `cilqrMetrics`。[帧查询 AnalysisEngine.cilqrCost](../../analyzer/session/engine.ts) · [代价索引 CilqrCostIndex](../../components/analysis/cilqr/cost.ts) · [页面模板](../../analyzer/webui/pages/cilqr/page.html)

## 同帧关联与轮次

- 有 `debug.cilqr_data.optimizer_frame_sequence_num` 时以优化器帧键检索 `/century/planning/cilqr_debug`。旧协议缺少此键时，取前一次规划发布至本次发布之间且满足有效期的唯一候选，对比规划 `x0` 与优化轨迹首点共有的 x、y、theta、v、a、kappa。共有值冲突或候选不唯一时清空。字段不足以完整核对时保留时间关联标记。
- 尝试次数优先取 `optimization.iteration_count`，可由 `has_metrics` 为真的同帧 Metrics 补齐。缺计数时按已录 `iterations[].index` 列出并显示下界。有初评代价时单列第 0 项。需补出超过一万项时才收缩为实录编号及报告末轮。
- 第 N 轮的总值取该轮 `cost` 或分项中的总值，分项取 `retained_breakdown`。十三项中，协议的 `control` 映射到加加速度 jerk。反向求解失败、线搜索未接受及已接受候选分别显示。相邻变化按 N 减 N−1，仅两轮都有该值才给出差值，明确的零保留。

## 屏幕结果与复核

换到新规划帧默认显示末轮，同一规划帧被不同控制周期重复消费时保留已选轮。已知尝试但缺明细会显示对应状态，只有帧级最终代价时仍可查看摘要。可按本轮值或「变化量绝对值降序」排序。分项变化为正表示该项代价增加，缺少比较轮次时显示「无数据」。校验合计时只用完整分项，并考虑双精度容差。[显示与选择 CilqrCostPanel](../../analyzer/webui/pages/cilqr/cost-panel.ts)

可用稀疏轮号、初始总代价为零、同一录包内候选冲突三个用例分别核对下拉菜单、差值和帧关联。实包复核按规划帧对照 record 与 MCAP 的保留代价。[算法用例](../../components/analysis/cilqr/cilqr-cost.test.ts) · [成品页面回归](../../analyzer/test/browser/cilqr-cost.mjs) · [双格式实包核对](../../analyzer/test/integration/cilqr-cost.ts) · [功能索引](README.md)
