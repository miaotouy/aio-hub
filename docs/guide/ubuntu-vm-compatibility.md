# Ubuntu 虚拟机兼容性验证

本文记录 Windows 宿主机上的 Ubuntu 测试环境、启动方式、主界面与设置页走查，以及 2026-11-07 的 Bun 后台验证。环境表保留初次走查基线，后续批次的版本见对应记录。

## 环境与工作目录

| 项目               | 本次环境                           |
| ------------------ | ---------------------------------- |
| VMware Workstation | 26.0.0，build 25388281             |
| 虚拟机             | 4 vCPU、16 GB RAM，NAT             |
| 系统               | Ubuntu 24.04.4 LTS，Wayland        |
| 内核               | 6.17.0-35-generic                  |
| WebKitGTK          | 2.52.3                             |
| Bun                | 1.3.14                             |
| Node.js            | 22.22.0，安装在用户目录            |
| Rust / Cargo       | 1.95.0                             |

机器配置保存在已忽略的 `.agents/local/vm-development.md`，可在同目录保存环境加载脚本。首次使用时按本机环境填写：

| 变量 | 用途 |
| --- | --- |
| `AIO_VM_SSH_HOST` | 本机 SSH 配置中的客体别名 |
| `AIO_VM_REPO` | 客体 Linux 原生检出的绝对路径 |
| `AIO_VM_SHARED_REPO` | 客体中共享检出的绝对路径，`dev:vm sync` 使用 |
| `AIO_VM_VMX` | 宿主上的 VMX 文件路径，启动 VM 时使用 |
| `AIO_VM_VMRUN` | 可选的 vmrun 路径；也可通过 PATH 或标准安装位置发现 |

`dev:vm` 从环境读取配置；可在 PowerShell 中加载本地脚本后调用：

```powershell
. ./.agents/local/vm-development.ps1
bun run dev:vm -- doctor
```

客体 shell 单独设置 `AIO_VM_REPO`；需要共享目录同步时也设置 `AIO_VM_SHARED_REPO`。配置示例见根目录 `.env.example`，实际值可写入被忽略的 `.env.local` 或本地环境加载脚本。

在原生检出中安装依赖、编译和运行应用。VMware 共享目录用于代码传递；依赖目录需要 Linux 原生文件系统的符号链接支持。

非交互 SSH 会话运行项目命令前设置：

```bash
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/.cargo/bin:$PATH"
cd "${AIO_VM_REPO:?设置客体原生检出路径}"
```

仓库脚本统一通过 Bun 执行。`vue-tsc` 的 Node 解释器也需在 PATH 中；本轮缺少 Node 时类型检查失败，补齐 Node 后同一源码通过检查。

## 根分区容量不足时的临时构建卷

2026-11-12 的聊天／Agent 交付遇到 VM 根分区仅余约 684 MiB。当前源码、依赖、Cargo target、打包暂存改放到独立 ext4 loop 卷，已完成 Electron Debian 包安装与真实双宿主后台业务链。该卷的镜像文件存放在 HGFS，挂载后的文件系统提供原生符号链接、ACL 与扩展属性。

准备前先检查 guest 根分区、HGFS 和 Windows 所在卷的余量，并核对任务目录与挂载点。先在客体环境中配置 `AIO_VM_BUILD_IMAGE`（新镜像绝对路径）和 `AIO_VM_BUILD_MOUNT`（专用空挂载点绝对路径），每个任务使用独立名称。镜像采用稀疏分配，构建期间仍会占用实际宿主空间：

```bash
set -euo pipefail
image="${AIO_VM_BUILD_IMAGE:?设置新镜像绝对路径}"
work="${AIO_VM_BUILD_MOUNT:?设置专用挂载点绝对路径}"
mkdir -p "$(dirname "$image")"
test ! -e "$image"
test ! -L "$image"
(set -C; : > "$image")
truncate -s 24G "$image"
mkfs.ext4 -F -m 0 -L aio-runtime-e12 \
  -E nodiscard,lazy_itable_init=1,lazy_journal_init=1 "$image"
sudo mkdir -p "$work"
test -z "$(ls -A "$work")"
sudo mount -o loop,noatime "$image" "$work"
sudo chown "$(id -u):$(id -g)" "$work"
findmnt "$work"
```

