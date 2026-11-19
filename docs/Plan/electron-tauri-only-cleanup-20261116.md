# Electron 遗留 Tauri 限制清理清单

> 本轮机器路径与连接配置见已忽略的 `.agents/local/vm-development.md`，原始现场记录保存在同目录的 `vm-docs-archive/`。

日期：2026-11-16。依据：当前能力表、平台适配器与 Electron 命令路由；承接 [功能缺口清单](electron-feature-gap-execution.md)。

## 范围与处理方式

对每项追到实际调用与宿主实现，补齐功能后再解除限制。Windows 的外部窗口控制等操作系统边界保留，并明确说明适用系统。复用已有网络、播放器和窗口管理实现，保持页面与 IPC 契约。

## 第一批

| 项目 | 实际缺口 | 状态 |
| --- | --- | --- |
| HTTP 逐请求代理 | 通用 HTTP 适配器直接拒绝 proxy，已有 Node 传输支持代理 | 已完成 |
| HTTP 证书策略 | 通用 HTTP 适配器拒绝 danger，需按请求隔离证书与主机名校验 | 已完成 |
| HTTP 完整性校验 | 适配器拒绝 integrity，需验证响应内容并保留取消行为 | 已完成 |
| 外部播放器状态与窗口扫描 | Win32/播放器状态逻辑在 Tauri command 中，Electron 未接入 | 已完成 |
| 弹幕透明覆盖窗口 | Electron 未创建对应受管窗口，缺少层级与鼠标穿透命令 | 已完成 |
| 窗口背景色数组 | Electron 适配只接收字符串，需转换 RGBA | 已完成 |
| 动态窗口边框 | Electron 无边框窗口缓存非客户区计算，需同步原生边框与客户区处理 | 已完成（Windows；其他系统创建时设置） |
| 未知命令/路径/窗口操作错误 | 全部归为能力缺失并建议换 Tauri，无法定位真实错误 | 已完成 |

## 补充盘点队列

原搜索仅覆盖直接中文文案；以下通过共享 unsupported() 间接给出同类提示，需要按真实调用继续处理。

- [x] 通用 Shell Command：接通 execute / spawn、输出事件、stdin 和窗口归属；Web Canvas 已通过真实宿主启动外部编辑器。
- [x] 通用 Sidecar SDK：复用 bundle.externalBin 注册、目标后缀产物与独立资源分发；execute/spawn/stdin/kill 沿用 ShellProcesses，插件 Sidecar 保留现有入口。
- [x] 独立子 WebView：以 WebContentsView 嵌入父窗口，接通创建、枚举、布局、事件、存储隔离与生命周期。
- [x] Electron 自动更新本地升级链路：宿主、渠道和打包元数据已接入；本地签名的 0.0.1 → 0.0.2 已验证下载、签名校验、安装退出、升级重启及设置/数据文件保留，详见第八、九批。
- [ ] 升级后页面存储实时读回：已在 LevelDB 原始文件检出测试键和标记；CDP 不可达，尚未通过升级后页面 API 确认当前键值。
- [ ] 正式 Electron Release 发布与渠道可达性验收：与本地临时证书测试分开安排。
- [x] 非 asset 自定义资源协议：已核对文件资源注册及全部调用；未注册协议返回 RESOURCE_PROTOCOL_NOT_REGISTERED，asset 沿用所属窗口授权。

命令路由静态对照的候选（逐项排除宿主分支和已迁移的旧路径后处理）：

- [x] 拖拽会话 start_drag_session / end_drag_session；Windows 全局释放/ESC 检测接入 Native Addon。
- [x] 主题目录图片 list_directory_images、壁纸 get_system_wallpapers；壁纸探测复用三系统原生实现。
- [x] 头像缓存 read_app_data_file_binary；沿用应用目录的真实路径边界。
- [x] 文件操作 copy_path_force / move_path_force / resolve_path_for_security / inspect_file_operation。
- [x] LLM Inspector 的代理启动、停止、状态和目标切换。
- [x] 正则批量应用与模式校验。
- [x] OCR 临时文件写入和清理。
- [x] 图片配色批处理的扫描、分析、取消、链接权限与整理。

