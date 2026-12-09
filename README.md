# 自动驾驶性能分析

在浏览器中打开 MCAP 或 Cyber record 录包，按控制周期查看规划轨迹、控制指令和车辆反馈。录包在本机处理。

## 工程部署

- **本地使用**　下载仓库根目录的 `index.html`，用桌面 Chrome 或 Edge 打开即可离线使用。也可把这个文件放在静态服务器上，通过 HTTPS 或局域网 HTTP 访问。仓库随附的网页和设置均免密。看到「添加录包」按钮即表示工作区已就绪。[离线网页](index.html)
- **GitHub Pages**　在仓库的「Settings → Pages」中将来源设为「GitHub Actions」，推送到默认分支 `main` 后，从 `github-pages` 部署环境打开站点。[GitHub 发布工作流](.github/workflows/pages.yml)
- **GitLab Pages**　在项目中启用 Pages 并配置能运行 Ubuntu 24.04 镜像的 Linux x86-64 Runner。推送到默认分支后，从「Deploy → Pages」打开站点。自管实例使用 GitLab 17.10 或以上版本。[GitLab 流水线](.gitlab-ci.yml)
- **从源码构建**　准备 Node.js 22.x（22.15 或以上）、npm 和带 venv 的 CPython 3.12，在工程根目录运行 `npm run build`。终端分别询问网页和设置口令，直接回车表示对应入口免密。构建后打开 `dist/index.html`，两个口令都留空时也会生成根目录的 `index.html`。离线依赖、流水线口令和成品登记见[构建与发布说明](docs/BUILD.md)。

## 基本使用

1. 点击「添加录包 → 添加文件（可多选）」，选择 `.mcap`、`.record` 或数字分片（如 `.record.00000`）。也可选择「添加文件夹」或将文件拖入工作区。
2. 看到「数据加载完成」后，在时间轴上选择控制周期。也可输入录包相对时间或控制序号，按 Enter 定位。只有感知数据的录包可直接进入「障碍物信息」。
3. 打开「轨迹预览」，勾选要对照的规划期望、控制参考或控制目标轨迹。点击「导出轨迹 CSV」保存轨迹点，或点击「导出轨迹 SVG」保存当前图。

在网页中点击「帮助」可离线搜索曲线名或字段路径，例如 `station_error`。各分析页、设置项和数据转换的详细说明可从[功能设计索引](docs/features/README.md)查阅。
