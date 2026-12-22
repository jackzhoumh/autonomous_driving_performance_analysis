# 启动完整性与访问保护

可使用根目录的 `index.html`，或 `dist/` 中的 `index.html` 和 `autonomous_driving_performance_analysis.html` 打开离线网页。网页 `page` 与设置 `settings` 是两个独立授权域。打开设置依赖已解锁的网页，每个域分别判定自己的空口令或非空口令。

## Web Crypto 编译选项

| `webCrypto.enabled` | 启动、认证与摘要 | 非空口令授权 |
| --- | --- | --- |
| `true`（默认） | 按实际能力优先调用原生 `crypto.subtle`。普通局域网 HTTP 缺少此接口时，自动使用随 HTML 打包的 JavaScript 实现。 | 原生认证时优先使用 IndexedDB 加密授权。JavaScript 认证时只保存在当前页面内存中。 |
| `false` | 从首次整页自检起使用内置 JavaScript 实现。 | 在当前页面最长有效 168 小时，刷新或重开时重新输入非空口令。 |

命令行 `--with-web-crypto` / `--no-web-crypto` 优先于环境变量 `ANALYSIS_USE_WEB_CRYPTO` 和 [config/build-options.json](../../config/build-options.json)。例如，`npm run build -- --no-web-crypto` 强制采用内置实现，环境变量可设置为 0 或 1，两者均可配合 `--no-mascot`。旧文件省略选项时采用默认值。Node 构建继续使用原生密码算法生成 v2 密文。两种运行策略读取同一凭据、密钥封装、附加认证数据和分片格式。[选项解析](../../build/build-config.mjs) · [成品四种运行路径回归](../../analyzer/test/browser/web-crypto.mjs)

启动壳、工作区与 Worker 各自缓存 SHA-256、SHA-512 的能力探测结果。认证层用临时输入验证 PBKDF2、HMAC、HKDF、AES-KW 和 AES-GCM 操作链，再选择原生或 JavaScript 策略，避免跨实现传递不可导出的密钥。JavaScript 通过 @noble/hashes 和 @noble/ciphers 2.4.0 执行异步 PBKDF2 和逐字节 HMAC 比对，解密时验证 GCM 标签，网页授权到期时清理用于延迟解密的密钥和该次授权内的资源缓存。实际口令、摘要与密文的校验错误直接交由对应业务入口处理。设置缓存、日志会话与转换任务的 UUID 取自安全随机数。[密码算法适配](../../components/security/auth-crypto.ts) · [摘要与 UUID](../../components/security/crypto-platform.ts)

