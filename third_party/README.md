# 第三方源码与工具链

每个库使用一个目录和一个工程锁定版本。版本与修订记录在 `source.json`、归档文件名和构建目标 ID 中。先从源码索引找到构建目标，再查看对应目录的 README、许可、`source.json` 和 `build.json`。随页面交付的 npm 包和原生组件按实际构建产物登记。[源码索引](catalog.json) · [Chromium 第三方库要求](https://chromium.googlesource.com/chromium/src/+/main/docs/adding_to_third_party.md)

| 文件或目录 | 用途 |
| --- | --- |
| 库目录根部的源码压缩包 | 小于 90 MiB 的上游原始归档或已核验的源码快照。`source.json` 登记路径与摘要。 |
| `src/` | 首次构建按目标展开的源码缓存。 |
| `source.json` | 上游地址、修订、来源包摘要、子模块或发布文件覆盖依据。 |
| `build.json` | 构建入口、实际构建方法和展开树的 SHA-256。 |
| `distfiles/` | 从锁定来源、外置离线包或本地缓存准备的发行件。 |
| `manifest.json` | 主工程的包版本、相对路径、上游和完整性摘要。 |
| `requirements*.lock` | 三种宿主的 CPython 验收库及其 SHA-256。 |

`upstream` 表示取得上游源树或源分发包。`project-pinned-source` 表示项目快照，或基于可核对来源和发布文件恢复的源树。`published-distribution` 表示目前只能核对发行包。逐库状态另记录是否实际独立构建，审查结论由独立审查人按受控条款确认。[本次覆盖](../artifacts/refactor/source-build-coverage.json) · [验收记录](../docs/VALIDATION.md#工程架构重构验收)

用 `npm run vendor:outdated` 联网核对最新版本。运行 `npm run vendor:verify` 校验已准备的本地制品，使用 `npm run build:target -- --list` 查看可选目标。达到 90 MiB 的归档登记为 `downloadOnly`，按目标准备到 `out/vendor-cache/`。缓存缺失时优先访问锁定的 HTTPS 来源，下载失败时可使用离线包中的同摘要条目。显式离线时只用本地缓存和离线包。源码树与登记摘要冲突时保留原目录并报告失败。


Vercel OIDC、CLI Config 和 CLI Exec 使用公开源码快照及经过 SHA-512 校验的 npm 发行文件。CLI Exec 改用 execa 10 的命名导出和取消参数，javascript-obfuscator 改用 Inversify 8 的同步接口。两个兼容包都可从登记的原始发行件[重新打包](../tools/vendor/repack-compat.py)。各库的 source.json 列出源码修订和发行文件，尚未验证仅从公开源码独立重建这些发行件。Python zstandard 包与 C/C++ Zstandard 源码使用各自的包身份。[OIDC](vercel-oidc/README.md) · [CLI Config](vercel-cli-config/README.md) · [CLI Exec](vercel-cli-exec/README.md) · [Python zstandard](python-zstandard/README.md)
