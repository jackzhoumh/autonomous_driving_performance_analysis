# Ant Design 离线录包清单模板

在浏览器中打开本目录的 `index.html`。模板用六条示例数据演示格式筛选、搜索、详情抽屉及筛选结果 JSON 下载，支持中英文和明暗主题。[离线模板](index.html)

## 更换数据

复制成品 HTML，用文本编辑器修改开头 `id="recordings"` 的 JSON，保存后刷新即可。用相对文件路径 `file` 区分每一行。`duration_s` 的单位是秒，`null` 显示「未记录」，`0` 显示为零。

## 修改页面

在 React 源码的 `labels` 中改文案，在 `Catalog` 的 `columns` 中改表格列。在工程根目录执行 `node build/antd-template.mjs`，即可用锁定的本地依赖重新生成示例。构建会从 HTML 母版读取数据与样式。[React 源码](workbench.tsx) · [HTML 母版](template.html) · [Ant Design 组件目录](https://ant.design/components/overview/)