排除项：release_media_stream 仅由 Tauri Linux 媒体入口调用；background_runtime_start / call 在共享桥中按宿主分流，继续按其现有入口检查。

## 验证与收口

沿用相关行为测试，覆盖新接通的代理、证书/完整性、播放器窗口和生命周期；运行对应类型检查、平台隔离检查和 Vite 构建，通过 Dev Control 验证真实 Electron 窗口。每项记录实际完成情况与尚待实机验证的内容。

## 实施记录

- 已完成静态入口盘点及当前批次接线；已通过 17 项前端/播放器测试与 21 项 Electron/网络测试。真实 Windows Electron 已验证 HTTP 高级参数、播放器状态、覆盖层事件与画布渲染、页面刷新回收；Windows 动态边框已通过原生标题栏截图、客户区变化与 isDecorated 往返验证。补充队列保留为待处理。
- 范围收口：当前批次覆盖表内 8 项；补充队列先核对真实业务入口，再逐项接续，避免用改提示代替实现。

- 实机发现仅修改 Win32 样式位时客户区仍沿用 Chromium 无边框布局；动态边框改为显式接管标准非客户区消息，并在窗口销毁时释放对应记录。该处理只作用于主动切换边框的窗口。

### Windows Electron 验证记录

- 通用 HTTP：真实 preload / IPC 路径验证自定义代理与 noProxy、SRI 成功及摘要不符拒绝、自签名证书严格→单请求放宽→恢复严格；单独跳过主机名校验仍保留证书信任检查。
- 播放器：受控 MPC-BE 本地协议返回文件、播放状态、进度、时长与音量；通过 Native Addon 扫描专用验证窗口、读取客户区与句柄有效性。
- 覆盖层：真实透明 BrowserWindow 加载原有页面，跨窗口初始化后画布出现弹幕；窗口/全屏层级切换保持播放器焦点；主文档刷新后覆盖窗口释放。
- 待补充实机：真实播放器进程与全屏、混合 DPI 多显示器跟随、物理鼠标穿透交互。
- 显式 SRI 请求按 Fetch 契约在响应交付前缓冲并校验一次；普通响应继续流式拉取。代理和 TLS 选项沿用已有 Node socket 传输，普通平台 HTTP 保持 Chromium 网络栈。

- 第一批 8 项已完成。验证合计 38 项相关测试通过；前端/Electron 类型检查、平台隔离检查、Vite 构建、Tauri / Native Addon cargo check 通过。
- 实际外部播放器页通过表单连接本地受控协议端点，展示已连接、文件名、播放状态与进度。验证端点和窗口均使用本轮隔离实例。
- 下一批优先：Web Canvas 的 VSCode 启动、主题目录图片/头像读取、窗口拖拽分离；其余候选按表内顺序追到业务调用后推进。

## 第二批：编辑器、主题资源与拖拽分离

范围收口：本批处理既有 Command 调用、图片/头像读取、系统壁纸和窗口分离。独立子 WebView、自动更新、通用 Sidecar 注册及其他工具命令继续保留在队列。

### 功能与行为

