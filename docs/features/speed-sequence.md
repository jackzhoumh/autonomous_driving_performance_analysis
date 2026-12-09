# 速度序列

在速度图勾选项或全屏图例查看当前来源、单位和节点字段。积分项同时显示起点及采用的加加速度或加速度差分。[曲线来源与交互](chart-interaction.md)

工作区标签键为 `speed`。以预测时间 s 为横轴、带符号自车车速 m/s 为纵轴，对照规划输出、规划积分、控制参考、控制目标。各来源的值、质量和字段路径随节点保存到 `CycleView.speed`。速度取值独立于该节点的 XY 是否齐全。[序列构造 buildSpeedSequences](../../components/analysis/speed/speed-sequence.ts) · [页面 SpeedPanel](../../analyzer/webui/pages/speed/speed-panel.ts) · [页面模板](../../analyzer/webui/pages/speed/page.html)

## 四条曲线的证据

| 曲线 | 规则 |
| --- | --- |
| 规划输出 | 读配置的规划点车速。按前进或倒挡归一化符号。窗口边界位于两个有效原始节点之间时可以插值，记录为重建。 |
| 规划积分 | 默认从规划起始点的 `x0.v/a/jerk` 和相符的零里程时刻起算。时间或位置匹配点优先用实录的初始车速和加速度，必要时在同源规划中插值。每段保持加加速度 j，按 `v₁ = v₀ + a₀Δt + jΔt²/2`、`a₁ = a₀ + jΔt` 推进。 |
| 控制参考 | 优先读有效快照的 `y[4]` 或终端 `yN[4]`，再看已录参考点速度、零点匹配参考速度、满足条件的同源规划插值。 |
| 控制目标 | 在有成功求解依据时，依次检查已录目标点、同节点参考加残差、优化状态 `x[i][3]`。固定初始速度只用于零点。 |

积分首段优先使用规划起始点的 `x0.jerk` 或匹配点的 `jerk_mps3`，后续段使用规划段首的 `da`。显式的零加加速度有效。缺 j 时用**原始相邻规划节点**的 Δa/Δt 补算，即使显示窗口只截取半段也沿用这一斜率。差分所需加速度也缺失时，保留最后一个有依据的积分点和停止原因。切换 `defaults.speedIntegrationAnchor` 只选择该页的起点。[起点与挡位符号](../../components/analysis/trajectory/integration-start.ts)

以规划补控制参考车速时共用控制参考重建判定。匹配模式明确不可用时，已有的求解快照、实录首节点或参考序列仍按各自证据展示。[参考资格](trajectory-preview.md) · [周期回归](../../analyzer/session/core.test.ts)

## 如何复核

在积分卡片查看初值、差分区间和停止原因，用不等步长、倒挡和有效零值核对相邻点。隐藏曲线后，SVG 随显示开关变化，CSV 仍导出四种序列，保留 `speed_mps`、质量和来源。[速度数值用例](../../components/analysis/speed/speed.test.ts) · [速度页回归](../../analyzer/test/browser/speed-series.mjs) · [功能索引](README.md)
