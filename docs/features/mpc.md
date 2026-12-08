# MPC分析

页末航向图的图例列出当前冻结周期、录包／快照字段或离线参考与状态列，随复算结果和显示坐标刷新。[曲线来源与交互](chart-interaction.md)

工作区标签键为 `solver`。选中控制周期就能查看该条消息的求解状态、尝试次数、准备／反馈返回码、QP 工作集重算次数（NWSR）、KKT、目标函数和可用轨迹。只有点「重新计算」才运行离线实验。面板用文件及物理消息 ID 固定读包和复算对象，切换周期后忽略旧请求结果。[页面 MpcAnalysisPanel](../../analyzer/webui/pages/mpc/analysis-panel.ts) · [实录解析 readRecordedMpc](../../components/analysis/mpc/recorded.ts) · [页面模板](../../analyzer/webui/pages/mpc/page.html)

## 录包、输入与求解

| 环节 | 优先依据与边界 |
| --- | --- |
| 实录诊断与分项 | 保留 `solver_status` 的可用字段，包括失败和有效零。生产调试输出的目标函数及 KKT 达 100 时标注可能已限幅。分项优先用同周期 `Dy/DyN`，或用快照状态、控制、几何和参考恢复残差。阶段逐节点取 W，终端单独取 WN。缺失某项证据时仍保留实录总值。 |
| 冻结输入 | 内置四轮转向模型有 7 个状态、3 个控制量、30 个 0.1 s 区间。优先使用网格和维度合法的完整快照，包括 `x0`、`od`、`y/yN`、`W/WN` 和上下界。快照不足时，按同周期结构化初值、首节点 Q/R 与可重建参考组装，并标明来源。 |
| 参数与迭代 | 表单与 JSON 编辑同一份覆盖。空项继承，权重 0 有效。同文件换周期保留手改项，换文件或恢复录包参数时清空。四种四轮模型实验共用零控制前向积分初值。页面运行 acados，已登记参考后端的模型可勾选「同时计算 ACADO 对照」，用相同输入追加一次参考计算。 |

追某个节点时，分别看其原始快照行、重建后的输入和该轮状态。在线尝试次数、QP 的 NWSR 和离线非线性迭代计数各有不同来源。双后端对照比较登记网格上各状态、首节点控制量及目标函数。只有各项证据和限值完整且均在限值内才能判定通过，缺少登记值时仍能查看差异。[快照解析](../../components/analysis/mpc/acado-snapshot.ts) · [求解 solveSnapshot](../../components/analysis/mpc/solver.ts) · [模型控件](../../analyzer/webui/pages/mpc/model-controls.tsx) · [模型登记与限值](../../components/analysis/mpc/model-contract.ts)

选择其他登记模型时，表单按该模型的状态和时间网格生成初值与逐节点输入。优先读模型的录包映射，缺少逐节点输入时显示手动实验提示，参考默认零、权重默认一。求解后端采用策略模式，对照复用同一份输入，但会增加一次求解。[登记模型执行](../../components/analysis/mpc/registered-solver.ts)

结构化字段回退使用当前周期经核验的完整参考。规划的消费关系、来源或匹配时基不足时，缺少依据的参考不进入复算。完整 ACADO 快照仍可用于原始参考实验。[参考重建](trajectory-preview.md) · [求解器输入](../../components/analysis/mpc/solver.ts)

## 差值与导出

每轮可看分项和相邻复算轮次的有符号差。跨来源的“复算减录包”在末轮按项核对周期、求解有效性、参考、权重和相关模型输入。目标口径不同、未核实或实录总值限幅时，相关位置显示原因。只有整套目标可比时才给总代价差。切换表格轮次不改变页末最终航向曲线。[可比性 compareMpc](../../components/analysis/mpc/comparison.ts) · [轮次表](../../analyzer/webui/pages/mpc/cost-panel.ts)

未复算也可导出录包 JSON。复算后 JSON 包含实际输入、覆盖项、迭代轨迹和比较依据，SVG 导出当前航向视窗。页末曲线在地图中统一为规划发布方向，在自车中统一为主选车头方向，切换时使用已有复算结果。JSON 的 `headingDisplay` 单独给出帧、原点和显示值，原始状态、输入和代价仍按模型的数据约定保存。复核从有效零 NWSR、终端权重与阶段不同、缺快照、修改单个权重这几种场景入手。[实录与可比性用例](../../components/analysis/mpc/mpc-recorded.test.ts) · [分项数值用例](../../components/analysis/mpc/mpc-cost.test.ts) · [MPC 页回归](../../analyzer/test/browser/mpc-cost.mjs) · [功能索引](README.md)
