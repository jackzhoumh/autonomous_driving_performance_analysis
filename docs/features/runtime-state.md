# 运行状态

工作区标签键为 `runtimeState`。默认勾选控制组件，其他组件按勾选顺序追加为全宽卡片。每张卡片独立管理 UML 图、原始值、定义文件和跳转。控制内置 `MPCControllerStateMachine`，规划内置超车 `OverTakeFsm`，其余组件可按录包中观察到的节点和方向成图。[控制定义](../../components/analysis/runtime_state/mpc-state-machine.ts) · [规划定义](../../components/analysis/runtime_state/planning-state-machine.ts) · [组件面板](../../analyzer/webui/pages/runtime_state/runtime-state-panel.ts) · [页面模板](../../analyzer/webui/pages/runtime_state/page.html)

## 从原始状态到转移条件

1. 控制读取绑定 `state`，其他组件使用同角色的状态绑定，如 `planningState` 默认读 `overtake_state`。周期卡片读取关联消息和同一文件、通道的上一条来源消息。要求状态存在、录包时间递增，双方有数值序号时还要连续。零和布尔假都是有效状态。[状态匹配](../../components/analysis/runtime_state/state-machine.ts) · [连续性条件](../../components/recording/continuity.ts)
2. 相邻状态确有变化时可以确认**进入状态**。要确认某个具体条件，还需录到相符的执行分支，或能用版本匹配的规则和完整原始输入按优先级复判。分支冲突、输入不足、仅有条件文字时保留「条件未知」。自环需有当次执行依据。[条件判定 confirmedGuard](../../components/analysis/runtime_state/state-evidence.ts)
3. `AnalysisEngine.stateEvents` 保留来源消息 ID、序号和纳秒录包时刻。非控制组件的事件若能关联到控制周期，就用首个有效关联周期跳转。无目标时仍可在时刻列表查看组件原时刻。上一次／下一次按当前控制索引严格向前／后查找。[事件查询](../../analyzer/session/engine.ts) · [时刻导航](../../analyzer/webui/pages/runtime_state/state-navigator.ts)

## 默认 MPC 生命周期

源码为 Century `modules/control/controller/mpc_controller.cc`，采用 `801d3b53f` 之后工作区的距离边界修改，源文件 SHA-256 前缀为 `d64eca21580f`。默认数值取同一工作区的 `modules/control/conf/control_calibration.yaml`。复位进入 OFF，状态枚举依次为 OFF（0）、STATIONARY（1）、STARTING（2）、NORMAL（3）、STOPPING（4）、ERROR（5）。`Schedule` 每周期最多切换一次。`DetermineTransition` 先检查接管、挡位输入、运动中退出自动驾驶，再检查阻断诊断、到站和当前状态的守卫。ERROR 在接管检查后单独判定恢复。[节点、条件与双语说明](../../components/analysis/runtime_state/mpc-state-machine.ts)

| 源码判定 | 网页说明的边界 |
| --- | --- |
| `SetTerminalReferenceSpeed`、`DetermineNormalTransition` | 使用当前外部规划末点速度。有限且绝对值 > 0.01 m/s 为运动请求，等于 0.01 m/s 归入非运动。换挡优先于距离。运动末点在距离 < 0.9 m 时停车，非运动末点在距离 < 1.5 m 时停车。距离取末点与位置匹配点的路径里程差绝对值。 |
| `RestartDistanceReached`、`UpdateNearRestartShift` | 非运动末点用有效距离 ≥ 1.6 m。运动末点用有效距离 ≥ 1.0 m，还要连续两次可识别的有效运动规划发布请求同一 D/R 挡。帧须有序号或有效时间戳，重复消费不增加次数，无效请求或无法识别的帧清除确认，改向时重新计数。 |
| `DetermineStoppingTransition`、`StationaryRestartRequired` | STOPPING 直接再起步要求无近端换挡、D/R 反馈匹配并确认、自动驾驶和轨迹等输入就绪。近端换挡先保持反馈挡位，已静止且具备换挡条件时先进入 STATIONARY，再检查目标挡与转角。已接受的换挡可在同向运动请求持续有效、距离回落后执行。首次接受轨迹或挡位、已锁存退出及非运动末点的普通换挡均有各自的起步条件。 |
| `SelectGearCommand`、`UpdateGearShiftConfirmation` | 设置新目标挡时，若可确认的有效底盘反馈已经匹配，该挡立即确认。否则持续等待匹配反馈，默认连续两个计数周期确认，中途失配重新计数。这里数的是底盘挡位反馈周期。运动末点的两帧确认另按规划发布标识计数。 |
| `UpdateStandstillTiming`、`UpdateStationArrival` | 有效车速绝对值 ≤ 0.01 m/s 连续超过 100 ms 确认静止。控制器根据静止和车辆到缓存末点的有效直线距离 < 0.2 m 锁存到站。新规划末点直线距离 > 1.6 m 清除到站。 |
| `ApplyStationarySteeringGuard`、`DetermineStartingTransition` | 静止起步最后检查有效转角，双轴绝对误差均 < 2° 或等待到期。等待时长取初始两轴误差各除以最大转速的较大值 × 1.1，上限 5 s。STARTING 的换挡检查优先于起步完成。驻留 ≥ 8 s 优先转 NORMAL，否则从驻留 ≥ 2 s 起，里程和速度误差须同时严格低于 0.1 m、0.1 m/s 满 0.5 s，转移时起步参考、车辆反馈和车速均可用且未确认静止。 |

默认图和导入 `preset: control` 的证据文件均通过同一工厂生成。证据文件按源码 SHA-256 选择当前或已登记旧版的分支和中英文词条。提交 `801d3b53f` 对非运动末点使用 ≤ 停车、> 再起步，更早的 `414c1a46…` 使用单一距离规则。当前停车距离复判使用 `terminalMotionRequested` 及录制时的距离标定。近端换挡静止分支还需当次调度的轨迹就绪结果 `stoppingTrajectoryReady`、方向挡请求 `directionRequested` 和近端换挡状态 `nearRestartShiftPending`（等待或已接受），并核对自动驾驶、退出、到站与静止输入。没有这些证据时，仅确认可观测的状态进入。[版本与证据规则](../../components/analysis/runtime_state/state-evidence.ts) · [守卫优先级回归](../../components/analysis/runtime_state/state-events.test.ts) · [双语成品与旧定义回归](../../analyzer/test/browser/state-navigation.mjs)

## 定义文件与复核

卡片可导入含 `states`、`transitions` 的 JSON，或平面 Mermaid 状态图。JSON 可附 `values`、`guardId` 和版本证据。清除文件恢复该组件的默认或观测图。切换定义时，图中高亮、转移明细、导航按同一份定义重新解释。布局按图框净宽计算，自上而下排列节点，长图随页面滚动。[文件格式与示例](../../README.md#状态快速跳转) · [图形布局](../../analyzer/webui/pages/runtime_state/state-machine-layout.ts)

复核可依次选同一消息被多次消费、无控制关联、相邻消息断号和明确记录了分支的事件，分别查看原时刻、目标周期、状态进入和条件命中。[事件证据用例](../../components/analysis/runtime_state/state-events.test.ts) · [状态跳转回归](../../analyzer/test/browser/state-navigation.mjs) · [图形回归](../../analyzer/test/browser/state-diagram.mjs) · [功能索引](README.md)