- 主题目录扫描与 Tauri 保持相同扩展名范围，兼容大小写、文件链接和 Windows 正斜杠路径。修正平台命令类型中的参数名，与现有调用的 `directory` 对齐。
- 应用数据二进制读取复用当前 appPath 校验，拒绝目录穿越和 junction 越界；头像 Blob 缓存沿用现有调用。
- 系统壁纸探测抽为共享 Rust 模块，由 Tauri wrapper 与 Electron Native Addon 调用；Windows 多屏、macOS JXA 和 Linux GNOME/KDE 实现保持一致。
- Command 提供真实 PID、逐行 stdout/stderr、二进制输出、stdin、kill 与退出状态。`.exe` 直接启动；Windows `.cmd/.bat` 通过关闭延迟展开的独立参数包装启动，路径中的空格及 shell 元字符保持字面含义。execute 缓冲上限 8 MiB，流式场景使用 spawn。窗口刷新后撤回进程控制权，用户启动的编辑器可以继续运行。
- 拖拽复用 WorkspaceWindows 的预览、固化和回收。坐标统一使用 DIP，保留手柄偏移与 50 DIP 阈值；Windows 在会话期间读取全局按键状态，窗口外释放和 ESC 均能结束。其他系统由前端释放事件结束，物理拖动留待对应系统验收。
- 点击回调留在页面；侧栏分离配置移除完整工具对象，其中包含 Vue 图标和动态加载函数。ESC 显式传递取消标记，Tauri 对应入口同步支持，移动超过阈值后取消仍回收预览。

### 验证

- 24 项 Electron 相关测试、4 项前端测试通过，覆盖目录/头像读取、子进程契约、归属撤销、拖拽阈值、ESC、异步创建期间结束和页面离开。
- 前端与 Electron 类型检查、平台隔离、Vite 生产构建、Tauri cargo check、Native Addon release 构建通过。
- 真实 Windows Electron：双屏壁纸列表与图片解码成功；主题自定义轮播加载目录列表与 asset 地址；头像 Blob 字节往返与越界拒绝成功。
- 真实 Command/IPC：execute 的 cwd/env/退出码、spawn 的中文流式输出/stdin/close 完整往返；Web Canvas 创建隔离项目并经配置的 `.cmd` 编辑器接收正确项目路径。
- 真实拖拽宿主：通过配置屏幕起点触发全局释放分支，创建可用的 JSON 独立窗口；预览加载期间显式取消后没有固化窗口。尚未进行物理鼠标持续拖动、跨 DPI 显示器及 macOS/Linux 实机验收。
- 额外尝试 Native Addon 独立 Rust 单测时，本机 debug 依赖的 CMake 构建失败；已完成 release 编译和 Electron 集成验证，本批未扩展修复构建环境。
- 验证材料位于忽略目录 `.tmp/tauri-only-cleanup/`。本批沿用隔离开发实例，结束后关闭所属应用和开发服务。

## 第三批：文件流转、正则文件处理与 OCR 临时资源

范围收口：接通复制/移动、真实路径解析和目录安全预检；复用 Rust 正则批处理与校验引擎；接通 OCR 临时文件写入与清理。保留现有审批、大小限制与输出契约。LLM Inspector、图片配色批处理及其余补充队列继续后续推进。

状态：已完成并验证，按文件流转、正则引擎和 OCR 临时资源分别提交。

### 功能与行为

- 文件流转：支持递归复制、目录整体替换、同盘移动和跨设备复制后删除源。跨设备回退只处理 EXDEV，其余移动错误直接返回。拒绝源/目标相同、目标位于源目录内部，以及覆盖包含源路径的祖先目录。
- 安全检查：复用共享 FileSecurity，补齐目录操作预检；检查源树、每个映射目标和已有目标树。复制按文件大小限制执行，移动沿用现有大小契约；审批通过后再次校验，死区保持拒绝。安全路径按段解析链接后处理父路径，拒绝不存在目录后的父路径。
- 正则：提取共享 Rust 引擎，Tauri wrapper 与 Electron Native Addon 均在阻塞任务线程调用；规则格式、捕获替换、输出后缀、强制 TXT、跳过无效规则和逐文件错误汇总保持一致。批量结果沿用原有 snake_case 字段，兼容性校验沿用 camelCase。
- OCR：临时文件写入当前应用根的专用共享目录，使用唯一文件名并保留扩展名；校验 base64，写入失败时回收本次已完成文件。清理按真实路径边界校验，重复清理已删除文件可以成功；来源穿越、相似目录名及链接越界均被拒绝。

