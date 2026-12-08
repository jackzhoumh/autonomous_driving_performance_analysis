# 离线分析工具的审查证据

预期用途是从本地录包重建和分析已有规控行为。核对以同一输入录包、同一消费记录、相同字段映射与配置为前提。每项证据的适用版本取自验收记录。组织管理、受控标准的逐条覆盖和独立批准由项目方补入外审矩阵。[标准及原始链接](../../tools/review/standards.json)

| 风险及影响 | 实现控制 | 复核证据 |
| --- | --- | --- |
| 将同序号不同来源的规划帧归给错误的控制周期，导致错误归因 | 同时核对消费序号、归一化时间及内容冲突，按物理消息位置区分记录 | [消息索引](../../components/recording/message-index.ts) · [实包逐字段对照](../../artifacts/refactor/record-equivalence.json) |
| 区间边界、缺失值或有效零的处理发生变化，使误差和统计结果失真 | 统计、速度积分、轨迹重建和单位映射使用冻结输入与原容差 | [速度组件单测](../../components/analysis/speed/speed.test.ts) · [实包回归](../../analyzer/test/integration/records.ts) |
| 状态跳转或 AEB 段内等级变化遗漏，影响事件定位 | 验证物理来源、连续性、首次消费和段尾同帧合并 | [AEB 与重规划](../../components/recording/replans.test.ts) · [时间轴成品回归](../../analyzer/test/browser/replan-timeline.mjs) |
| 发布或 UI 重组破坏权限边界、默认配置或图表口径 | 六个入口复用发布编译器，授权、导出和过期检查在受保护入口执行 | [授权与过期](../../analyzer/test/browser/access-check.mjs) · [新旧发布页面对照](../../artifacts/refactor/browser-equivalence.json) |
| 选错描述符或误删路由历史，使后续分析缺少原始消息 | 在同一分片逐条核验同级候选，分别判断每个原话题，空频道按同类型证据复用。最终采用的版本与依据同时记录到输出、界面和日志 | [协议边界](../../components/conversion/payload-validation.test.ts) · [跨格式与失败边界](../../components/conversion/conversion.test.ts) · [独立读取器](../../analyzer/test/integration/verify-conversion.py) |
| 依赖或工具链被替换，静态检查覆盖失实 | 锁定分发物、源码树、原生编译输入和导出摘要，记录不能追溯的嵌入库 | [离线安装清单](../../third_party/manifest.json) · [源码目录](../../third_party/catalog.json) · [嵌入库](../../buildtools/embedded-libraries.json) |

上述用例提供工程控制证据。按条款作出的结论还须引用授权版本、适用性判断、复核人和实际运行报告。对于会改变用户可见行为的整改，单独记录风险、方案和对照基线。