网页和设置各有独立的 32 字节盐。口令经 220,000 次 PBKDF2-HMAC-SHA-512 运算，随后按域校验完整的 64 字节验证值。网页口令还通过 HKDF 派生封装密钥，解封本版随机生成的业务密钥。原生模式以浏览器生成的不可导出设备密钥保护 IndexedDB 授权记录。改动一个域的口令会使新版对应域的旧授权失效。发布文件支持离线验证口令，选用口令时应考虑离线猜测。[凭据格式与密钥封装](../../components/security/format.ts) · [Web Crypto](https://www.w3.org/TR/webcrypto/) · [口令派生参考](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#pbkdf2)

## 完整性检查编译选项

`config/build-options.json` 的 `integrity.checks` 是允许加载的页面结构列表。默认选中 `full`、`feishu`、`kdocs`，旧配置省略 `integrity` 或缺少配置文件时同样启用三项。可选七种非空组合。每项独立放行，两种预览通过后沿用对应的黄色警告。[默认配置](../../config/build-options.json)

| 配置入口 | 示例 | 生效范围 |
| --- | --- | --- |
| 命令行 | `npm run build -- --integrity-checks=full,kdocs` | 本次构建只允许原始页面及金山预览。也支持选项和值分开书写。 |
| 环境变量 | `ANALYSIS_INTEGRITY_CHECKS=feishu,kdocs npm run build` | 命令行未指定检查集合时生效。 |
| 构建配置 | `"integrity": {"checks": ["full"]}` | 命令行和环境变量均未指定时生效。 |

选中一项即允许其独立校验。关闭某项后，对应外壳即使具有本次发布的正确摘要，也会在整页摘要运算、XZ 解压和授权前停止。构建器按固定顺序整理集合，拒绝空列表、未知键、重复键及重复的命令行选项。实际启用项与来源写入构建输出。Web Crypto 后端和看板娘可分别选择。[选项解析](../../build/build-config.mjs)

发布继续生成并复核完整的 v4 三摘要槽。编译器把放行条件写入启动脚本，脚本与同次构建的正文一起参加 SHA-512 校验。`entry/integrity` 的缓存键包含规范化后的选项集合。可用 `npm run build:target -- entry/integrity --integrity-checks=kdocs` 独立构建启动入口。[编译注入](../../build/release-assets.mjs) · [独立目标](../../build/targets.mjs)

## 三种启动检查

同一份 HTML 在三种结构中分别校验。每次发布按最终加密内容生成一组带版本的 SHA-512 摘要。浏览器在解压认证代码前，同步取得启动时的密文和完整 DOM 快照。摘要槽暂时规范为 `v4:::`，只计算一次整页 SHA-512，按已启用的文档结构与对应的摘要放行。校验也检查标准 HTML doctype 和文档边界。[构建与发布前复算](../../build/release-shell.mjs) · [启动校验](../../analyzer/app/integrity.ts)

| 检查 | 本次发布登记的结构 | 独立通过后的行为 |
| --- | --- | --- |
| 完整检查 | 原始初始 DOM 及原 CSP | 进入网页授权，运行日志按 INFO 记录结果。 |
| 飞书内嵌网页检查 | 实测替代 CSP、权限脚本与 head 样式位于字符集声明前，打印样式位于 head 与 body 之间。宿主 CSP 元素按属性名排序，其全部属性值、脚本、样式与节点顺序参与校验。 | 自动继续。开启启动诊断时提示当前使用飞书 CSP，复制和打印由飞书管理。 |
| 金山文档小程序检查 | 原 CSP 所在的第二个 head 子节点换为采样中的固定注释，其余 DOM 参与完整校验。 | 自动继续。开启启动诊断时提示原 CSP 标签已移除。 |

两个预览通过校验时，各发出一次控制台警告。日志组件可用时将预览结果记为 WARNING。摘要槽损坏、未知结构、有效结构与对应摘要不符，均在解压前关闭启动入口。飞书节点从同一快照提取，先核验四个节点的 SHA-512，再用包含固定指纹与两个位置标记的表示核验整页。仅本地回放使用仓外授权样本 `FEISHU_TEST_CAPTURE`。可用 `npm run test:preview -- --browser webkit --executable <WebKit路径> --record <MCAP路径>` 重放采样并对照真实录包。提供 `--locked <另一次双口令构建的HTML>` 和对应的两个测试口令环境变量可核对独立授权及跨版摘要。另传入同一组测试口令构建的 `--software <强制JavaScript构建的HTML>`，可在缺少 WebAssembly 时复验两种预览。对单份产物运行 `npm run test:preview -- --release <HTML路径> --integrity-checks=full,kdocs`，会逐项回放三个外壳，核对已启用项能开工作区、被改写后遭拒，以及关闭项在解压前遭拒。[宿主指纹](../../components/security/feishu.ts) · [成品回放](../../analyzer/test/browser/preview-shells.mjs)

每次加载先用已知 XZ/CRC32 数据选择启动解压器。WebAssembly 缺失或拒绝实例化时使用随 HTML 归档的 JavaScript 解码器。业务解密、CRC32 和输出长度异常终止相应载荷的加载。宿主拒绝录包或转换 Worker 时，操作显示具体提示并结束等待，仍可打开设置。Worker 启动后报告原因未知的读写错误时，会用自身创建的单字节 Blob 复核。该读取也失败时提示当前环境限制本地文件读取，读取成功则保留本次操作原有的错误。[XZ 解码](../../components/security/xz.ts) · [解码器来源与重建](../../third_party/xz-decompress/README.md)

## 启动诊断的显示设置

「设置 → 高级配置 → 启动诊断与预览提示」可选「使用构建默认值」「显示」或「隐藏」。应用并保存后，当前工作区的预览条立即更新，下次打开或刷新时按此设置显示启动阶段。选择「使用构建默认值」会清除浏览器覆盖。此偏好与语言、主题一同保存，可在配置管理查看当前存储位置及保留范围。[设置缓存](configuration.md#当前缓存位置)

构建配置 `startupDiagnostics.enabled` 的默认值为 `false`。命令行 `--with-startup-diagnostics` 和 `--no-startup-diagnostics` 优先于环境变量 `ANALYSIS_STARTUP_DIAGNOSTICS=1|0`，环境变量优先于构建配置文件。用户保存的显式选择优先于成品的构建默认值。[构建选项解析](../../build/build-config.mjs)

## 启动进度与故障处理

静态页面始终提供「正在打开网页…」和可展开的「无法打开？」。待校验 DOM 快照完成后，启动壳并行计算整页摘要和只读外观偏好。启用诊断时，从当前执行的阶段开始显示详情。飞书或金山通过独立校验后，对应提示可在启动区、解锁表单或工作区页首显示。[状态显示](../../analyzer/app/startup-status.ts) · [中英文提示](../../base/i18n/startup.ts)

| 所见阶段 | 当前操作及下一步 |
| --- | --- |
| 正在打开网页… | 脚本启动前显示这条通用提示。即使宿主阻止运行脚本，也可展开「无法打开？」。若一直停在这里，请下载后用系统浏览器打开。 |
| 1/5 校验页面 | 同步捕获完整 DOM 与同一时刻的密文，再计算一次整页 SHA-512。快照规范化摘要槽和「无法打开？」的原生展开状态，等待提示与帮助正文均参与校验。 |
| 2/5 加载认证入口 | 当前结构匹配对应摘要后才处理发布包、解压认证代码并等待启动确认。可区分数据格式无效、认证资源读取或解压失败、认证组件未启动。 |
| 3/5 检查网页授权 | 恢复外观、初始化认证并检查现有授权。需要输入时直接出现口令框，开启诊断时显示阶段说明，输错可重试。设置使用自身的授权。 |
| 4/5 解密并解压分析资源 | 网页凭据验证成功后解封内容密钥，验证并解压启动所需的工作区和日志资源。AES-GCM 认证、XZ CRC32、长度或业务包解析失败会停止启动。 |
| 5/5 初始化工作区 | 恢复分析配置、执行工作区入口。工作区就绪且「添加录包」可用后收起启动状态。此阶段若网页授权到期，回到口令表单，过期任务的结果不能打开工作区或覆盖新的提示。 |

启动器根据文档当前状态立即开始或只监听一次 `DOMContentLoaded`。出现启动故障时，页面先显示可读错误，早期错误以双语显示，随后仅按已保存的界面语言更新。未知结构或未启用的入口、摘要记录无效、摘要不一致和无法计算摘要均在解压认证资源前停止。已经匹配整页摘要时，错误显示发生故障的授权、资源或工作区阶段。阶段编号表示正在执行的操作，录包和转换 Worker 的能力在实际使用时检查。[启动入口](../../analyzer/app/integrity.ts) · [授权与工作区交接](../../analyzer/app/gate.ts) · [成品阶段回归](../../analyzer/test/browser/startup.mjs)

默认启用 `full`、优先使用原生密码学且网页免密的正式构建可运行 `npm run test:startup -- chromium` 或 `npm run test:startup -- webkit`。提供 `--diagnostics-release <开启诊断的临时HTML>` 可对照构建默认值和浏览器显式覆盖。专项在真实摘要、解压、凭据派生、解密和配置恢复处设置可释放的等待，并用独立口令测试成品核对输入和授权恢复。其他放行组合及强制 JavaScript 构建可从 `test:preview` 验证。

## 启动与设置授权

| 阶段 | 输入与行为 | 实现 |
| --- | --- | --- |
| 整页自检 | 启动壳按本次编译启用的结构和对应的整页 SHA-512 独立判断，任意一项通过后装入认证代码。成品文件的完整字节摘要另见验收记录。 | [完整性引导](../../analyzer/app/integrity.ts) |
| 网页解锁 | 读取本次发布的域凭据。标记免密时仍核对空字符串的验证值，免密域可直接进入。网页域验证通过后认证解密 AES-GCM 业务载荷，使用内嵌 XZ 解码器还原工作区。分析与转换 Worker、渲染器和二进制资源在对应功能首次使用时分别验证并展开。 | [认证入口](../../analyzer/app/gate.ts) · [业务载荷格式](../../components/security/release-payload.ts) |
| 设置解锁 | 菜单和信号快捷入口共用设置域，验证后打开对应页面。配置候选准备完成后复核授权，再提交数据和草稿。 | [作用域接口](../../components/security/access.ts) · [设置提交](../../analyzer/webui/settings/settings.ts) |
| 固定期限 | 非空口令的授权从签发起最多 168 小时。作用域、凭据、截止时间与当前时钟共同参与校验。原生认证且存储可用时在 IndexedDB 保存加密授权记录。JavaScript 认证或存储受限时使用当前页面内存，刷新或重开后重新输入非空口令。 | [授权记录与校验](../../components/security/grants.ts) |

解锁页恢复外观偏好，网页授权后将同一设置仓储传给工作区，再恢复分析配置和当前构建支持的看板娘设置。仅可使用页面内存时，首次解锁时选定的语言也会带入工作区。设置提交在事务中复核授权，到期时撤销尚未提交的写入。完整性错误立即显示，需要时在外观偏好读出后更新语言。[工作区启动](../../analyzer/app/workspace-entry.ts) · [设置缓存](configuration.md#当前缓存位置)

看板娘模型库的写入受设置授权约束。读取已选角色走网页域，解析中的导入与尚未提交的模型事务在网页或设置到期时取消。重新认证可重试导入。[模型库事务](../../components/mascot/model-store.ts) · [口令成品回归](../../analyzer/test/browser/mascot.mjs)

## 到期与复核

离线有效期按本机时钟计算，检测到时钟回拨时要求重新认证。网页到期会暂停受保护工作，进行中的导出可被取消。重新认证后恢复当前录包、周期和视图，设置域保留未提交草稿。`SsoUnlockProvider` 是源码预留的企业解锁接口，接收应用及发布包标识，返回主体、认证及到期时间和限本版使用的内容密钥。其预留用途是经 HTTPS 使用 OIDC 授权码和 PKCE，由获分配本应用的账号领取解密材料。设置域继续单独验证。免密与需口令两种发布均可走对应入口验证。[接口定义](../../components/security/access.ts) · [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1) · [解锁表单](../../analyzer/app/access-form.tsx) · [凭据与期限用例](../../components/security/security.test.ts) · [授权回归](../../analyzer/test/browser/access-check.mjs) · [免密入口回归](../../analyzer/test/browser/direct-entry.mjs) · [成品摘要](../VALIDATION.md#交付文件) · [功能索引](README.md)