准备当前任务的独立检出后，统一把依赖、Cargo 产物与临时文件放到该卷；Bun 路径按项目当前版本选择：

```bash
export CARGO_TARGET_DIR="$work/cargo-target"
export TMPDIR="$work/tmp"
export BUN_INSTALL_CACHE_DIR="$work/bun-cache"
mkdir -p "$TMPDIR" "$BUN_INSTALL_CACHE_DIR"
cd "$work/source"
bun --version
```

- 迁移已有依赖缓存时保留符号链接，安装沿用当前锁文件；复用 Cargo target 前核对工具链和构建配置。HGFS 用于保存镜像、bundle 和证据文件，直接在 HGFS 目录中运行 Bun workspace 安装仍受文件系统能力限制。
- Electron 打包子进程继承 TMPDIR，可把目录包与 Debian 暂存一起留在构建卷。本次 Debian 安装使用独立包身份，将其专属 /opt 目录提前 bind 到卷内后再安装；其余应用目录保持原位。Chromium 沿安装器的系统 sandbox 配置运行。
- 构建结束先停止本次宿主、Worker 与构建进程。安装样例先清除自己的软件包，再卸载专属安装目录的 bind mount；终端切出构建卷后卸载 ext4 挂载。原 /home 检出、分支和目标分区保持原样。
- 镜像保留构建缓存与隔离证据，后续可按原路径重新挂载。确认后续用途后再清理镜像；日常环境维护仍应安排根分区扩容。

## VMware 启动与 CPU 亲和性

出现 `Module 'CPUID' initialization failed` 时，检查 VMware 是否继承了受限的父进程 CPU 亲和性。已有实测通过恢复完整处理器亲和性解决；具体宿主诊断记录保存在本地环境文档。

通过正式入口启动；该脚本以完整处理器亲和性创建独立子进程，并恢复调用进程的亲和性：

```powershell
bun run dev:vm -- vm-start
```

启动脚本支持单处理器组、1–63 个逻辑处理器。通过 VMware 界面启动时，也要核对界面进程的亲和性。

## 依赖与旧修改处理

本轮先备份虚拟机的旧侧栏修改并存入 stash，随后从共享工作区快进到当前分支。旧补丁已无法直接应用到当前侧栏结构；当前 `SidebarMenu.vue` 已包含其中的图标尺寸约束，滚动渐隐也已重写。

经主人确认，已清理标记为 `compat-2026-10-29-preserve-old-sidebar` 的 stash 及对应的 `2026-10-29-old-sidebar` 备份目录，后续以当前实现为基础继续排查。

依赖采用当前项目版本约束。旧 `node_modules` 增量安装后出现 CodeMirror 多版本类型冲突，重建依赖目录后消失。干净安装因本地缺少被忽略的插件工作区，需要重新解析 Bun 锁文件；本轮保存了安装产生的锁文件，再恢复版本库中的 `bun.lock`，业务依赖声明保持原样。

系统开发库已满足本次构建。系统包升级需要 sudo 密码，留待单独维护。

## 2026-10-29 验证结果

基于 `a74aa3ae1`，另含本轮 `index.html` 的 CSP 修复：

| 验证项                                            | 结果                                                                                                                                  |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run build:tsc`                               | 通过                                                                                                                                  |
| `bun run build:vite`                              | 通过，含打包体积和混合导入警告                                                                                                        |
| Tauri Debug 原生构建，生产前端资源，`--no-bundle` | 通过                                                                                                                                  |
| 主题颜色、渠道连接状态相关测试                    | 2 个文件、11 条通过                                                                                                                   |
| 主页                                              | 46 个工具展示、搜索、分类筛选、侧栏展开/折叠通过                                                                                      |
| 设置页                                            | 常用设置、数据与存储、主题与界面、样式覆盖、AI 渠道、模型元数据、OCR 服务、工具模块、运行环境、日志、关于与更新均已打开并采集真实截图 |
| 主题与持久化                                      | 浅色/深色切换通过；重启后主题及侧栏折叠状态保留                                                                                       |
| 运行环境检测                                      | FFmpeg 6.1.1、FFprobe 6.1.1、Git 2.43.0 均显示就绪                                                                                    |

### 已修复：Linux 打包应用的本地资源读取

`index.html` 的 CSP `connect-src` 原先遗漏 `'self'`。在 Linux 的 `tauri://localhost` 来源下，模型图标的 `fetch()` 被拦截，导致元数据页出现 `ThemeAwareIcon` 加载失败。

