# 运行状态

工作区标签键为 `runtimeState`。默认勾选控制组件，其他组件按勾选顺序追加为全宽卡片。每张卡片独立管理 UML 图、原始值、定义文件和跳转。控制内置 `MPCControllerStateMachine`，规划内置超车 `OverTakeFsm`，其余组件可按录包中观察到的节点和方向成图。[控制定义](../../components/analysis/runtime_state/mpc-state-machine.ts) · [规划定义](../../components/analysis/runtime_state/planning-state-machine.ts) · [组件面板](../../analyzer/webui/pages/runtime_state/runtime-state-panel.ts) · [页面模板](../../analyzer/webui/pages/runtime_state/page.html)

## 从原始状态到转移条件

1. 控制读取绑定 `state`，其他组件使用同角色的状态绑定，如 `planningState` 默认读 `overtake_state`。周期卡片读取关联消息和同一文件、通道的上一条来源消息。要求状态存在、录包时间递增，双方有数值序号时还要连续。零和布尔假都是有效状态。[状态匹配](../../components/analysis/runtime_state/state-machine.ts) · [连续性条件](../../components/recording/continuity.ts)
2. 相邻状态确有变化时可以确认**进入状态**。要确认某个具体条件，还需录到相符的执行分支，或能用版本匹配的规则和完整原始输入按优先级复判。分支冲突、输入不足、仅有条件文字时保留「条件未知」。自环需有当次执行依据。[条件判定 confirmedGuard](../../components/analysis/runtime_state/state-evidence.ts)
3. `AnalysisEngine.stateEvents` 保留来源消息 ID、序号和纳秒录包时刻。非控制组件的事件若能关联到控制周期，就用首个有效关联周期跳转。无目标时仍可在时刻列表查看组件原时刻。上一次／下一次按当前控制索引严格向前／后查找。[事件查询](../../analyzer/session/engine.ts) · [时刻导航](../../analyzer/webui/pages/runtime_state/state-navigator.ts)

同一控制周期可同时查看规划、底盘、定位、规划 CILQR 等组件。取消勾选后再选中，卡片带着本会话选定的文件和子图回到队尾。控制默认读取 `debug.simple_mpc_debug.controller_state`，内置图有六个状态、含复位在内的 18 个方向。规划的 `ADCTrajectory.overtake_state` 对应八个状态（0～7），四条恒假守卫标为 `[false]`。底盘、定位和 CILQR 的默认绑定依次为 `driving_mode`、`status_type` 和 `optimization.result_status`，监控的初始绑定为空。可在「设置 → 信号映射」更改对应原始字段。[字段映射](signal-mapping.md)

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

## 状态机文件与示例

在对应组件卡片点击「选择状态机文件」。该组件的文件、所选子图和错误提示在本次页面会话中保留。控制与规划可「恢复内置状态机」，其余组件可「清除自定义状态机」并回到录包观测图。刷新网页后需要重新选择文件。

### JSON 定义

JSON 使用 `id` 定义状态，可在 `label` 中填写名称、在 `values` 中填写录包枚举名或数值。可选的 `actions` 字符串数组支持 `entry / …`、`do / …` 和 `exit / …`。图框净宽小于 900 CSS px 或完整内容超出可用宽度时，框内显示完整名称和首条 UML 活动。长名称可换行，缺少活动时只显示名称。其余宽度在框内显示全部说明。转移包含 `from`、`to` 和可选 `label`，可用 `[*]` 表示起点或终点。

```json
{
  "title": "控制状态机示例",
  "states": [
    {"id": "STARTING", "label": "起步", "values": [2]},
    {"id": "NORMAL", "label": "正常", "values": [3]}
  ],
  "transitions": [
    {"from": "STARTING", "to": "NORMAL", "label": "起步条件收敛"}
  ]
}
```

### Mermaid 定义

显示时将当前状态和转移整理成平面定义，由随网页提供的 Mermaid 13 状态图解析器读取。页面按容器宽度排布 SVG，用原始状态标识和转移编号关联图形、表格与录包事件。

支持 `.mmd`、`.mermaid` 的平面 `stateDiagram-v2`，以及 `.md`、`.markdown` 中的 Mermaid 状态图代码块。状态集合相同的图合并转移，不同集合可从下拉列表分别查看。显示序列号对应的观测跳转时，转移表同步显示文件中该方向的条件。

将以下内容保存为 `control.mmd` 可查看起步和正常两个状态及其转移。导入 Markdown 时保留整段 Mermaid 代码围栏。

```mermaid
stateDiagram-v2
    state "起步" as STARTING
    state "正常" as NORMAL
    STARTING --> NORMAL : 起步条件收敛
```

