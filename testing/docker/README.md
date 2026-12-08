# 离线跨平台编译验证

Linux x86-64 上的 Docker 容器可编译 Linux x86-64、Windows x86-64 和 macOS ARM64 目标。报告分别保存宿主内核、目标架构、编译器、文件头和产物摘要。容器断网运行，只读挂载项目和依赖，输出写入指定目录。Windows 版 Node、TypeScript、esbuild 和求解器可在 Wine 中运行。Windows 原生验证使用下方的独立 NT 来宾。macOS 原生验证在 Apple Silicon 上使用工程的平台入口。[Docker 跨平台构建](https://docs.docker.com/build/building/multi-platform/) · [Apple 虚拟化环境](https://developer.apple.com/documentation/virtualization/running-macos-in-a-virtual-machine-on-apple-silicon)

## 随工程编译运行

项目级构建默认关闭跨平台验证。Linux x86-64 宿主需要可用的 Docker。在项目根目录运行以下命令可单次启用。

```sh
npm run build -- --with-cross-platform-validation
npm run build:all -- --with-cross-platform-validation
```

也可设置 `ANALYSIS_CROSS_PLATFORM_VALIDATION=1` 或将 `crossPlatformValidation.enabled` 设为 `true`。命令行优先于环境变量和配置文件，`--no-cross-platform-validation` 可单次关闭。发布命令在验证通过后生成正式 HTML。全源码构建在本机阶段通过后运行验证，`build:all -- --check` 执行本机预检。[构建配置](../../config/build-options.json)

首次启用时按需构建 Docker 镜像，核验并准备 Linux Go、Linux 和 Windows Node、Zig SDK 与 Linux 测试 wheel。后续复用本地镜像和依赖缓存。Zig 上游源码包由 `npm run build:target -- toolchain/zig@0.15.2` 按需下载。准备阶段可以联网，编译、回放和容器内网页构建均为断网执行。[Zig 来源与摘要](../../third_party/zig/source.json)

矩阵为每次验证生成四组合成 ACADO WASM 回放基准并用相同数据对照 Linux 和 Windows 求解器。两种容器环境独立完成网页构建并核对根目录和 `dist/` 成品逐字节相同。Linux 还核对模块回执并运行单测。Windows 锁定包由容器内的 Linux Node 解包，依赖脚本、类型检查和网页构建由 Wine 中的 Windows Node 执行。验证成品使用工程配置与独立双免密工作目录。每次的结果、基准摘要和阶段日志写入 `out/platform-verification/runs/matrix-*/`。任一阶段失败时，命令返回非零退出码并显示日志路径。

准备好缓存后，可在 `verify.py matrix` 命令中加 `--offline` 检查本地资源能否复跑。该命令还需用 `--node` 和 `--npm` 分别提供宿主的 Node 可执行文件及 `npm-cli.js` 路径。

## 在 Linux 上单独运行一个验证阶段

从工程根目录执行。先通过工程的 Go 构建目标生成本地编译器，也可向验证命令传入已有的 `--go <GOROOT>`。构建容器镜像时需要 Ubuntu 软件包仓库。镜像准备好后，所有编译与回放均使用本地文件。

```sh
docker build -t adpa-platform-verify:ubuntu24-v1 testing/docker
mkdir -p out/platform-check/sdk
tar -xf third_party/zig/distfiles/zig-x86_64-linux-0.15.2.tar.xz -C out/platform-check/sdk
for target in linux-x64 win32-x64 darwin-arm64; do
  python3 testing/docker/verify.py --output out/platform-check "$target" go
  python3 testing/docker/verify.py --output out/platform-check \
    --zig out/platform-check/sdk/zig-x86_64-linux-0.15.2 "$target" solver
done
python3 testing/docker/verify.py --output out/platform-check linux-x64 replay
python3 testing/docker/verify.py --output out/platform-check win32-x64 wine-replay
python3 testing/docker/verify.py --output out/platform-check linux-x64 app
python3 testing/docker/verify.py --output out/platform-check win32-x64 app
```

`solver` 从 ACADO C 源文件、C++ 桥接和 qpOASES 生成两个静态库并链接回放程序。`replay` 比较状态、控制量、每轮 KKT、目标值、工作集迭代次数及返回码。可用 `--reference` 指定矩阵生成的基准或项目实包用例生成的参考 JSON。`go` 离线编译项目使用的两个 Go 工具。`app` 在独立目录内安装锁定依赖、检查类型并生成两份逐字节一致的单文件成品。Linux 还编译应用模块和发布入口并核验回执中的输出摘要，安装锁定的 Python wheel 后运行项目单元测试。每次加密构建使用独立随机密钥和 IV，跨构建的行为比较使用 `npm run test:equivalence -- <基准HTML> <候选HTML>`。需要固定输入时，加 `--snapshot <源码快照目录>`。

本次保存了两套 Docker 镜像及其内容摘要。在离线主机上可执行以下命令恢复相同环境。[镜像归档清单](../../out/platform-verification/media/docker/receipt.json)

```sh
zstd -dc out/platform-verification/media/docker/adpa-validation-images.tar.zst | docker image load
```

## Windows Server 2025 x64 原生来宾

微软官方评估版安装 ISO 存在本地验证目录，虚拟机创建独立的空白系统盘。主机目录通过只读安装介质传入，来宾无网卡，专用结果盘写出 JSON、构建与测试日志及 HTML。宿主只向容器传入 KVM 设备，验证结束后退出。ISO、虚拟系统盘和临时管理员凭据留在本机。[微软评估中心](https://www.microsoft.com/en-us/evalcenter/download-windows-server-2025) · [Windows 安装自动化](https://learn.microsoft.com/windows-hardware/manufacture/desktop/windows-setup-automation-overview)

```sh
docker build -f testing/docker/WindowsGuest.Dockerfile -t adpa-windows-guest:ubuntu24-v1 testing/docker
python3 testing/docker/windows-media.py . out/platform-check/windows-input
python3 testing/docker/windows-vm.py \
  out/platform-verification/media/windows-server-2025-x64/server-eval.iso \
  out/platform-check/windows-input out/platform-check/windows-vm
```

最后一个参数使用空目录。来宾安装 Windows Server Core 后验证平台、离线 npm 及 wheel，运行类型检查、单元测试和整页构建，并从源码编译 Windows Go 工具与 C/C++ 求解器。运行记录写入 `windows-vm/reports/guest.json`，各步骤保存独立状态及失败原因。源码范围和已执行的验证见[验收记录](../../docs/VALIDATION.md#2026-11-27-跨平台编译与依赖源码验证)。


在原生 Windows 浏览器对照中，向 `windows-media.py` 同时传入 `--baseline <基准成品>` 和 `--browser <Windows headless-shell ZIP>`。ZIP 旁的 `browser.json` 登记版本、官方地址及 SHA-256。验证使用锁定的 Playwright、同一个 MCAP 夹具和两种视口，结果写入 `reports/browser.json`。[Chrome for Testing 官方版本清单](https://googlechromelabs.github.io/chrome-for-testing/)


macOS ARM64 的归档提供已链接的求解器、两个静态库、esbuild、tsgo、回放程序和同一份 WASM 参考数据。在 Apple Silicon 上解包后，可直接执行下列命令生成原生数值对照。清单记录三个可执行文件的 Mach-O 加载命令、文件摘要以及整个压缩包的 SHA-256。[macOS 验证包清单](../../out/platform-verification/media/darwin-arm64/receipt.json)

```sh
./esbuild --version
./tsgo --version
python3 cross.py native-replay ./solver-replay ./wasm-validation.json ./native-replay.json
```
