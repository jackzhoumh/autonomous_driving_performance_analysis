# 自动驾驶性能分析

在浏览器中打开 MCAP 或 Cyber record 录包，按控制周期查看规划轨迹、控制指令和车辆反馈。录包在本机处理。

## 工程部署

- **本地使用**　下载仓库根目录的 `index.html`，用桌面 Chrome 或 Edge 打开即可离线使用。也可把这个文件放在静态服务器上，通过 HTTPS 或局域网 HTTP 访问。仓库随附的网页和设置均免密。看到「添加录包」按钮即表示工作区已就绪。[离线网页](index.html)
- **GitHub Pages**　在仓库的「Settings → Pages」中将来源设为「GitHub Actions」，推送到默认分支 `main` 后，从 `github-pages` 部署环境打开站点。[GitHub 发布工作流](.github/workflows/pages.yml)
- **GitLab Pages**　在项目中启用 Pages 并配置能运行 Ubuntu 24.04 镜像的 Linux x86-64 Runner。推送到默认分支后，从「Deploy → Pages」打开站点。自管实例使用 GitLab 17.10 或以上版本。[GitLab 流水线](.gitlab-ci.yml)
- **从源码构建**　准备 Node.js 22.x（22.15 或以上）、npm 和带 venv 的 CPython 3.12。按[运行环境说明](docs/features/mascot.md)准备 Core 后，在工程根目录运行 `npm run build`。本地默认编入看板娘功能，打开 `dist/index.html` 或内容相同的 `dist/autonomous_driving_performance_analysis.html`。根目录首页保留公开版。GitHub Actions 和 GitLab CI 默认关闭 Live2D。运行 `npm run build:no-mascot` 会把两份 `dist/` 网页替换为公开版，双免密时也更新根首页。详见[构建与发布说明](docs/BUILD.md)。

## 基本使用

1. 点击「添加录包 → 添加文件（可多选）」，选择 `.mcap`、`.record` 或数字分片（如 `.record.00000`）。也可选择「添加文件夹」或将文件拖入工作区。
2. 看到「数据加载完成」后，在主时间轴选择帧。默认按控制周期浏览，也可切换「信号来源」，再按录包相对时间或来源序号定位。定位数据可在「定位位姿」查看，感知数据可在「障碍物信息」查看。
3. 打开「轨迹预览」，勾选要对照的规划期望、控制参考或控制目标轨迹。点击「导出轨迹 CSV」保存轨迹点，或点击「导出轨迹 SVG」保存当前图。

在网页中点击「帮助」可离线搜索曲线名或字段路径，例如 `station_error`。各分析页、设置项和数据转换的详细说明可从[功能设计索引](docs/features/README.md)查阅。

## 许可证

本项目自研代码采用 [Apache License 2.0](LICENSE)。第三方代码、派生文件、字体、模型、SDK 和素材保留其原有版权和许可。具体适用范围、来源与分发说明见[第三方许可声明](THIRD_PARTY_NOTICES.md)。

默认首页和 Pages 不包含 Live2D 运行时或示例角色。使用自备官方 SDK 的个人本地版可保留看板娘功能，参见[本地构建与角色导入](docs/features/mascot.md)。
