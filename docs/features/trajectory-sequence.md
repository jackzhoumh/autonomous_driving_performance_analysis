# 轨迹序列

四个勾选项提供平面及 X、Y 时序图的来源说明，全屏图例也可聚焦查看。规划积分项共用已有的算法和起点浮层。[曲线来源与交互](chart-interaction.md)

工作区标签键为 `trajectorySequence`。本页取**主选控制周期的预测域**，在平面叠加图、X 随时间图、Y 随时间图中展示规划输出、规划积分、控制参考、控制目标。三图共用四个来源开关及自车／地图选择，各图维护自己的视窗。实现和预览共用 `createTrajectoryPanel`，本页绘制入口为 `renderTrajectorySequence`。[轨迹面板](../../analyzer/webui/pages/trajectory_preview/panel.ts) · [页面模板](../../analyzer/webui/pages/trajectory_sequence/page.html)

## 规划积分坐标从哪里来

1. `prepareIntegrationPlan` 将同一规划的节点对齐到本周期。默认起点 `planning` 使用 `cilqrInitialState`，通常为 `debug.cilqr_data.x0`。可在「设置 → 信号映射」修改该路径。用同一规划中首个位置与初值相符的零里程节点确定初始时刻，位置及里程容差均为 0.000001 m。选择 `time` 或 `position` 时，使用各自匹配点的时刻、位姿和可核验的同源规划数据。[起点解析](../../components/analysis/trajectory/integration-start.ts)
2. 从起点起算经过时间 τ，取 `v(τ) = v₀ + a₀τ` 和 `κ(τ) = κ₀ + κ̇₀τ`。初始方向采用起点的运动方向，斜行时保留与车身方向的偏差。解析积分 `vκ` 得方向变化，再在每个真实节点或裁剪边界之间用辛普森公式累计 `v cos(方向)`、`v sin(方向)`，得到地图 x、y，单位为 m。匹配起点的曲率变化率取所在规划段的 Δκ/Δt。[坐标积分 integratePlanningCoordinates](../../components/analysis/trajectory/cilqr-trajectory.ts)
3. 起点早于预测零时刻时，从起点累积到可见窗口。终点取规划末尾和控制预测域末尾的较早者。缺少所选起点、必需运动量或有效重叠时，保留该来源的不可用原因。页面从 `planningIntegrals` 取已选结果，用主选周期位姿转换显示。[周期适配](../../analyzer/session/adapter.ts)

三图共用预览页对重建来源和匹配时基的判定。精确命中的 X、Y 按字段保留，平面图遇到不完整坐标会断开。[参考来源与采样](trajectory-preview.md) · [成品回归](../../analyzer/test/browser/reference-reconstruction.mjs)

## 如何复核

三图上同一来源、同一预测时刻的 x、y 应互相对应。用不等步长、倒挡和位于窗口前的起点检查积分，用缺失初值的周期检查空曲线。若只有首点或零点的标记不一致，从共享裁剪与图表入口核对。坐标积分的选择单独保存在 `defaults.trajectoryIntegrationAnchor`。[起点用例](../../components/analysis/trajectory/integration-start.test.ts) · [坐标积分数值用例](../../analyzer/session/core.test.ts) · [曲线交互](chart-interaction.md) · [功能索引](README.md)
