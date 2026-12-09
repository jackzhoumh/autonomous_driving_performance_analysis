# 航向序列

勾选项和全屏图例汇总当前节点实际用到的录包字段、求解快照或重建依据，图内悬停读取时间、角度和关键点。[曲线来源与交互](chart-interaction.md)

工作区标签键为 `heading`。上排为亮色的车身航向，下排为深色的轨迹航向，每排依次展示规划输出、规划积分、控制参考、控制目标。内部角度使用 rad，图和 CSV 以度显示。选择项、图例和 SVG 随界面语言显示内置名称，CSV 使用固定中文名称。旧配置导入时恢复这八个名称，导出的 v1 配置保留相同名称。每条序列有稳定的 `series_key`，如 `reference_body`、`target_travel`。[固定名称与键](../../base/i18n/i18n.ts) · [显示与导出](../../analyzer/webui/pages/heading/panel.ts) · [页面模板](../../analyzer/webui/pages/heading/page.html)

## 节点取值

| 来源 | 对单个预测时刻的处理 |
| --- | --- |
| 规划输出 | 轨迹航向取规划点的行进方向。普通或模式缺失时，车身与轨迹都从 `path_point.theta` 取值。斜行优先取逐点车身航向，缺失时可回读整帧的 `planningBodyScalar`（默认 `diagonal_heading`）。原生自车角按规划自身原点还原。 |
| 规划积分 | 从所选 `planning`、`time` 或 `position` 起点分别取车身和轨迹初始角。在真实规划节点上求 `ω = vκ`，每段累计 `(ωᵢ + ωᵢ₊₁) Δt / 2`。斜行时保持该连续段起点的车身与轨迹航向差。车速、曲率缺失处断开，后续有有效航向与角速度时重新起算。两条曲线共用 `defaults.headingIntegrationAnchor`。 |
| 控制参考 | 车身曲线取适配后的控制参考。轨迹航向优先从同周期且网格匹配的阶段 `y` 或终端 `yN` 取相对车身角和侧偏角，以求解起始航向还原车头参考轴，再按所选坐标显示。其余可用节点带上参考点或重建来源。 |
| 控制目标 | 轨迹航向要求同周期成功求解依据。优先取对应目标点的实录字段，再按可用的同节点阶段参考加残差 `y + Dy` 或终端 `yN + DyN`、优化状态、侧偏角或前后轮角与轴距还原。固定初始状态只支持首节点。 |

检查“车身角有值而轨迹角为空”时，先核对该节点的行进方向、侧偏角或轮角证据。可选 XY 切线估算默认关闭，开启后以空心菱形和点线标出补点，静止节点留空。CSV 保留全部八条序列的数据及节点来源，SVG 随可见开关导出。[规划点适配](../../analyzer/session/adapter.ts) · [取值与积分](../../components/analysis/heading/travel-heading.ts) · [快照与时间网格](../../components/analysis/mpc/acado-snapshot.ts)

## 坐标与原值

地图显示规划发布方向，自车显示相对求解起始车头的方向。倒挡时两个规划角一同转换 180°，控制车头和 MPC 有符号速度参考轴已按车头定义，转入地图时作逆变换。直接映射的目标行进方向和 XY 切线沿用几何方向。控制的非零有符号速度可补充挡位证据，方向冲突时保留可直接表达的角度。CSV 的 `heading_deg` 为连续显示值，`raw_heading_deg` 为录包原生角度换算到度的值，另附 `raw_frame`、`raw_field`。积分或综合重建时单一原始字段列为空。旧版自定义偏移继续用于原计算接口。[显示适配器](../../components/analysis/heading/display.ts)

控制参考航向按求解快照、实录参考及有效的规划重建证据取值。来源或匹配时基不足时，仅缺少依据的规划重建项留空。[重建口径](trajectory-preview.md) · [周期回归](../../analyzer/session/core.test.ts)

## 如何复核

用倒挡、有角度跨界、零角速度和中间缺点的序列检查积分与来源。在同一周期关闭一条可用曲线，对照 CSV 中的 `series_key`、`heading_deg`、`quality` 与屏幕图例。[航向数值用例](../../components/analysis/heading/travel.test.ts) · [工作区与航向导出回归](../../analyzer/test/browser/browser-upgrade.mjs) · [功能索引](README.md)
