# 轨迹序列

平面、X、Y 和定位输出车身航向角四图按相对时间联动。展开规划积分节点可查初值、实际步长、段首段中段末速度及 XY 增量。[节点读数与折叠](chart-interaction.md#节点读数和单行收起)

四个勾选项提供平面及 X、Y 时序图的来源说明，全屏图例也可聚焦查看。规划积分项共用已有的算法和起点浮层。[曲线来源与交互](chart-interaction.md)

工作区标签键为 `trajectorySequence`。本页取**主选控制周期的预测域**，在平面叠加图、X 随时间图、Y 随时间图中展示规划输出、规划积分、控制参考、控制目标。三图共用四个来源开关及自车／地图选择，各图维护自己的视窗。实现和预览共用 `createTrajectoryPanel`，本页绘制入口为 `renderTrajectorySequence`。[轨迹面板](../../analyzer/webui/pages/trajectory_preview/panel.ts) · [页面模板](../../analyzer/webui/pages/trajectory_sequence/page.html)

## 定位输出车身航向角

第四张图独立于前面三图的坐标开关，页级还原同时适配四图。主选控制周期提供求解时刻 T 和预测域 H。定位横轴为采样时刻减 T（s），只绘制 [T, T + H] 内的实录节点，保留原生频率。优先用 `measurement_time`，缺项时使用配置中的定位消息头时间。未记录求解时刻、无可用通道或窗内无数据时显示原因。当前周期消费的定位帧常早于 T，仍用于[双位姿对比](chart-interaction.md#自车双位姿)，曲线上不为它强制补零点。

使用关联定位文件与物理通道。没有通道关联时只在控制文件内可唯一确定定位通道时读取。默认字段为 `pose.heading`（rad），缺失时取实录 Yaw。地图下显示实际车头方向，自车下减去本次求解初始车身角。连续段用最短角增量展开，缺值、采样时钟重复或倒退、跨坏块或超过定位有效期时断线。读数列出原始角、字段、来源序号与时刻。位置匹配模式下，规划和参考保留原有相对时间起点，查看对应的绝对时刻时需计入起点差。[实录时窗](../../analyzer/session/localization-headings.ts) · [航向序列叠加](heading-sequence.md#定位实录与预测对比)

## 规划积分坐标从哪里来

在「规划积分轨迹坐标」的 ⓘ 中选择起点。三张图共用位置积分，坐标、航向、速度三个标签页分别保存起点。各曲线只承接上一步算出的对比量。

| 曲线 | 承接上一步的量 | 每段重新读取或计算的输入 |
| --- | --- | --- |
| 规划积分轨迹坐标 | 地图 X、Y | 轨迹行进方向、速度、加速度、加加速度、曲率、时间曲率变化率 |
| [规划积分航向](heading-sequence.md) | 车身角和轨迹角各自累积 | 速度、加速度、加加速度、曲率、时间曲率变化率 |
| [规划积分车速](speed-sequence.md) | 带符号速度 | 加速度、加加速度 |

### 起点与时间

- 默认「规划起始点」读取本周期关联规划的 `debug.cilqr_data.x0`，兼容 `debug.planning_data.cilqr_data.x0`。在「设置 → 信号映射」可更改 `cilqrInitialState`。首个位置与初值相符且纵向里程为零的节点提供时刻，位置及里程容差均为 0.000001 m。首段使用初值中的 x、y、v、a、kappa 和可用的 jerk。普通模式的首段方向取 theta，斜行取该零里程节点的轨迹方向。
- 「时间匹配点」「位置匹配点」从控制消息的 `debug.simple_mpc_debug.raw_input_debug.trajectory_match` 下读取 `time_match_point` 或 `position_match_point`，要求能确认当前消费的同源规划。绝对时间优先，必要时由规划头时间和匹配点相对时间确定。位置、轨迹方向、车速、加速度、曲率和 jerk 缺项从同一规划内不晚于起点的最近节点取值。节点说明列出实际来源。两个时间冲突或匹配点无效时停用该起点。
- 规划节点预测时间为规划头时间加 `relative_time` 再减本周期参考对齐时间。起点早于预测零时刻时先累计到可见区间。零时刻只是原区间内的观察点。终点取预测域和规划末端的较早者。[起点解析](../../components/analysis/trajectory/integration-start.ts) · [周期适配](../../analyzer/session/adapter.ts)

### 段首输入与差分

后续每段使用本段左端的 `trajectory_point[i]`。读取 `path_point.theta`（rad）、`v`（m/s）、`a`（m/s²）、`da`（m/s³）和 `path_point.kappa`（1/m）。倒挡时统一车速、加速度、加加速度和曲率符号，规划方向加 π 后与带符号速度配对。控制匹配点已带符号。

- 首段优先读 `x0.jerk` 或匹配点的 `jerk_mps3`，缺项再取左端 `da`。显式零有效。仍缺失时用原始相邻节点的 Δa/Δt。
- 所有段的曲率变化率取原始相邻规划节点的 Δκ/Δt，单位为 1/(m·s)。首段也使用该规则。部分录包的 `path_point.dkappa` 描述前一段，故本计算直接对曲率差分。
- 两项差分都使用完整原区间。起点在两个节点之间或终点被裁剪时，积分步长可以小于差分时长。除这两项差分和计时外，右端状态只供下一段使用。[共用分段计算](../../components/analysis/trajectory/planning-motion.ts)

### 段内模型与坐标

设实际步长为 h 秒，τ 从当前段首起算，范围为 0 至 h。帽号表示承接上一步的计算量。

```text
v(τ) = vᵢ + aᵢ τ + jᵢ τ²/2
κ(τ) = κᵢ + κ̇ᵢ τ
Δθ(τ) = vᵢ κᵢ τ + (vᵢ κ̇ᵢ + aᵢ κᵢ) τ²/2
       + (aᵢ κ̇ᵢ + jᵢ κᵢ/2) τ³/3 + jᵢ κ̇ᵢ τ⁴/8
F(τ) = v(τ) [cos(θᵢ + Δθ(τ)), sin(θᵢ + Δθ(τ))]
P̂ᵢ₊₁ = P̂ᵢ + h [F(0) + 4 F(h/2) + F(h)] / 6
```

每段从当段实录投影方向 θᵢ 出发，用辛普森公式累加地图位移（m）。选择自车坐标后再用主选周期求解初始位姿转换显示。缺少必需输入、时间异常或结果非有限时，受影响曲线停在最后有效点，其他曲线继续。可在来源说明中查看停止原因和时间。[坐标积分](../../components/analysis/trajectory/cilqr-trajectory.ts) · [输入扰动用例](../../components/analysis/trajectory/planning-motion.test.ts)

三图共用预览页对重建来源和匹配时基的判定。精确命中的 X、Y 按字段保留，平面图遇到不完整坐标会断开。[参考来源与采样](trajectory-preview.md) · [成品回归](../../analyzer/test/browser/reference-reconstruction.mjs)

## 如何复核

三图上同一来源、同一预测时刻的 x、y 应互相对应。用不等步长、倒挡和位于窗口前的起点检查积分，用缺失初值的周期检查空曲线。若只有首点或零点的标记不一致，从共享裁剪与图表入口核对。坐标积分的选择单独保存在 `defaults.trajectoryIntegrationAnchor`。[起点用例](../../components/analysis/trajectory/integration-start.test.ts) · [坐标积分数值用例](../../analyzer/session/core.test.ts) · [曲线交互](chart-interaction.md) · [功能索引](README.md)
