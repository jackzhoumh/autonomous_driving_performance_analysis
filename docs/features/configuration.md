# 配置管理与设置草稿

设置标签键为 `profile`。本页可修改配置名、查看缓存位置、恢复默认、导入或导出 JSON。设置页共享一个待应用的草稿。磁盘文件、弹窗草稿、当前生效的分析配置三者有各自的修改时点。[配置管理面板](../../analyzer/webui/settings/profile.html) · [草稿与提交](../../analyzer/webui/settings/settings.ts)

## 当前缓存位置

配置名称下方的状态行显示实际可写的位置。分析配置、标签布局、语言、主题、启动诊断及看板娘偏好共用这一位置，项目目录句柄、授权票据、日志历史和模型文件各自使用专用仓储。[表单状态行](../../analyzer/webui/settings/draft-form.tsx) · [设置仓储](../../analyzer/common/settings-cache.ts)

本地版在「看板娘 → 模型库管理」显示上次模型文件夹及授权状态。目录选择随成功的模型导入立即保存，独立于偏好草稿。导出的网页配置不包含该目录句柄或模型文件。换浏览器、设备或站点后请重新选择。[目录记忆与刷新](mascot.md#记住文件夹与刷新同步)

| 当前缓存位置 | 恢复范围 |
| --- | --- |
| IndexedDB | 数据库 `adpa-settings-v1` 的 `settings` 对象仓库保存三组设置。保留浏览器数据时，刷新或重新打开同一入口均可恢复。 |
| 标签页缓存 | `sessionStorage` 的 `adpa-settings-tab-v1` 保存本标签页的快照与待回写字段。同标签页刷新后可恢复，会话结束后失效。 |
| 页面内存 | 设置在已打开的页面中生效。刷新或关闭会丢失本次仅在内存中的修改。 |

启动和保存通过实际事务选择存储位置。IndexedDB 打开等待上限为 1.5 s，每次事务等待上限为 2 s。写事务失败时还会尝试只读事务恢复可读的设置。浏览器拒绝打开、写入或提交时，仓储携带当前设置转入下一层。下次保存或同标签刷新时重试 IndexedDB，用事务内读出的最新记录合并本标签待回写的字段。同一字段采用本标签待回写的值。连续保存按操作顺序执行。立即刷新时，页面在离开前把尚待提交且授权有效的修改暂存于可写的标签页缓存。IndexedDB 在写入设置的同一事务中记录写入页和修订号，回退副本清理受限时，已提交的修改也只会应用一次。[三级存储回归](../../analyzer/test/browser/settings-cache.mjs)

## 文件格式与失败回退

| 项目 | 处理规则 |
| --- | --- |
| 配置与布局 | 分析配置保留 `version: 1`，布局在顶层 `tabLayout`。旧文件未提供布局时沿用当前布局。导出包含固定航向 `labels` 以兼容旧读取器。 |
| 文件摘要 | 新文件另有 `profileFileVersion: 2` 及 `integrity.algorithm`、`integrity.digest`。对象键按 UTF-16 排序，数组保持顺序，排除摘要值后对规范化 JSON 的 UTF-8 字节求 SHA-512。读取先校验文件，再迁移及验证配置。调整缩进或对象键序仍可通过校验。摘要可核对内容损坏，有能力修改文件的人也能重算摘要。原生与 JavaScript 实现共享这份规范化字节，两种模式之间可直接交换文件。 |
| 旧文件与异常 | 两个校验字段都缺少时按历史配置读取并提示来源。JSON 语法错误、重复键、结构或摘要异常时载入默认分析配置及布局草稿，显示原因。只有应用后才更改生效配置。 |

新仓储缺少某组记录时，从旧 `localStorage` 的 `century-control-analysis-profile-v1`、`century-control-analysis-ui-v1` 或 `century-control-analysis-mascot-v1` 读取该组。沿用现有配置校验、布局兼容和看板娘归一化，保留有效零值与布尔假。后续修改写入当前缓存位置。[文件封装与验证](../../analyzer/common/profile-file.ts) · [v1 结构与迁移](../../analyzer/common/profile.ts) · [项目目录](sources-and-proto.md)

## 离开设置时发生什么

点击外部、右上角关闭、底部取消、按 Esc 或切换设置标签都走 `requestLeave`。有修改时，保存成功才执行原操作，取消保留草稿和阅读位置，放弃恢复已生效配置再执行原操作。确认框默认聚焦「取消」，Esc 可留在原页继续编辑。改回原值可直接离开。编辑过的高级 JSON 文本即使未勾选应用 JSON 也算修改。切换或关闭时，可从 `hasChanges` 和 `leaveFlow` 追踪。[离开状态机](../../analyzer/webui/settings/leave-flow.ts) · [高级 JSON](advanced-settings.md)

复核可分别导入旧 v1、摘要有效和摘要错误的文件，再用四种关闭方式和切页检查草稿、生效配置和焦点。[配置文件回归](../../analyzer/test/browser/data-conversion.mjs) · [离开设置回归](../../analyzer/test/browser/settings-leave.mjs) · [功能索引](README.md)