UML 状态图使用实心圆表示起点，带外圈的实心圆表示终点。圆角框显示状态和可用活动。箭头上的 `T01` 等编号对应转移明细，恒假条件同时标注 `[false]`。悬停、聚焦或点按节点可查看完整名称、状态标识、枚举值和全部活动。点击或按 Enter、空格可选择该状态的进入事件。[UML 2.5.1 状态机记法，第 14 章](https://www.omg.org/spec/UML/2.5.1/PDF) · [图形布局](../../analyzer/webui/pages/runtime_state/state-machine-layout.ts)

## 查找进入状态或命中条件的时刻

在组件卡片的「查找事件」中选择状态，或在 UML 图上点击节点，然后用「上一次」「下一次」从当前控制周期向前或向后定位。展开「命中时刻」可直接点击任一控制序号。状态筛选只列从其他状态进入的时刻。首条记录、断档后首条和连续驻留均不计入。

按条件查找时，点击箭头或转移明细中的条件。一条边包含多个分支时，先选择具体分支。列表同时显示文件、组件原始序号和纳秒精度的录包相对时间。多个控制周期消费同一组件消息时，按钮定位到首个有效关联周期。「无关联控制周期」的事件保留在列表中。各组件分别记住筛选，跳转会更新主时间轴和所有卡片。

执行了哪个分支可由「录包确认」，也可展开「按定义复判」查看版本、字段和当次值。比如 `STARTING → NORMAL` 既可由最长驻留时间触发，也可由误差持续收敛触发。仅有前后状态时，条件栏显示「具体条件未知」。

### JSON 条件证据示例

有调度记录的组件可以在同一方向登记多个守卫。将示例中的版本、字段路径和分支值换成录包实际记录。`branchPath` 指向本条消息中实际执行的分支，`guardValue` 可以是布尔假或数值零。

```json
{
  "states": [{"id":"WAIT","values":[0]}, {"id":"RUN","values":[1]}],
  "transitions": [
    {"from":"WAIT","to":"RUN","label":"等待超时","guardId":"timeout"},
    {"from":"WAIT","to":"RUN","label":"已就绪","guardId":"ready"}
  ],
  "evidence": {
    "revision":"example-v1",
    "revisionPath":"debug.scheduler.revision",
    "branchPath":"debug.scheduler.executed_guard"
  }
}
```

- 若包内缺少版本字段，可用 `evidence.recordings` 列出已确认使用该版本的文件，例如 `[{"name":"sample.mcap","size":123456}]`。同时提供录包清单和版本字段时两者均须匹配。同名同大小的多个输入文件不能单凭清单区分。
- 复判可在 `evidence.inputs` 中把输入名映射到当前组件消息的原始字段，在 `evidence.parameters` 中填写录制时标定。每个转移的可选 `when` 数组表示全部条件同时成立，例如 `[{"input":"elapsed","op":"ge","parameter":"timeoutSec"}]`。支持 `eq/lt/le/gt/ge/absLt`，比较右侧用 `value` 或数值参数 `parameter`。同一方向的分支按源码优先级排列。缺失值、类型不符或证据冲突会显示未知。
- 若使用内置图，在 JSON 顶层写 `"preset":"control"` 或 `"preset":"planning"`，并附 `evidence`。转移明细中条件按钮的提示给出稳定的守卫 ID。可选 `guards` 按该 ID 补充录包分支值或当前定义的判据。内置 MPC 起步完成的两个 ID 为 `STARTING.NORMAL.maximum_duration` 和 `STARTING.NORMAL.errors_confirmed`。
- MPC 证据文件的 `revision` 使用 `controller/mpc_controller.cc` 的 SHA-256。当前工作区快照为 `d64eca21580fbf6dfca544d69d28b7a99c918c5af529faad2893cfa32fe3fab8`。提交 `801d3b53f` 的快照 `0e4ccb1d9602488ce0ac81abe5c1c117e9b97262f8a3009ac62aa211ce670f9f` 使用非运动末点 ≤ 1.5 m 停车、> 1.6 m 再起步。旧文件指定 `414c1a46384b0c3e0a9e6951c498108bd3d85b618aaca6951e2b33c58cd5fa4a` 时，网页加载该版本的单一停车距离判据和原有守卫 ID。
- 复判起步完成时，映射调度时钟 `clock`，以及收敛分支的 `stationError`、`stationErrorValid`、`speedError`、`speedErrorValid`、`referenceUsable`、`feedbackUsable`、`speedValid`、`speed`、`stopped`。时间参数 `minimumDuration`、`maximumDuration`、`confirmationDuration` 用秒，`stationThreshold` 用米，`speedThreshold` 用 m/s。新版按终点距离判定停车还需映射调度时的布尔量 `terminalMotionRequested`，按末点类型提供实际标定 `movingStoppingDistance` 或 `stoppingDistance`（米）。表中的默认值仅供读图。缺少当次判定所需的原始值时显示「具体条件未知」。[条件定义与同方向优先级](../../components/analysis/runtime_state/state-evidence.ts)

复核可依次选同一消息被多次消费、无控制关联、相邻消息断号和明确记录了分支的事件，分别查看原时刻、目标周期、状态进入和条件命中。[事件证据用例](../../components/analysis/runtime_state/state-events.test.ts) · [状态跳转回归](../../analyzer/test/browser/state-navigation.mjs) · [图形回归](../../analyzer/test/browser/state-diagram.mjs) · [功能索引](README.md)