### 验证与边界

- 19 项 Electron 行为测试通过，覆盖文件流转/安全预检、Rust 正则引擎和 OCR 临时资源；目录链接覆盖场景确认链接指向的原始内容保留。
- 前端与 Electron 类型检查、平台隔离、Vite 生产构建、Tauri cargo check 和 Native Addon release 构建通过。
- 真实 Windows Electron：经平台 invoke 与文件工具 checkSecurityPolicy 走通审批、嵌套死区、目录替换和移动；经正则工具 processFiles 走通规则链、中文输出及统计；OCR 临时字节往返、重复清理与原文件清理拒绝通过。
- 跨设备回退通过 EXDEV 故障注入验证；实际跨盘、macOS/Linux 及外部 OCR 插件识别留待对应环境验收。
- 额外运行旧文件工具套件：91 项通过、6 项旧执行器集成失败。将本批唯一涉及该前端依赖范围的共享 FileSecurity 恢复到 HEAD 版本后复跑，仍为相同 6 项失败；当前执行器已走后台客户端，旧测试仍按本地 registry 组织。本批保留记录，后续按现行后台契约迁移该组测试。
- 运行材料位于 .tmp/tauri-only-cleanup/ 的 batch3-* 文件；隔离实例及所属开发服务已关闭。

下一批优先接续 LLM Inspector 代理与图片配色批处理，其余补充队列仍按实际调用逐项核对。

## 第四批：外部请求代理与图片配色批处理

范围收口：补齐 LLM Inspector 启停、状态、目标更新及请求/响应/流事件；图片配色复用 Rust 扫描、分析、取消、磁盘/链接权限检查和归档实现。沿用当前工具输入与结果契约，图片任务按窗口隔离。其他补充队列继续推进。

状态：已完成并验证，按请求检查代理、图片配色批处理分别提交。

- 第四批实测发现：Windows 允许相同端口上的 127.0.0.1 服务与 0.0.0.0 监听并存，导致代理报告运行后 localhost 仍访问原服务。启动时增加本地地址占用探测，再执行正式监听；端口错误返回后仍可换端口启动。

### 功能与验证

- 请求代理沿用应用代理策略和已有网络传输，提供请求/响应/SSE 事件、请求头覆盖及运行中目标切换。监听成功后才报告运行；停止会结束监听和在途请求。前端先订阅事件再启动，避免漏掉首个请求。
- 图片配色由 Tauri 与 Native Addon 共用 Rust 核心，覆盖递归扫描、栅格/SVG 分析、取消和四种目录归档结构。任务使用内部唯一标识隔离各窗口，进度在命令结束前排空，页面离开撤回任务。
- 24 项 Electron 行为测试、1 项前端行为测试通过；前端/Electron 类型检查、平台隔离、Vite 生产构建、Tauri cargo check 和 Native Addon release 构建通过。
- 真实 Windows Electron：从检查器组件启停并经平台 IPC 查询状态，本地 HTTP/SSE 请求进入页面记录；中文分块、压缩响应、请求头覆盖、目标切换、同端口重启和端口占用后的恢复通过。Dev Control 的两次点击超时后改用显式组件方法调用，该记录对应真实宿主链路。
- 真实图片工作区：BMP/SVG 扫描、红/蓝色分析和完成进度通过；两万条分析任务在处理前取消并返回取消状态。复制与符号链接均生成归档，读取产物与源文件字节一致；当前 Windows 具备符号链接权限。
- 本批实机环境为 Windows；macOS/Linux 留待对应系统验证。材料保存在忽略目录 .tmp/tauri-only-cleanup/ 的 batch4-* 文件。

下一批核对通用 Sidecar 注册、独立子 WebView、自定义协议和自动更新。

## 第五批：更新宿主与剩余 SDK 核对

