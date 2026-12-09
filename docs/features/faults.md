# 故障列表

工作区标签键为 `faults`。当前周期诊断取自控制及其关联消息，按配置解析单值、消息树或位图。每行保留报告来源、涉及组件、字段路径、原值及适用的位号。展开原始消息可核对解码值。[行生成 faultRows](../../components/analysis/faults/faults.ts) · [页面 FaultPanel](../../analyzer/webui/pages/faults/fault-panel.ts) · [页面模板](../../analyzer/webui/pages/faults/page.html)

## 如何判断某一位是否阻断

按当前文件、通道的录包枚举解释 `FaultSlot` 与 `InfoSlot`。生成的字典登记控制协议、信号注册表和控制器实现的 SHA-256，按枚举名称补充物理名称和单位。旧汇总协议 `mpc_fault_debug` 使用配置的历史字典，未知置位保留位号。新分级协议从 `debug.mpc_diagnostic_debug` 读取，高低字各 64 位。对同一故障位分别读取警告和错误证据。[通道定义](../../components/recording/readers.ts) · [逐位判定 tieredRows](../../components/analysis/faults/mpc-diagnostics.ts)

| 已录证据 | 该项如何显示 |
| --- | --- |
| 错误位置位，警告位未置位或缺失 | 错误，阻断为是。 |
| 警告位置位，错误位未置位或缺失 | 警告，阻断为否。 |
| 两位同时置位 | 冲突，阻断未知，保留两个原始字。 |
| 两位均明确为零 | 未触发，阻断为否。若只有错误位明确为零，阻断仍为否，触发状态未知。 |
| 信息位已录，或旧协议只有周期级 `has_blocking_fault` | 已录信息项为非阻断。旧协议总标志只说明整周期，具体旧故障项的阻断保持未知。 |

原始值栏同时显示完整的 64 位字和该槽位的 0 或 1。分级录包提供 `fault_description` 时，可查看原因、详情、开始时间、持续时间和发生次数。Monitor 自报等级与求解状态使用各自的来源。`dictionaries.physical` 可按字段和位号覆盖说明，如 `control.debug.mpc_diagnostic_debug.error_flags_low#18`。

## 筛选、汇总与导出

来源、诊断状态、阻断和关键词共同筛选具体行。若筛选后的控制项有明确阻断，第一页顶部显示「汇总阻断状态」及命中数量。取消控制来源或筛掉这些项后，汇总行随之消失。来源支持多选、全选和清空。选择「是否阻断 → 是」可查看命中故障的字段、位号和已录原因。「当前周期诊断」默认应用当前筛选，覆盖所有分页。「完整诊断」默认包含所有配置来源及控制槽位，也可勾选「应用当前筛选」。全包导出按原始来源消息逐条读取，两个控制周期之间的诊断也可出现。导出保留原始诊断行，JSON 的 `blocking` 为布尔值或 `null`，CSV 对应为 `true`、`false` 或空值，时间戳为十进制纳秒文本。全包导出可流式写出，查看进度期间可切换周期或取消。[导出实现](../../components/analysis/faults/fault-export.ts) · [全包查询](../../analyzer/session/engine.ts)

复核时可组合旧版槽位、新版高字、显式零及双位置位，再比较同一筛选下的表格和导出文件。[混合协议与导出用例](../../components/analysis/faults/mpc-diagnostics.test.ts) · [故障页回归](../../analyzer/test/browser/mpc-diagnostics.mjs) · [功能索引](README.md)
