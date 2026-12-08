# 控制误差

工作区 v1 标签键为 `controlErrors`。新布局在速度序列后显示，旧布局按已有顺序在末尾补入。全宽指标表默认勾选 13 项，按行选择可同时更新总览和明细。每项明细的原始误差时序占一整行，下面并排显示直方图与密度、绝对误差累计分布。内容净宽低于 700 CSS px 时图表改为单列，表格随页面展开。[页面](../../analyzer/webui/pages/control_errors/panel.tsx) · [标签布局](workspace-layout.md)

## 窗口与来源

页内支持仅当前物理周期、跟随当前周期（默认前后各 5 s）、自定义闭区间和全包。自定义输入用秒，点击「应用时窗」或回车生效。总表的当前值取主时间轴所选周期，其他统计列按所选文件、时窗内的全部控制周期计算。所有文件以最早的录包纳秒时间为零。相同时间或序号的消息各占一个样本。仅当前周期按物理消息 ID 选择。总览第一行显示 m、deg，第二行显示 mps、degps，时序按文件和控制通道分别连线，缺项断线。分布合并当前来源筛选中的有效样本。缩放或平移图表只改变视窗。[录包读取与关联](recording-session.md) · [Worker 查询](../../analyzer/session/engine.ts)

## 十三项指标与指令口径

| 指标 | 默认绑定和计算 |
| --- | --- |
| 里程、纵向、横向误差（m） | 分别读取 `debug.simple_mpc_debug.station_error`、`longitudinal_error`、`lateral_error`，三个字段均属于同一诊断对象。里程指时间匹配里程减位置匹配里程，纵向值取控制器发布的车体轴跟踪误差。两者独立勾选。 |
| 车身、轨迹航向误差（°） | 读取同诊断对象的 `body_heading_error_rad` 和 `traj_heading_error_rad`，按绑定换算为度，保留发布符号。 |
| 前、后轴车速误差（m/s） | 最终指令幅值减实际消费底盘帧的同轴反馈幅值。默认指令为 `target_torque_2axis`、`target_torque_3axis`，反馈为 `front_drive_wheel_speed`、`back_drive_wheel_speed`。复用指令要求速度模式。旧包缺行走模式时，最终选中 MPC 可证明速度别名。明确配置的专用速度字段按 m/s 读取。明确扭矩、位置、无效模式或无法核实的复用字段留空。 |
| 前、后轴转角误差（°） | 默认最终指令分别取 `target_steering_angle_1axis`、`target_steering_angle_4axis`，减去已消费底盘帧同轴左右轮实测均值。切换到 MPC 指令时使用同周期可核实的候选执行器转角。 |
| 车身航向角变化率误差（degps） | 优先取绑定的实录速率误差。缺少时取同文件、同控制通道相邻两条 `body_heading_error_rad` 的最短有符号角差，除以两次 SolveTime 间隔。旧包缺少求解时刻时改用两个控制消息头时间。 |
| 轨迹航向角变化率误差（degps） | 读取 `debug.simple_mpc_debug.traj_heading_rate_error`，由 rad/s 换算为 degps。 |
| 前、后轴转角速率误差（degps） | 将所选指令角的后向差分减去同轴左右轮实测均角的后向差分。指令侧使用本控制流的消息头时间，反馈侧使用被消费底盘帧和同源上一底盘帧的消息头时间。窗口首点也可取窗外前驱。 |

「指令误差口径」默认最终指令，切换时同时更新两轴速度、转角与转角速率。在 MPC 口径下，默认速度取 `debug.simple_mpc_debug.steady_state_speed_integral_debug.mpc_candidate_speed_mps`，前后轴各与本轴实测幅值比较。执行器候选转角可按轴绑定专用字段。使用 `debug.lqr_mpc_arbitration_debug.mpc_front_steering_angle`、`mpc_rear_steering_angle` 时，要求 `mpc_available` 为真，并加上绑定的本周期实际应用零偏。零偏绑定填写当周期实际应用值，包含已核实的零值。候选缺项的轴显示缺测，已录零值参与计算。

各流独立取前驱，差分要求 `0 < Δt ≤ maxAge`，其中上限取对应消息源配置。时间倒退、缺测、重复消费底盘帧或关联冲突时，受影响的速率留空。

时序、总表和分布共用一批样本。绝对误差百分位使用与统计页相同的线性插值，总体标准差除以有效数 N。零参与计算，控制帧未记录字段、底盘缺失、匹配歧义或只录一侧轮角时，相应指标缺失。总表同时列出当前值、有效数／总周期数、均值、标准差、RMS、绝对误差 P95、P99 和最大绝对误差。[误差取值与分布](../../components/analysis/statistics/control-errors.ts) · [区间统计](statistics.md)

## 直方图与累计分布

- 直方图按有符号误差等宽分箱。Freedman–Diaconis 建议宽度为 `2 × IQR / N^(1/3)`，IQR 为零时按 Sturges 取箱数。最多 80 箱且不超过样本数。区间左闭右开，末箱包含最大值。柱高为箱内计数除以 N 和实际箱宽，柱体悬停显示边界、计数和占比。
- 平滑曲线使用带宽为一箱宽的三角核，在包含两侧核尾的网格计算，每个带宽 4 个网格间隔，与直方图共用物理单位的倒数作为纵轴。单点或常量只显示集中值与 100% 占比。零有效样本显示原因。
- 累计分布绘制 `F(a) = count(abs(e) ≤ a) / N`，相同绝对误差只发生一次累计跳变。悬停显示阈值、计数、分母和百分比。直方图、百分位、累计分布均使用全精度样本。[图表与导出](../../analyzer/webui/pages/control_errors/figures.ts)

## 导出与复核

区间 CSV 保留原列名和单位（包括两轴控制参考转角误差），并追加速率、候选误差、车身速率时钟、每轴候选转角依据、候选速度字段路径和所选指令口径。SVG 使用 1360 px 宽幅，依次展示录包和控制周期摘要、已选指标表、单位总览和明细。文件采用导出时的主题和数据视窗，已选缺测项保留三个图位及缺测原因。可从勾选项和图例查看字段、单位与差分时钟。[全站曲线交互](chart-interaction.md)

`20261202_control_error.mcap` 的控制序号 342934 对应已消费底盘序号 345213。该周期前后各 5 s 的里程误差直方图计数之和为 409，总控制周期为 501，绝对误差不超过 0.01 m 的样本有 323 个。专项回归从离线成品同时核对界面、CSV、SVG 和冻结版统计值。[数值测试](../../components/analysis/statistics/control-errors.test.ts) · [成品回归](../../analyzer/test/browser/control-errors.mjs) · [功能索引](README.md)