范围收口：Electron 更新使用独立发布元数据，接通稳定/预发布检查、进度、取消与安装退出，保留便携包和开发环境的下载入口。核对通用 Sidecar、独立子 WebView 和文件资源协议的当前注册及业务调用。正式签名 Release 的安装验证依赖对应发布产物，记录实测边界。

状态：宿主实现与相关验证完成，正式发布验收继续保留。

### 更新实现与验证

- 接入 electron-updater，稳定/预发布渠道沿用用户设置，禁止自动下载、普通退出自动安装和降级；用户确认安装后，由现有宿主收尾保存数据并交给安装器。
- 更新句柄按窗口归属，重复检查释放旧句柄，页面离开取消下载；进度使用已有事件完成屏障。前端检查失败恢复可重试状态，并释放迟到的更新句柄。
- 正式打包生成 Electron 渠道 YAML 和平台安装包，macOS 增加 ZIP；本地构建沿用手动更新。手动回退只选择当前系统、架构与安装方式的 Electron 包，稳定渠道过滤预发布，空渠道有独立提示。
- 真实 Windows Electron 通过平台 SDK 验证开发安装方式的下载回退；关于页以受控 Release 数据验证更新弹窗、目标包与手动下载状态。独立真实 Electron 传输验证本地 YAML、完整下载、SHA-512 错误拒绝和取消，全程使用验证文件。
- 正式签名安装包的实际升级重启尚待对应 Release；现有 CI 为 Tauri 发布流程，Electron 上传步骤已补入发布说明。本批未触发发布或安装。

### SDK 核对

- 通用 Command.sidecar 在当前桌面源码中没有消费者；Tauri bundle 也未声明 externalBin。现有插件 Sidecar 继续通过 manifest 解析与插件运行入口。SDK 程序注册及打包契约已在第六批补齐。
- 当前 Webview 消费者只调用 getCurrentWebview().onDragDropEvent，已由 Electron preload 适配。源码中没有独立 new Webview 或 getAllWebviews 的业务调用；嵌入式子视图兼容 API 已在第六批补齐。
- 当前文件路径转换均使用默认 asset 协议；aiohub 的应用页面、Canvas 预览与深链分别由已有入口处理。Tauri 未注册其他文件资源协议。

- 更新相关验证：8 项 Electron 行为测试、8 项前端行为测试通过；前端/Electron 类型检查、平台隔离、Vite 生产构建、宿主打包编译和依赖供应链检查通过。材料位于忽略目录 .tmp/tauri-only-cleanup/ 的 batch5-* 文件。

### 未注册能力的错误区分

- 未注册的文件资源协议在授权路径前返回协议错误；SDK Sidecar 在启动进程前返回 SIDECAR_NOT_REGISTERED。两类错误分别有行为测试覆盖。
- 第五批先区分独立子 WebView 的能力错误；第六批已接通嵌入式视图 API。
- 合计复跑 13 项 Electron 与 10 项前端行为测试通过。第四、第五批隔离应用、开发服务和本地验证服务均已关闭。

第五批结束时剩余：正式 Electron 更新产物的签名发布和跨版本升级验收。后续本地签名升级结果见第九批，当前待办以顶部队列为准。

## 第六批：SDK Sidecar 与独立子视图

范围收口：通用 Sidecar 复用 Tauri externalBin 声明和目标后缀产物，构建时登记并随 Electron 分发，运行时通过现有 ShellProcesses 执行；独立子 WebView 采用嵌入式视图，补齐创建、枚举、布局、事件与父窗口回收。沿用现有 IPC 信任、资源授权和生命周期，当前应用页面与外部页面的权限分别处理。更新签名发布验收保持原待办。

状态：SDK Sidecar、独立子视图代码及 Windows 本地宿主验证已完成。正式更新产物的发布与升级验收继续按原待办推进。

### Sidecar 实施记录