在真实窗口捕获到 `connect-src` 违规，目标为应用自身的 `/assets/hunyuan-color-*.svg`。补充 `'self'` 并重新构建后，该资源返回 HTTP 200，图标正常显示，重新进入元数据页后未增加图标加载错误。`data:` 连接限制保持原样。

### 后续观察

- Wayland 下窗口调整请求被接受，但本轮 WebView 视口仍为 1280 × 768；较小视口的布局需继续验证。
- 仍有隐藏 `background-js` 窗口尺寸告警、剪贴板回退 X11 和启动时 GTK 告警。主窗口已就绪，常用界面交互可用；后续按具体功能回归处理。
- 本轮产物为 Debug 可执行程序，安装包与 Release 优化构建另行验证。

## 本轮运行与取证

应用使用本轮专属的隔离数据目录，构建、启动和测试日志在同级目录。具体位置保存在本地环境文档。

通过 Debug 构建已有的嵌入式 WebDriver 连接真实 WebKitGTK 窗口，端口为虚拟机回环地址 `127.0.0.1:4457`。截图采用 WebKitGTK 原生 snapshot。本轮控制脚本、截图和结构摘要保存在 Windows 工作区的 `.tmp/ubuntu-compat/`，供开发复查。

## 后续脚手架与性能验证

本轮已将临时探查能力接入正式 Dev Control：Linux 独立实例、嵌入式连接、身份核验、受检查的 DOM 输入、脱敏截图、诊断游标和宿主机 SSH 包装。使用方式见[开发界面控制指南](./dev-control.md)。

### 历史消息滚动性能

2026-10-29 在 Ubuntu WebKitGTK 的真实窗口，以 1440 × 900、关闭特效的浅色主题对两组脱敏会话分别做前后三轮回放。合成滚动用于定位 rAF 间隔与同步布局热点，原生滚轮延迟待复测。

- 分支会话向上恢复图表时，Mermaid 插入 SVG 后同步读高度，单次约 150–300 ms。将高度读取合并到下一帧、让图表批次适时释放主线程后，三轮最长帧间隔从 8.31–10.29 秒降到 0.38–0.83 秒。已休眠消息也停止块级扫描。
- 多媒体样本含 178 个顶层块、547 个图片节点。首次展开引起的内容挂载和高度变化，调整后仍造成约 2 秒的最长停顿。类似问题可复用同一图片语料检查首次挂载与阅读锚点。
- 复杂样本的图表、公式和交互画布在浅深色窗口中均可见，真实 WebKitGTK 预览 8/8 通过。原始探针和日志保存在忽略目录 `.tmp/ubuntu-scroll/`。

## 本地媒体专项补查

2026-10-29 在真实 WebKitGTK 窗口验证了 FFmpeg 转码与序列帧合成，以及通过本地 HTTP 流读取 H.264 视频和 WAV 音频。播放、跳转和视频截帧均通过。播放入口、授权生命周期、范围读取及 Linux 打包依赖见[本地音视频播放架构](../architecture/local-media-playback.md)。

本机 Node 22 安装于 `$HOME/.local/bin`，运行检查和构建时统一使用：

```bash
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/.cargo/bin:$PATH"
```

## 客体鼠标与键盘

GNOME/Wayland 下，通过 SSH 调用当前用户的 Mutter RemoteDesktop 与 ScreenCast 接口，可向虚拟机桌面发送真实鼠标、键盘事件。输入位于客体合成器，宿主机鼠标保持自由。实现为 `scripts/dev-control/mutter-input.py`，正式入口：

