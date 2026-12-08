# 独立审查证据

每项符合性结论绑定源码基线、标准版本、目标和条款。项目方提供授权标准正文，审查人从正式版本建立完整条款清单。项目范围含自有代码、生成代码、第三方库、构建工具及测试。适航过程、组织管理体系及车辆接口要求按各自的责任边界取证。项目规则见本地指南 `docs/AGENTS.md`。[标准原始链接](../../tools/review/standards.json)

运行 `npm run review -- --target <构建目标>` 检查单个目标，运行 `npm run review -- --all` 汇总全工程。离线结果位于 `artifacts/review/<基线摘要>/`。审查工具将缺少本地指南列为待核实事项，并继续生成报告。非零退出码表示仍有未核实事项。`ANALYSIS_REVIEW_RECORDS` 可指向受控记录文件，证据文件路径相对此文件解析。源代码变化会使既有结论需要重新复核。

| records.json 字段 | 审查内容 |
| --- | --- |
| copies | 按标准 ID 登记受控正文文件和 SHA-256，登记条款清单作者、独立复核人及该标准 controls 数组的 JSON SHA-256。 |
| controls | 每条记录包含 standard、clause 和 deviationAllowed，偏离许可取自受控正文。 |
| decisions | 每条记录绑定 target、standard、clause 和 baseline。须列 author、reviewer、reason 和带 file、sha256 的 evidence。已通过和有依据的不适用分别为 pass、not-applicable。 |
| 受控偏离 | approved-deviation 还需 risk、mitigation、approver、recheck 与 expires。到期、缺证据、作者自行批准和强制不可偏离条款均阻断放行。 |
| platforms | 三个平台分别登记 baseline，以及带摘要的 build 和 regression 证据。 |

原生代码静态分析使用真实编译数据库。通过 `ANALYSIS_CPPCHECK` 指定离线 Cppcheck，运行 `node tools/review/native.mjs <compile_commands.json>`。结果记录编译单元、分析器版本、告警 XML 与摘要。独立复核另需人工条款、工具覆盖缺口、风险和处置记录。