- Electron 构建读取 src-tauri/tauri.conf.json 的 bundle.externalBin。源文件沿用 `<声明路径>-<Rust目标三元组>[.exe]`，生成专用 sidecars 注册表与去后缀的可执行文件；正式分发放入 resources/sidecars，开发使用当前实例的同名目录。
- SDK 使用声明的原始名称查询注册表，执行时解析真实路径并保持在资源目录中；缺少登记、缺少产物和越界文件有各自错误。插件 Sidecar 的 manifest 和入口保持原有行为。
- 异步解析产物期间若页面离开，延迟完成后直接取消启动，避免页面销毁后新进程失去所有者；仅增加本次启动期间的占用记录，结束即释放。
- 9 项相关行为测试通过，覆盖构建/执行、移除登记后清理旧产物、越界、启动期间销毁及既有 Shell 契约；真实 Windows Electron SDK 以隔离注册夹具验证 execute 退出码、中文参数、spawn/stdin/close 和未登记程序拒绝。

### 独立子视图实施记录

- 新增 ManagedWebviews 与 ElectronWebview 适配，子视图作为父窗口 contentView 的原生子节点。支持创建、按标签查询、根/子视图枚举、逻辑与物理坐标、比例自动布局、显示/隐藏、焦点、缩放、背景色、事件与迁移父窗口。
- 应用子页面通过自己的 WebContents 身份使用 IPC、事件、文件监听和资源授权；迁移及后续页面刷新后，getCurrentWindow() 返回新父窗口。外部 HTTP/HTTPS 页面使用独立 Session，可选择隐私模式、绝对存储目录和 HTTP/SOCKS5 代理，权限请求统一拒绝，应用源导航受限。
- 页面导航、渲染退出、父窗口销毁与应用退出沿用文档所有者回收。迁移后的视图随新父窗口管理；加载失败和创建期间页面离开会清理原生视图与授权。execute 任务随文档取消，spawn 保留既有外部编辑器生命周期约定。
- 主页面沿用 BrowserWindow 的布局：支持当前位置/尺寸查询、焦点、缩放、背景色和浏览数据操作；独立布局与显隐操作由子视图 API 承担。Electron 的主视图没有公开的独立布局对象，相关请求返回 WEBVIEW_ROOT_LAYOUT_MANAGED。其他引擎专用选项按名称返回 WEBVIEW_OPTION_UNAVAILABLE。
- 23 项相关 Electron 行为测试通过；SDK 坐标包装与既有拖放行为共 3 项前端测试通过。前端/Electron 类型检查、平台隔离与 Vite 生产构建通过。
- 真实 Windows Electron 验证应用子页面 IPC、资源读取、Shell execute、文件监听、目标事件、DPI 坐标、比例布局、显示/隐藏和缩放；验证迁移后关闭旧父窗口仍可调用，新父窗口销毁后回收，以及根页面刷新时关闭子视图并取消在途 execute。外部页面验证无应用桥接、权限拒绝、应用源跳转拦截与指定存储目录。
- Dev Control 场景通过显式 eval 调用公开 SDK。子页面渲染截图和行为记录保存在忽略目录 .tmp/tauri-only-cleanup/batch6-*；主窗口组合截图在当前桌面会话中捕获受限，子页面已单独捕获。缩放快捷键由宿主事件行为测试覆盖。

### 本轮收口

清单中的本地功能接线已完成，保留 Electron 签名安装升级验收。依据主人后续确认，以临时本地签名身份构建两个版本和匹配的更新元数据，在隔离环境验证完整升级链路；正式 Release 的发布与渠道可达性另行验收。

## 第七批：正式更新产物的签名配置

范围收口：补齐正式打包的签名要求，并核对现有发布材料。沿用 electron-builder 标准配置与本地构建入口。

