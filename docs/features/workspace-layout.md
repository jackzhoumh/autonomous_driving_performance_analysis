# 标签布局与工作区导航

设置标签键为 `display`。工作区有十三个分析标签，初次全部可见，启动页为轨迹预览。可按拖动手柄或上移／下移按钮调整顺序，独立勾选显隐和指定启动页。页面名称由模板提供，分析配置保存稳定键，例如 `runtimeState`、`solver`。[排序与显隐控件](../../analyzer/webui/settings/tab-layout-editor.tsx) · [分析页注册](../../analyzer/webui/analysis-tabs.tsx) · [页面模板](../../analyzer/webui/settings/display.html)

## 布局、偏好和回退

`tabLayout` 包含 `tabOrder`、`hiddenTabs`、`startupTab`。导入时过滤未知键、去除重复并补入缺少的已知页。应用后写入网页设置仓储的 `appearance` 组，配置 JSON 可携带布局。当前页或启动页隐藏时，工作区选择排序后的第一个可见页。全部隐藏时显示空状态。页头语言和主题即时生效，默认中文浅色。切换语言和主题保留主选周期、坐标、叠加和图表视窗。[布局归一化](../../analyzer/common/tab-layout.ts) · [偏好保存](../../analyzer/webui/appearance.ts) · [缓存位置与恢复范围](configuration.md#当前缓存位置)

新版默认将障碍物信息放在故障列表之后。导入此前已保存的布局时在末尾补入 `obstacles`。[障碍物信息](obstacles.md)

定位位姿默认紧随轨迹预览。旧布局已有 `trajectory` 且缺少 `localizationPose` 时，就地在轨迹预览之后加入定位位姿。再次保存后可独立排序或隐藏。[定位位姿](localization-pose.md)

恢复 Century 默认配置会把布局草稿还原为内置顺序、全部可见和「轨迹预览」启动。新布局将速度序列排在航向序列后，旧布局已有顺序优先。将配置迁移到另一台电脑时，在「配置管理」导出 JSON，在新浏览器导入并点击「应用并保存」。切换主题的按钮使用图标，可悬停或聚焦查看名称。英文页头为 **Autonomous Driving Performance Analysis**，话题、字段、位号、单位和自定义信号名使用原值。

## 导航落点

- 工作区与设置按各自布局宽度响应。达到 992 CSS px 使用 184 px 左栏，更窄时使用上方标签及「更多」菜单。工作区使用浏览器可用的整行宽度，设置页的标题与操作区固定，中间表单独立滚动。横向标签可滑动，键盘在横排用左右键、在纵排用上下键，Home 和 End 到达首尾，Esc 收起「更多」。[共用标签控件](../../ui/workbench-tabs.tsx)
- 「添加录包」常驻页头，空载时在录包拖放框的说明下方也显示同名按钮。空载时向下滚动，页头和加载说明随页面移出，加载框底部和按钮停在视口顶部。分析标签栏紧接窄栏下沿，快速跳转使用同一偏移。窄栏高度随按钮实际尺寸调整，回到页首恢复完整加载框。载入后时间轴贴顶，关闭数据集后恢复空载布局。手动切页让新正文对齐固定控件下沿，切换周期保留正在阅读的位置。[工作区布局与滚动](../../analyzer/app/main.ts) · [工作区样式](../../analyzer/webui/resources/style.css)
- 「本页快速跳转」读取当前可见标题及显式条目，第一项返回顶部。正文可用宽度达到工作区 1100 px 或设置 900 px，且视口高度至少 600 px 时显示。可用 Tab 和 Enter 定位条目。「返回顶部」在工作区回到产品标题，在设置中回到当前表单开头。重复点选当前标签保留阅读位置。[页内导航](../../ui/section-navigation.ts)

复核可将启动页隐藏、刷新并检查回退，再按同一顺序跨过宽窄断点，观察吸顶、当前页和快速跳转的落点。[标签布局回归](../../analyzer/test/browser/tab-layout.mjs) · [工作区回归](../../analyzer/test/browser/workbench-layout.mjs) · [页内跳转回归](../../analyzer/test/browser/section-navigation.mjs) · [功能索引](README.md)
