# Electron 遗留 Tauri 限制清理清单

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
- [ ] 通用 Sidecar SDK：当前无配置入口和业务调用，后续按正式的程序注册与打包契约接入。插件 Sidecar 保留现有入口。
- [ ] 独立子 WebView：核对业务调用和嵌入式 WebContents 语义，保持与窗口入口的区分。
- [ ] Electron 自动更新：对齐发布渠道、安装包、签名和更新流程。
- [ ] 非 asset 自定义资源协议：核对实际协议注册和调用，按注册情况给出精确错误。

命令路由静态对照的候选（逐项排除宿主分支和已迁移的旧路径后处理）：

- [x] 拖拽会话 start_drag_session / end_drag_session；Windows 全局释放/ESC 检测接入 Native Addon。
- [x] 主题目录图片 list_directory_images、壁纸 get_system_wallpapers；壁纸探测复用三系统原生实现。
- [x] 头像缓存 read_app_data_file_binary；沿用应用目录的真实路径边界。
- [x] 文件操作 copy_path_force / move_path_force / resolve_path_for_security / inspect_file_operation。
- [ ] LLM Inspector 的代理启动、停止、状态和目标切换。
- [x] 正则批量应用与模式校验。
- [x] OCR 临时文件写入和清理。
- [ ] 图片配色批处理的扫描、分析、取消、链接权限与整理。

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
