# 消息源与项目 Proto

设置标签键为 `sources`。一个逻辑来源角色描述哪些频道属于控制、规划、AEB、底盘等，以及如何从这些消息中取时间和序号。项目 Proto 目录为分析会话补充可解码字段。入口在「设置 → 消息源与时间关联」。[设置面板](../../analyzer/webui/settings/sources.html) · [默认角色与字段](../../analyzer/common/profile.ts)

## 话题、角色和有效期

`sources[role]` 含 `topics`、`type`、`timestamp`、`sequence`、`timeUnit` 和 `maxAge`。表格的角色列至少容纳五个等宽字母，完整名称最多两行，窄屏可横向滚动。话题列表有值时按话题匹配，列表为空时按消息类型匹配。AEB 还须满足结果消息类型。消息头可按 s、ms、ns 解释，`maxAge` 以秒计。默认控制、底盘及定位为 0.2 s，规划与 AEB 为 0.5 s。实际消费头与仅按时间关联采用各自的判定规则。[角色识别](../../analyzer/session/engine.ts) · [周期关联与时钟](recording-session.md)

感知和预测来源用于障碍物页。预测按感知采样时刻唯一配对，定位可用双侧插值。控制周期的录包／采样上下文选择独立于该配对。[障碍物信息](obstacles.md)

## 从目录到有效描述符

1. 初次未选择目录时使用录包定义。打开录包时检查已选只读目录的权限。支持的浏览器在 IndexedDB 记忆目录句柄。使用普通文件夹选择控件时，本页保存所选文件清单，目录内容变动需要重选。失去权限时使用录包定义，设置页可重新授权。[目录管理 ProtoDirectory](../../analyzer/webui/settings/proto-directory.ts)
2. 扫描 `.proto`，按完整消息类型找声明，编译所需文件的依赖闭包。存在录包定义时保留其既有字段及保留号，只补入编号、名称、类型及容器兼容的字段。没有可用录包定义时才采用唯一匹配的项目类型。重复声明、依赖缺失和冲突保留具体原因。[项目目录与合并 resolveProjectSchema](../../components/recording/proto-project.ts) · [离线编译桥接](../../components/recording/project-compiler.ts)
3. 通道有效定义供解码、索引投影和信号字段树共用。定义能解释一个字段，具体消息是否记录该字段还要核对原始值。应用目录变更时准备候选索引，成功后恢复已选周期，失败或取消时保留原数据。[分析 Worker](../../analyzer/workers/analysis/worker.ts) · [信号映射](signal-mapping.md)

复核可选同一个兼容新增字段、一个编号冲突字段，再撤销目录权限，依次查看通道定义来源、预览值和选中周期。[描述符用例](../../components/recording/proto-project.test.ts) · [目录授权与刷新回归](../../analyzer/test/browser/browser-proto.mjs) · [功能索引](README.md)
