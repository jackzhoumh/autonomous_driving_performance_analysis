# 主时间轴与事件时刻

翻页、滑块、轨道点击、录包相对时间和控制序号输入都选择 `DatasetInfo.cycles` 中的控制周期。点击轨道按录包时间选最近周期，等距取早。时间或序号输入后按 Enter 与对应跳转按钮共用处理逻辑。彩色加载标识跟随主选周期及当页自动查询，直到最新数据、明细或空结果已显示。[选择与加载状态](../../analyzer/app/main.ts) · [滑块与事件控件](../../analyzer/webui/timeline/controls.tsx)

## 来源帧怎样变成可跳转时刻

| 事件 | 来源和触发条件 | 标记 |
| --- | --- | --- |
| 重规划 | 规划角色的 `planningReplan`，默认字段 `is_replan`，显式布尔真触发。 | 紫色。显示单次或连续段首、段尾。 |
| AEB | 默认话题 `/century/planning/planning_aeb`、类型 `century.planning.AebResult`，取 `aebWarningLevel` 对应的 `warning_level`。LOW、MEDIUM、HIGH 或对应数值 1、2、3 有效。 | 青绿色。除单次、段首、段尾外，每次升降级均在新等级首帧标记，段尾同帧的切换合成一项。 |

`timelineRuns` 按同文件、同通道的物理顺序分段。非事件帧、字段无效或不可读、同刻或时间回退、可用数值序号不连续均断段。首尾和等级切换保留**来源消息 ID**。引擎为每个时刻优先找首次实际消费的控制周期，其次找首次有效时间关联。无控制目标仍列来源原时刻。[分段算法](../../components/recording/replans.ts) · [关联 AnalysisEngine.indexTimeline](../../analyzer/session/engine.ts)

## 如何复核显示

两个时刻按钮各自定位本来源的当前项。普通段中指示当前段的首尾，重叠图形打开候选列表。控制状态取 `CycleMeta.state` 并按当前控制状态机定义解释。重规划的假与未知分别显示。状态、模式与重规划胶囊通过悬停或键盘聚焦显示原值、来源和配置入口。[列表与轨道 TimelineNavigation](../../analyzer/webui/timeline/timeline.ts) · [胶囊详情](../../analyzer/webui/timeline/meta-popovers.ts)

用同一条 AEB 消息被多个控制周期消费、段尾刚好降级、来源事件没有控制目标的样例，对照列表原时刻、图形和跳转落点。[分段与关联用例](../../components/recording/replans.test.ts) · [成品事件回归](../../analyzer/test/browser/replan-timeline.mjs) · [录包周期关联](recording-session.md) · [功能索引](README.md)