```powershell
# 查询当前客体显示器及坐标范围
'{"actions":[]}' | bun run dev:vm -- input --stdin

# 在客体显示器坐标 (176, 228) 右键，随后按 Escape
'{"actions":[{"op":"click","x":176,"y":228,"button":"right"},{"op":"key","key":"Escape"}]}' |
  bun run dev:vm -- input --stdin
```

默认选择主显示器；多显示器可传 `"monitor":"Virtual-1"`，名称与尺寸以返回信息为准。坐标相对所选显示器，先观察客体截图再操作。窗口缩放、移动后重新观察；Wayland 的窗口位置 API 可能返回 `(0,0)`，本机已遇到该情况。Dev Control 返回的 DOM 坐标需结合实际窗口在客体屏幕中的位置换算。

支持的操作：

| 操作           | JSON 字段                                                                         |
| -------------- | --------------------------------------------------------------------------------- |
| 移动           | `{"op":"move","x":100,"y":200}`                                                   |
| 单击/右键/中键 | `{"op":"click","x":100,"y":200,"button":"left"}`，button 可用 `left/right/middle` |
| 左键拖动       | `{"op":"drag","x":100,"y":200,"toX":300,"toY":250}`                               |
| 滚轮           | `{"op":"scroll","dx":0,"dy":200}`，在当前客体指针位置滚动                         |
| 按键           | `{"op":"key","key":"Escape"}`，可用 Escape、Return、Tab、space、四方向键          |

批次最多 64 步，输入 JSON 上限 64 KiB。所有动作先完成参数与显示器边界检查，之后才发送输入；同一桌面上的批次串行执行。异常时释放已按下的按钮/按键并停止临时会话。失败输出的 `error.details.completed` 记录已经完成的动作数，重试前核对客体状态。

### 客体桌面截图

向批次添加 `screenshot`，会在操作后通过 PipeWire/GStreamer 保存整个所选显示器的 PNG：

```powershell
$guestScreenshot = "$($env:AIO_VM_REPO)/.tmp/guest-desktop.png"
@{ actions = @(); screenshot = $guestScreenshot } | ConvertTo-Json -Compress |
  bun run dev:vm -- input --stdin
scp "$($env:AIO_VM_SSH_HOST):$guestScreenshot" .tmp/guest-desktop.png
```

目标为客体绝对路径，父目录需存在，每次使用新文件名。桌面截图包含所选显示器的其他窗口，保存在本机，使用测试桌面并检查内容后再对外分享。需要应用局部截图或脱敏时，沿用 Dev Control `observe/screenshot`。

### 环境边界

- SSH 用户需已登录 GNOME 桌面。本机 Ubuntu 24.04 的 Mutter 46 已通过实际输入验证；其他合成器和版本以运行结果为准。
- 出现 `Session creation inhibited` 时，先用 `loginctl list-sessions` 找到图形会话，再检查 `loginctl show-session <会话ID> -p LockedHint`。本机锁屏期间曾同时出现原生输入受阻、WebKit 动画帧等待超时和部分 Markdown 暂缓绘制；后台 RPC 仍可用。视觉和真实输入验证应在桌面解锁后继续。
- Python 使用客体已有的 PyGObject/Gio；桌面截图另外使用 Gst、PipeWire source 和 PNG encoder。本轮验证使用已安装组件。
- 接口连接当前用户的会话 D-Bus，批次结束即释放远程桌面/录屏会话。权限或能力失败时检查错误，保留现有系统权限与会话策略。
- `xdotool` 面向 X11；本机测试包含原生 Wayland WebView，因此选用 Mutter 的客体输入。VMware VNC/RDP、`/dev/uinput` 和宿主机鼠标注入留作其他环境的独立方案。
- 该命令控制整个客体桌面；与 Dev Control 的窗口定位分层使用。选择目标、聚焦目标窗口和观察结果由调用方负责。批次锁覆盖同一辅助器进程间的冲突，客体上的人工操作仍可能改变焦点。

辅助器的参数契约测试在客体执行：

```bash
python3 scripts/dev-control/mutter-input.test.py
```

## WebKitGTK 2.52 渲染策略修复