- 具体故障：原正式入口仅启用 signExecutable。签名配置缺失时，打包器会跳过签名并继续产出；这类产物无法证明正式升级所需的签名契约。现有 --local 入口已承接本地未签名构建。
- 配置设置 forceCodeSigning: !local。正式 Windows/macOS 构建要求完成签名；缺少可用签名配置时构建失败。本地模式继续跳过签名与发布配置。沿用打包器的签名处理，无新增运行时状态。
- 使用锁定的 electron-builder 26.18.0 执行 Windows 目录打包。隔离夹具清空签名环境配置：正式模式在签名步骤失败，本地模式生成未签名目录包；整个过程仅生成本地文件。Electron 类型检查通过。验证日志保存在 .tmp/tauri-only-cleanup/batch7-*；临时分发目录保留在 .tmp/tauri-only-cleanup/batch7-signing-fixture/output，当前执行策略拒绝递归清理。
- 2026-11-16 通过公开 GitHub Releases API 核对当前 57 个 Release：最近发布为 2026-10-28，未发现 Electron 命名安装包或 YAML 更新元数据。查询投影保存于 .tmp/tauri-only-cleanup/electron-release-asset-audit.json。
- 该批仅验证正式构建的签名要求。主人随后确认以本地签名的两个版本验收安装升级，执行记录见第八批；正式 Release 的发布与渠道验收单独安排。

## 第八批：本地签名与跨版本升级验收

范围收口：主人确认沿用 Tauri 早期的本地签名、修改版本构建和覆盖测试方法。使用独立测试应用身份、临时代码签名证书、两个版本和打包器生成的更新元数据。验证下载与签名校验、安装退出、升级重启及已有配置保留；正式 Release 发布单独安排。

- 上一轮准备时仅有 Ubuntu VMware 客体。Windows Sandbox 功能启用需重启，已恢复原禁用设置，宿主机保持运行；新建 Windows 测试虚拟机的命令被执行策略拦截，未继续执行创建操作。
- 已使用当前完整应用代码构建 Windows x64 的 0.0.1、0.0.2 两个 NSIS 安装包，测试 appId、安装名和协议与日常应用分开。额外测试入口仅设置独立数据目录、loopback CDP 与生命周期记录，主程序和更新实现沿用当前构建，默认 Chromium sandbox 保持。
- 两版本安装包、主程序及随包 Bun 均带同一临时证书签名；打包器生成的渠道 YAML、包尺寸、SHA-512、blockmap 与 publisherName 核对一致。构建未上传产物，源版本保持原样。证书信任加入前，Windows Authenticode 状态为 NotTrusted。
- 真实 Windows 0.0.1 目录包通过生产页面 preload / IPC 检查到本地更新源中的 0.0.2，并下载真实安装器；系统尚未信任证书，返回 ERR_UPDATER_INVALID_SIGNATURE，进度未进入 Finished。此记录覆盖真实签名拒绝路径，实际安装尚未执行。
- 宿主机临时证书信任操作触发系统安全确认，已取消；Root 信任库保持原样，任务签名私钥已从 My 证书库移除。后续在 Windows 客体中导入保留的公开 publisher.cer，再执行已安装 0.0.1 → 应用内下载 → 安装退出 → 0.0.2 重启及配置保持。完整升级项继续保留。
- Electron 完整构建通过，包含主进程与前端类型检查、Vite 生产构建。测试应用与更新服务已退出，临时启动的 Ubuntu VM 已关机。安装包、公开证书、artifact-report.json、signature-report.json、runtime-result.json 及原始日志保存在 `.tmp/tauri-only-cleanup/batch8-upgrade/`。

## 第九批：Windows 10 虚拟机复验

状态：本地签名安装升级链路及持久化设置/数据文件核验完成；页面存储仅有磁盘记录证据，升级后页面实时读回未完成。正式 Release 发布与渠道验收仍待执行。以下保留各次尝试的历史记录。

范围收口：复用第八批的两个本地签名安装包和公开证书，在主人提供的 Windows 10 VMware 客体执行安装升级。验证已安装的 0.0.1 经生产页面 preload / IPC 下载更新、安装退出、0.0.2 重启，以及真实应用设置、页面存储和数据文件保留。正式 Release 发布沿用原待办。

