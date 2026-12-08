# 故障列表

工作区标签键为 `faults`。当前周期诊断取自控制及其关联消息，按配置解析单值、消息树或位图。每行保留报告来源、涉及组件、字段路径、原值及适用的位号。展开原始消息可核对解码值。[行生成 faultRows](../../components/analysis/faults/faults.ts) · [页面 FaultPanel](../../analyzer/webui/pages/faults/fault-panel.ts) · [页面模板](../../analyzer/webui/pages/faults/page.html)

## 如何判断某一位是否阻断

按当前文件、通道的录包枚举解释 `FaultSlot` 与 `InfoSlot`。字典补充物理名称和单位，未知置位保留位号。新分级协议从 `debug.mpc_diagnostic_debug` 读取，高低字各 64 位。对同一故障位分别读取警告和错误证据。[通道定义](../../components/recording/readers.ts) · [逐位判定 tieredRows](../../components/analysis/faults/mpc-diagnostics.ts)

| 已录证据 | 该项如何显示 |
| --- | --- |
| 错误位置位，警告位未置位或缺失 | 错误，阻断为是。 |
| 警告位置位，错误位未置位或缺失 | 警告，阻断为否。 |
| 两位同时置位 | 冲突，阻断未知，保留两个原始字。 |
| 两位均明确为零 | 未触发，阻断为否。若只有错误位明确为零，阻断仍为否，触发状态未知。 |
| 信息位已录，或旧协议只有周期级 `has_blocking_fault` | 已录信息项为非阻断。旧协议总标志只说明整周期，具体旧故障项的阻断保持未知。 |

## 筛选、汇总与导出

来源、诊断状态、阻断和关键词共同筛选具体行。若筛选后的控制项有明确阻断，第一页顶部显示「汇总阻断状态」及命中数量。取消控制来源或筛掉这些项后，汇总行随之消失。当前周期导出覆盖所有分页。全包导出按原始来源消息逐条读取，两个控制周期之间的诊断也可出现。导出保留原始诊断行，JSON 的 `blocking` 为布尔值或 `null`，CSV 缺失时为空。[导出实现](../../components/analysis/faults/fault-export.ts) · [全包查询](../../analyzer/session/engine.ts)

复核时可组合旧版槽位、新版高字、显式零及双位置位，再比较同一筛选下的表格和导出文件。[混合协议与导出用例](../../components/analysis/faults/mpc-diagnostics.test.ts) · [故障页回归](../../analyzer/test/browser/mpc-diagnostics.mjs) · [功能索引](README.md)
