# 功能设计索引

按界面名称、标签键或问题关键词打开对应的一份 Markdown。每份设计给出用户入口、数据来源、判断规则、实现位置和对应的测试。设置中的标签键只标识设置页面，分析页的键还用于 v1 配置中的 `tabLayout`。

## 分析页面

| 界面名称 | v1 标签键 | 分析问题 | 设计文档 |
| --- | --- | --- | --- |
| 轨迹预览 | `trajectory` | 双位姿与放大图、完整规划、叠加周期、位置一致性 RMS | [轨迹预览](trajectory-preview.md) |
| 定位位姿 | `localizationPose` | 外发 X/Y/Z、Yaw/Pitch/Roll、底盘四轮转向、定位速度与角速度递推、向后时窗 | [定位位姿](localization-pose.md) |
| 轨迹序列 | `trajectorySequence` | XY 平面、X/Y 随时间、定位实录车身航向、CiLQR 初值与坐标积分 | [轨迹序列](trajectory-sequence.md) |
| 航向序列 | `heading` | 定位实录与预测车身航向对比、轨迹与道路航向、地图导入、路由回退和角度插值 | [航向序列](heading-sequence.md) |
| 速度序列 | `speed` | 带符号车速、倒挡、加加速度、匹配点积分 | [速度序列](speed-sequence.md) |
| 控制误差 | `controlErrors` | 13 项误差、最终指令与 MPC 候选、四单位总览、角速率、直方图与累计分布、SVG 报告 | [控制误差](control-errors.md) |
| 故障列表 | `faults` | 归并项与原始字段、故障位、信息槽位、全包故障与阻断统计、时刻跳转、全包导出 | [故障列表](faults.md) |
| 障碍物信息 | `obstacles` | 感知帧、采样对时、障碍物 ID、七类检查、预测线、证据及配图报告 | [障碍物信息](obstacles.md) |
| 统计分析 | `statistics` | 预测域偏差、执行误差、相邻规划更新、P95、单物理控制流频谱 | [统计分析](statistics.md) |
| 运行状态 | `runtimeState` | UML、JSON 与 Mermaid 文件示例、条件证据、同源时刻跳转 | [运行状态](runtime-state.md) · [文件示例](runtime-state.md#状态机文件与示例) |
| 运行耗时 | `timing` | 组件时延、阶段耗时、聚合报告、加权均值 | [运行耗时](timing.md) |
| CiLQR分析 | `cilqrCost` | 规划优化器帧、实际尝试轮次、保留代价 | [CiLQR分析](cilqr.md) |
| MPC分析 | `solver` | 冻结控制周期、ACADO 快照、权重覆盖、acados 复算、代价差与双后端限值 | [MPC分析](mpc.md) · [差值与导出](mpc.md#差值与导出) |

## 设置页面

| 界面名称 | 设置键 | 分析问题 | 设计文档 |
| --- | --- | --- | --- |
| 配置管理 | `profile` | 设置缓存位置、IndexedDB、标签页缓存、页面内存、v1 导入导出、SHA-512、保存与放弃 | [配置管理与设置草稿](configuration.md) |
| 消息源与时间关联 | `sources` | 话题与类型、有效期、项目 Proto、目录授权 | [消息源与项目 Proto](sources-and-proto.md) |
| 信号映射 | `signals` | 逻辑绑定、字段树、单位、坐标系、样本原始值 | [信号映射](signal-mapping.md) |
| 标签页显示 | `display` | 启动页、标签排序与显隐、快速跳转、语言和主题 | [标签布局与工作区导航](workspace-layout.md) |
| 看板娘 | `mascot` | 本地版 Live2D 首帧截图与动态预览、顺序与随机轮播、按角色等比例缩放画布、整窗拖放与多选 ZIP、文件夹混合导入、刷新同步、拖拽与释放 | [网页 Live2D 看板娘](mascot.md) · [模型预览](mascot.md#模型详情与动态预览) · [轮播](mascot.md#多角色轮播) · [画布尺寸](mascot.md#每个角色的画布尺寸) · [模型导入](mascot.md#模型导入容量与超限处理) · [记住文件夹](mascot.md#记住文件夹与刷新同步) |
| 高级配置 | `advanced` | JSON 草稿、三个积分起点、悬停延迟、旧配置迁移 | [高级配置](advanced-settings.md) |
| 日志 | `logs` | 操作耗时、显示等级、glog、压缩会话、日志浮窗 | [运行日志](runtime-logs.md) |
| 第三方组件与许可 | `licenses` | 实际打包依赖、同名多版本、许可原文 | [第三方组件与许可](third-party-licenses.md) |

## 共用功能

[工作区布局、来源定位、曲线搜索、双图对比与 A/B 测量](workbench.md)

| 从哪里或从什么现象查起 | 设计文档 |
| --- | --- |
| 悬停与长按、功能说明、逐信号检索、离线帮助按钮与焦点返回 | [功能说明与离线帮助](help.md) |
| 打开或拖入 record/MCAP、文件索引、重复控制序号、控制实际消费了哪一帧、缺失或过期 | [录包读取与周期关联](recording-session.md) |
| 信号来源、帧滑块、回车定位、AEB 升降级、重规划段、来源帧与控制帧、加载标识 | [主时间轴与事件时刻](timeline-events.md) |
| 双位姿、节点读数、信号固定排序、多来源同时展开、单行收起和跨图对时、关键点、缩放、全屏及 SVG | [曲线交互与导出](chart-interaction.md) |
| record/MCAP 转换、文件夹和分片、描述符恢复、跳过话题、ZIP | [本地数据转换](data-conversion.md) |
| 离线 HTML 启动、Web Crypto 编译开关、完整性检查编译选项 `integrity.checks`、局域网 HTTP、完整检查、飞书内嵌网页、金山文档小程序、腾讯文档原始附件、0/5～5/5 启动阶段、网页与设置分别解锁、授权到期与恢复 | [启动完整性与访问保护](access.md) |

例如，排查“控制参考速度少了一个点”，先在速度序列页查看该节点的取值顺序。若对应规划帧缺失，再查录包读取与周期关联。若 CSV 有值而图上难以看见，再查曲线交互与导出。

上述页面描述当前源码的设计。要引用某次实测结果，可在验收记录中按功能名称和成品摘要定位。工程目录、构建命令和发布流程见对应指南。[工程约束](../AGENTS.md) · [工程架构](../ARCHITECTURE.md) · [构建与发布](../BUILD.md) · [验收记录](../VALIDATION.md)
