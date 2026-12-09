# 高级配置

设置标签键为 `advanced`。本页设置启动诊断、三个独立的积分起点和共用算法提示延迟，还可将表单更新到高级 JSON 或选择以 JSON 为本次应用的输入。[设置面板](../../analyzer/webui/settings/advanced.html) · [表单与 JSON 草稿](../../analyzer/webui/settings/settings.ts)

「启动诊断与预览提示」选择启动阶段和飞书、金山预览提示的可见性。应用并保存后，预览提示随当前页面更新，启动阶段在刷新或下次打开时生效。选择「使用构建默认值」可撤销浏览器的覆盖。该值属于当前浏览器的外观偏好。[启动诊断的显示设置](access.md#启动诊断的显示设置)

## 积分起点与提示

| v1 配置键 | 作用范围 |
| --- | --- |
| `defaults.trajectoryIntegrationAnchor` | 轨迹序列的规划积分坐标。 |
| `defaults.headingIntegrationAnchor` | 航向序列的规划积分车身、轨迹两条曲线。 |
| `defaults.speedIntegrationAnchor` | 速度序列的规划积分车速。 |
| `defaults.tooltipDelaySec` | 全站悬停与触屏长按共用阈值，默认 1.0 s，严格超过才显示。竖向滑块以 0.1 s 步进，数值框兼容已有合法值。0 s 时即时显示，触屏超过 1.0 s 抑制本次点击。键盘聚焦直接显示。 |

三个起点按规划起始点 `planning`、时间匹配点 `time`、位置匹配点 `position` 排列，默认均为 `planning`。旧配置逐项补缺。积分卡片内的选择经授权即时保存，高级配置的选择在「应用并保存」时写入。卡片和设置都采用紧凑下拉框，标签和选框间隔 12 px。卡片中切换起点会立即重绘，保留当前周期、曲线勾选和缩放。两处共用网页设置仓储的 `profile` 记录，可在配置管理查看当前保存位置。提示延迟优先取新字段。迁移旧 `trajectoryHelpDelaySec` 时，原默认 0.5 s 更新为 1 s，其他有效值沿用。[配置迁移](../../analyzer/common/profile.ts) · [卡片帮助与选择](../../analyzer/webui/pages/heading/planning-heading-help.ts)

## 高级 JSON 的生效边界

「将表单更新到 JSON」重新生成可编辑的配置和标签布局。手填 JSON 只有勾选「应用时使用此 JSON 内容」并保存后才生效。已编辑但未勾选时，离开会提示，保存会定位该选项。读取时校验来源角色、单位、默认预测域参数、积分起点等。固定的八条航向曲线名称由内置词条恢复。额外计时信号放在 `timingSignals`，物理说明可在 `dictionaries.physical` 用来源、字段和位号覆盖。[v1 校验](../../analyzer/common/profile.ts) · [配置文件与未保存提示](configuration.md)

复核可只改变一种起点，检查另两页保留原选择，再以延迟 0、已编辑但未勾选的 JSON 检查提示与草稿。[起点兼容用例](../../components/analysis/trajectory/integration-start.test.ts) · [延迟迁移用例](../../analyzer/session/core.test.ts) · [设置离开回归](../../analyzer/test/browser/settings-leave.mjs) · [功能索引](README.md)