- 已确认 Windows 10 客体运行、VMware Tools 正常。客体账户为空密码，VMware 拒绝远程进程操作；本轮采用主人在客体中执行一次启动命令、后续后台运行的方式，避免占用宿主机鼠标。
- 验证脚本、临时传输服务和结果目录位于 `.tmp/tauri-only-cleanup/batch9-winvm/`。服务仅绑定 VMware NAT 的宿主地址，按本轮路径提供安装包、公开证书与脚本，并接收验证结果；限时退出。
- 启动脚本仅在客体信任本轮测试证书，安装独立测试应用并运行升级验证；结束时移除本次新增的证书信任。测试应用、数据与日志保留供复查。升级安装器使用现有交互方式，出现完成页时由主人在客体确认。
- 首次客体实测：独立 0.0.1 安装成功，安装包与已安装主程序的 Authenticode 均为 Valid；通过生产页面设置真实应用配置并完成 0.0.2 安装器下载。验证脚本遗漏 events.listen 的宿主登记，导致只挂页面监听时收不到进度事件；下载返回成功后脚本误判失败并主动关闭应用，安装升级尚未触发。本次新增的证书信任已移除。
- 已修正验证脚本的事件登记、完成事件等待与注销，修正 Windows PowerShell 子进程退出码读取，并在失败清理后等待应用退出记录。原始结果保存在 `.tmp/tauri-only-cleanup/batch9-winvm/attempt1/`。脚本语法和延迟完成事件的订阅流程已检查，等待客体重跑，完整升级验收继续保留。

- 第二次客体实测：已收到 Started / Finished，真实宿主接受安装并记录 0.0.1 正常退出，随后记录 0.0.2 从已安装目录启动；主人截图的关于页显示 0.0.2。升级重启后脚本连接 loopback CDP 返回 ECONNREFUSED，停在配置读回之前；当前结果对应验证通道中断。本次证书信任已移除。
- 第二次记录保存在 `.tmp/tauri-only-cleanup/batch9-winvm/attempt2/`。升级安装与重启判定成立，剩余待办为已升级应用的配置、页面存储记录和数据文件读回。

- 补查结果（21:02，`.tmp/tauri-only-cleanup/batch9-winvm/finish-result.json`）为 `status: passed`：结合第二次生命周期记录，确认 `0.0.1 → 0.0.2` 下载、安装退出与升级重启；已安装主程序版本为 `0.0.2.0`，SHA-256 与预期构建一致，签名者证书指纹匹配。持久化设置中的 `theme` / `themeColor` / `sidebarCollapsed` 与升级前逐字段一致，数据文件标记保持；测试证书不再位于脚本检查的 LocalMachine Root 信任位置。
- 页面存储证据边界：补查脚本在测试 profile 的 LevelDB `.log/.ldb` 中检出测试键和标记，记录 `pageStorageRecordPreserved: true`；未通过页面 API 读回当前键值，原始文件命中也不等同于确认当前有效记录。loopback CDP 不可达的限制仍保留。按持久化文件核验口径，本地签名升级验收已完成；升级后渲染器实时读回未完成，正式 Release 发布与渠道可达性另行验收。
- 22:16 经 SSH 复查未发现名称匹配 AIO/Electron 的运行进程，测试安装、数据与 updater 目录仍保留；该观察不判定此前进程的退出原因。
- 客体远程通道已接通：旧 OpenSSH 服务端与客户端版本混杂，补生成主机密钥后自检仍以 `0xC0000139` 退出；改用官方 Win32-OpenSSH `10.4.0.0p1-Preview` 部署至独立安装目录后，服务启动并监听 22。宿主机通过已配置的 SSH 别名及 `BatchMode=yes` 已实测进入客体 PowerShell 5.1 并具备管理员权限。后续脚本和文件复核可直接远程执行；桌面 GUI 启动仍需单独验证，安装路径与连接配置见已忽略的 `.agents/local/vm-development.md`。
