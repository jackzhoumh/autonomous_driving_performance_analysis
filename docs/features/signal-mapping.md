# 信号映射

设置标签键为 `signals`。本页将分析使用的逻辑信号绑定到原始字段，并展示实际读取到的样本。时间轴的控制状态、轨迹模式、重规划详情可直接打开对应绑定。要查“有这个字段却没有曲线”，先找到绑定，再核对该周期的来源与原值。[表单](../../analyzer/webui/settings/signals.html) · [绑定与预览 Settings.preview](../../analyzer/webui/settings/settings.ts)

## 一个绑定由什么决定

| 属性 | 作用 |
| --- | --- |
| `source`、`path` | 内置逻辑键的语义来源固定。例如 `planningDiagonal` 从规划消息取 `need_diagonal`。话题在消息源页指定。`get` 支持点路径和数字下标，缺字段返回缺失。点级绑定（如 `planningPoint`）的路径相对单个轨迹点。 |
| `unit`、`frame` | 单位声明参与数值换算，如角度、长度和时间。原生坐标可选 `map`、`ego` 或 `none`。自车原点由该来源决定，规划与控制可有不同原点。 |
| `reverseOffset`、`label`、`meaning` | 倒挡角度偏移在表单中用度，在绑定中保存为 rad，供既有计算接口使用。航向序列、MPC 图和统计航向图按坐标使用固定的 0° 或 180°。显示名与含义可编辑，原始字段路径、类型、位号及用户名称按原文保留。 |

字段树使用所选物理通道的有效描述符，显示「录包」「录包＋项目」或「项目」及合并说明。选择树中节点可将路径填入信号。预览优先读当前周期该角色的原始消息，点级信号取对应序列首点。没有可用消息时可以使用通道样本。预览呈现原始值，数值换算发生在分析读取处。显式 `0` 和 `false` 都能与「未记录／字段未匹配」区分。[字段查找与换算](../../base/util.ts) · [绑定验证](../../analyzer/common/profile.ts)

规划挡位绑定参与规划消息索引。修改字段路径并应用后，重新计算当前录包中的方向，恢复原选中周期。可用静止前进挡、倒挡映射对照即时结果与重新载入后的地图航向。[配置候选](../../analyzer/session/engine.ts) · [成品回归](../../analyzer/test/browser/reference-reconstruction.mjs)

## 如何复核

在同一通道对照字段树和样本，再换到字段缺失、值为零、布尔假的三个周期。若树中同时出现旧字段和项目新增字段，检查通道的描述符来源。修改绑定后应用，再看恢复的周期及曲线单位。[字段树与项目补充回归](../../analyzer/test/browser/browser-proto.mjs) · [绑定与快捷配置回归](../../analyzer/test/browser/browser-upgrade.mjs) · [消息源与项目 Proto](sources-and-proto.md) · [功能索引](README.md)