2026-10-30 在 WebKitGTK 2.52.6 上确认：应用先前自动设置 `WEBKIT_DISABLE_DMABUF_RENDERER=1`，会在含视频的右键菜单与页面切换场景触发加速合成空指针，主进程段错误。修复后，2.52 及以上使用 WebKit 自动渲染策略，较老版本保留原有兼容默认值；显式传入的渲染环境变量保持原值。

如果启动脚本还传入旧渲染参数，先清除后作对照：

```bash
env -u WEBKIT_DISABLE_DMABUF_RENDERER -u WEBKIT_DISABLE_COMPOSITING_MODE ./aiohub
```

GDB 在 GNOME／Wayland、VMware SVGA II 下捕获到 `WebKit::AcceleratedBackingStore::update` 的空指针访问。旧配置加载本地 MP4 后，客体的真实右键即可触发 SIGSEGV。同一二进制在调试器里将 DMA-BUF 禁用值改为 `0` 后可以完成原操作。版本探测失败时也交给 WebKit 自行选择，启动实现见 [WebKit 检查](../../src-tauri/src/webkit_check.rs)。加载超时可用 `--diagnose` 检查启动环境。

修复后的 Debug Tauri 实例通过 8 组客体原生操作，包括右键菜单、真实播放和暂停、切换页面、缩放窗口、关闭工作区并确认旧预览被回收。构建日志、探针和客体截图保存在忽略目录 `.tmp/ubuntu-crash/`。本批范围为 Ubuntu 24.04 GNOME／Wayland，其他合成器与正式安装包可按实际症状复验。

## 2026-11-07 Bun 渠道后台验证

本批使用 Ubuntu 24.04.4 LTS、内核 7.0.0-38-generic、Bun 1.4.4、Node 22.22.0 和 Cargo 1.99.1。为保留原检出分支，当前源码在独立原生 worktree 中构建，具体路径见本地环境文档；运行验证使用独立数据根和本地 HTTP 样例服务。

- Tauri 生产前端 Debug 与 Release Debian 解包运行均通过真实 Rust/Bun 请求链：物理/虚拟候选、SSE、Embedding、TypeSafe 决策、模型列表及脱敏诊断；刷新保持原后台与在途任务，取消及正常退出回收通过。Release 确认加载实际包内的 `usr/lib/AIO Hub/background-runtime/`，开发控制身份保持关闭。
- 原生图片扩展 release、后台 27 项测试、前端类型检查、Vite、Electron 目录分发及 Debian 包构建通过。实际目录包和 Debian 解包资源中的 Bun/Worker、N-API 图片扩展及 gzip tokenizer 通过流式、取消、三种图片格式、精确分词和退出检查。
- Electron 的 `--agent` 启动与 Tauri 共用当前用户桌面会话解析。后续已使用管理员权限安装隔离 Debian 样例，专属 AppArmor profile 加载成功，默认 sandbox 下的生产窗口、Main/Worker 生命周期、配置保持、流式、刷新与取消通过。Renderer 确认 `Seccomp=2`、`NoNewPrivs=1`，系统 user namespace 限制保持原值。

完整状态与剩余平台范围见[渠道后台运行时计划](../Plan/llm-channel-backend-runtime-plan.md#linux-后台与目录包资源验证2026-11-07ubuntu-x64)。

### 隔离安装与升级接续

同日完成 Electron 0.0.1 → 0.0.2 隔离 Debian 样例，以及基于 Tauri 实际 Release 载荷的独立包名/前缀样例安装升级。两端的包内 Bun 路径、配置 revision 保持、资源缺失后的同版本重装修复、正常退出及卸载通过；Tauri 同时覆盖 Embedding、TypeSafe 决策和模型列表。APT 已安装包声明的 GStreamer bad 插件依赖。测试包卸载后保留隔离数据，原有 `aio-hub 0.6.2-alpha.2` 保持原版本。

Tauri 原应用身份的桌面入口及就地升级继续由发行验收覆盖。完整结果见[Linux 隔离 Debian 安装验证](../Plan/llm-channel-backend-runtime-plan.md#linux-隔离-debian-安装升级与-sandbox-验证2026-11-07ubuntu-x64)。
