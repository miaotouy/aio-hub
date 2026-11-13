# LLM 渠道后台运行时迁移待办

> 状态：阶段 1.1—1.2 已完成，1.3 桌面渠道请求、回退、诊断及带鉴权真实外部上游验收已完成；阶段 2 Windows / Linux 双桌面共用 Bun 后台、网络与安装资源已完成验证，Linux Tauri 原应用身份的正式 Debian 安装、桌面入口和就地资源更新已验收；macOS 待设备；2026-11-13 更新
> 目标运行时：Tauri 与 Electron 统一托管 Bun 独立后台；当前基线 Bun 1.4.4
> 关联方案：[LLM 虚拟渠道组合与统一模型回退](./llm-virtual-channel-investigation.md)
> 架构设计：[LLM Chat 与渠道管理 C/S 架构及 Bun 独立后台](../design/llm-chat-embedded-bun-cs-architecture.md)

## 目标

把渠道配置解析、凭据选择、请求执行、失败回退与执行记录从 Renderer 生命周期中迁出，由共用 Bun 后台持有。Renderer 继续负责绑定选择、流式呈现、审批和人工干预。Tauri 与 Electron 复用 `@aiohub/llm-core` 的渠道策略和业务服务，通过各自宿主适配器访问持久化、密钥和网络能力。

本轮先完成渠道执行，再完成双桌面 Bun 运行时交接。聊天与 Agent 任务在渠道服务稳定后迁移，自包含产物和无头交付随后完善；桌面内置与无头模式共享后台入口、业务模块和服务契约。

## 双桌面统一 Bun 网络传输

作为阶段 2 的下一项优先工作，在聊天与 Agent 任务迁移前推进。Tauri 与 Electron 的渠道请求和 `common.ts` 低层请求已接入共享 Bun Node 网络实现。桌面请求统一由 Bun 执行上游连接，路径为“Renderer → 宿主 IPC → Bun 渠道服务 → 上游”。

- [x] 复用 `src/background-runtime/host/network/node-transport.ts` 与 `node-fetch.ts`，将 Tauri Bun Worker 切换为与 Electron 共用的直接请求路径，移除该链路的 Rust 本地 HTTP 转发。
- [x] 为 Tauri 提供系统代理 / PAC 解析的薄宿主接口，由 Bun 按请求配置执行直连、HTTP(S) 或 SOCKS 代理；保持系统代理发现与实际网络传输的职责分离。
- [x] 沿用现有文件策略与上传边界，在共享传输层保留本地文件引用展开、multipart、流式与取消、超时、压缩解码、HTTP/1.1、请求级 TLS 策略和错误归因。
- [x] 核对 `common.ts`、Inspector 及其他 Rust LLM proxy 调用者，逐项交接桌面路径，再清理失去消费者的代理启动、端口 / token capability 和适配代码；移动端现有路径按其实际依赖保留。
- [x] 在 Windows / Linux 真实 Tauri / Electron Bun 后台复用网络契约测试，核对代理 / TLS、文件上传、流式取消与诊断归因，同步实现范围和迁移记录。
  - Linux Tauri：Bun `0.29.0-bun-worker` 真实生产资源 Debug 窗口已通过系统解析直连、HTTP(S)/SOCKS 自定义代理、TLS 严格/放宽、上传、取消、诊断与虚拟回退；刷新保持在途任务和退出回收通过。独立 KDE/PAC 样例已通过 HTTP、HTTPS、SOCKS5 和 DIRECT 选择；macOS 实机待设备。
  - Windows 双桌面：Tauri 生产资源 Debug / WebView2 与 Electron 默认 sandbox 生产资源窗口分别通过同批网络 fixture 的 15 项检查，以及虚拟渠道 SSE 回退、Embedding、模型列表、诊断脱敏、刷新保持与退出回收；证据见末尾 Windows 真实窗口复验记录。
  - Linux Electron：独立 Debian 测试包 `0.0.3` 正常安装后，默认 sandbox 生产窗口已通过同批 15 项网络检查、虚拟渠道回退、Embedding、模型列表、诊断、刷新保持与退出回收；证据见末尾 Linux 真实窗口复验记录。

- [ ] macOS 两端复验上述共享 Bun 网络契约，待可用设备。

## 当前基线

- [x] Tauri 由 Rust 管理应用随包分发的 Bun 子进程，JSON Lines 传递 Worker 请求和响应。
- [x] Windows x64 的 Bun 1.4.4 通过 Worker ready、ping 和虚拟渠道候选解析验证，并完成 release 安装包启动检查。
- [x] Linux x64 的 Bun 1.4.4 通过 Worker ready、ping 和虚拟渠道候选解析验证。
- [x] macOS x64 / arm64 的 Bun 1.4.4 与 Worker 跨平台资源准备完成，架构选择正确。
- [ ] macOS 的 Bun 1.4.4 通过 Worker ready、ping 和虚拟渠道候选解析验证，待设备。
- [x] 桌面请求按逻辑绑定提交后台，由后台固定配置并解析候选、选择 Key 和执行请求。
- [x] 删除 Tauri 隐藏 WebView 入口，Electron 已切换共享 Bun 后台，移动端路径不变。
- [x] 运行时准备直接读取 ZIP 中的目标 Bun 可执行文件，静态开发启动同步准备资源；Windows 便携版携带 `background-runtime/bun.exe` 与 `worker.cjs`。
- [x] Tauri / Electron 共用请求分派与错误响应，渠道配置错误按单次 RPC 返回。
- [x] Linux Electron 目录包内的 Bun/Worker、原生图片扩展与 tokenizer 资源通过实际加载、流式、取消和退出验证。
- [x] Linux Tauri Release Debian 包通过隔离解包运行、包内资源路径、请求、刷新、取消与正常退出验证。
- [x] Linux Electron 默认 sandbox 下的图形启动及两端隔离 Debian 系统安装、升级覆盖完成验证。
- [ ] macOS 桌面包完成 Bun 资源选择、启动与退出验证。
- [x] 验证 Windows / Linux 安装包中的 Bun/Worker 资源布局与升级覆盖行为。
  - Windows Tauri / Electron 同模板隔离 NSIS 样例均已完成安装、覆盖升级、后台资源修复与卸载；Tauri 页面请求验证使用现有 Release 验收构建，Electron 使用普通生产构建。Linux 两端隔离 Debian 样例已通过安装、升级、资源修复与卸载；Tauri 原应用身份的正式 Debian 升级、桌面入口、就地资源更新与修复也已完成，验收后恢复原安装。
- [ ] macOS 安装包中的 Bun/Worker 资源布局与升级覆盖验收，待设备。

Tauri Worker 由 Bun 打包为单文件 CommonJS，并通过随包 Bun 执行，当前交付为 `bun + worker.cjs`。Electron 复用相同入口与 JS bundle，由主进程管理独立 Bun 子进程，并通过私有宿主通道装配上下文、网络和资产策略能力。

当前 Worker 请求/响应与候选解析 DTO 见 `src/background-runtime/protocol.ts`，两端均使用 JSON Lines；Electron 进程适配器保持现有应用级生命周期与页面 RPC 门面。C/S 设计中的客户端命令、事件和远端协议为后续目标接口。

## 迁移阶段

### 1. 渠道后台完整执行

#### 1.1 渠道路由服务

- [x] 将共享候选解析函数接入后台 Worker。
- [x] 明确 Renderer 与后台之间的逻辑绑定请求、候选响应和执行记录契约；协议带版本，并统一结构化错误。
- [x] 渠道配置变更后，后台为新请求读取最新配置；每次请求固定配置快照及其版本，候选解析与实际执行使用同一份配置。
- [x] 补充覆盖物理渠道、虚拟绑定、禁用配置及无效绑定的少量契约测试。

当前路由 RPC 使用协议版本 2：请求以 `profileId + modelId + operation` 指定逻辑绑定，响应返回 `configurationRevision` 与候选引用。错误保留 `code/message/retryable`，Tauri 原生桥与 Electron 宿主均校验 Worker 响应版本。共享执行记录在成功和终止失败时携带路由版本。

桌面请求通过任务客户端提交逻辑绑定和用途输入；后台 scope 读取完整配置、凭据及已保存的网络策略，候选解析、Key 选择、成员回退与物理执行共用同一副本。配置编辑后的新请求读取新副本，在途请求沿用原配置；执行归因携带该副本的 revision。`channels.resolveCandidates` 保留显式诊断入口，通用请求门面已移除过渡期候选 RPC。

#### 1.2 配置、凭据与宿主能力

- [x] 由 Bun 渠道服务持有配置业务写入口和 revision，通过存储适配器兼容现有持久化格式；交接旧写入者。
- [x] 把 Key 选择、轮询状态和熔断状态接入后台渠道服务；凭据通过受控宿主能力读取，运行日志和普通请求快照不包含明文。
- [x] 为 Worker 定义最小宿主能力接口，覆盖凭据、持久化和网络传输；按操作授权并返回可分类错误。
- [x] 保留 Renderer 配置与 Key 管理调用门面，通过平台适配器切换后台实现。

配置业务服务位于 `src/llm-apis/configuration/configurationRuntime.ts`，经受限存储端口兼容原 profiles / secrets 文件、凭据 revision 配对、备份恢复和并发保存冲突。Tauri 与 Electron Bun Worker 共用该所有者；桌面 `useLlmProfiles` 门面及 Electron 兼容入口转发 `configuration.load/save`。宿主注入应用数据根，正常退出等待已接受配置事务排空。Key 选择、健康状态与轮询位置由共享 `keyStateRuntime` 持有，`keys.call` 承载增量操作，宿主广播哈希状态投影；模型执行端直接访问同一所有者。状态投影带 Worker 所有者标识与单调 revision，客户端可在后台重启后继续对账。配置与 Key 的桌面旧写入者均已交接。

共享 `ChannelModelServices` 通过配置、Key 和传输端口装配模型中间件，沿用协议适配、虚拟回退与 Embedding 分派。宿主网络能力见 `src/background-runtime/host/capabilities.ts`：Electron 注入共用 Node HTTP 适配器及 OS/PAC 解析，Tauri 在私有 stdin 初始化中注入 Rust 代理 capability，Bun 经该适配器保留系统/自定义代理、TLS 和本地文件处理。能力初始化完成后报告 ready；普通 RPC 无法替换网络 capability，运行时诊断保持脱敏。两端生产 Worker 已装配共享模型服务；面向 Renderer 的完整请求提交、事件与重连接口在 1.3 接线。

#### 1.3 请求执行与回退

- [x] 将模型执行路由、适配器分派、虚拟渠道回退和重试预算组合成后台服务入口，复用 `@aiohub/llm-core`。
- [x] 让后台拥有单次请求中的候选、Key 选择和尝试记录；Renderer 接收流式增量、终态和可展示错误。
- [x] 贯通取消、超时和流式生命周期；窗口刷新或关闭不丢失应用级请求状态，客户端重新连接后可查询后台状态。
- [x] 使用获授权的真实外部上游核对带鉴权流式结果、流中取消、Inspector、回退顺序和执行记录。消费者交接与旧 proxy 清理已完成；代理/TLS 的 transport 边界沿既有 Windows／Linux fixture 验证，当前授权渠道为 HTTP loopback，TLS 不适用。

**1.3 当前进展**：双桌面 Worker 已接入 `ChannelTaskRuntime`，开放 `channels.getTaskInfo/prepareInput/writeInput/releaseInput/submit/read/readDiagnostics/readOutput/cancel/release/list`。Chat、独立 Embedding、统一模型请求 Rerank、专用语音转写、结构化决策、同步图片/语音生成与视频/音乐任务可通过该入口执行，后台持有配置快照、Key、尝试记录和取消控制器；短 RPC 提交后立即返回回执，流式结果按游标读取。任务归应用所有，刷新或关闭提交窗口后继续执行。事件缺口返回文本/推理与响应分段快照，终态结果保留十分钟；释放结果后保留短期去重回执，过期请求标识与旧 Worker 所有者均拒绝重新执行。当前协议和缓存边界见 [C/S 设计的渠道任务入口](../design/llm-chat-embedded-bun-cs-architecture.md#当前渠道任务入口阶段-13)。

`useLlmRequest` 的桌面普通 messages Chat 已切换到后台任务客户端，接回流式、推理与响应分段回调；Inspector 与请求快照通过独立的有界脱敏诊断链路回放。显式逐 Key 探测提交已保存 Key 的哈希引用，由后台校验并选取。提交回执不确定时使用原标识对账，连接中断保留任务引用，Worker 更换后停止自动重发。独立 Embedding 的 `callEmbeddingApi` 门面也已交给后台任务客户端，物理渠道维度探测可使用尚未录入的模型 ID，后台在固定配置快照内创建临时路由；渠道配置保持原样。统一模型请求的 Rerank 也已接入后台，通过共享协议发出真实 HTTP 请求，返回结构化排序、原文档索引及尝试归因；支持物理渠道与虚拟主备。设置页的直接 Chat、Embedding 与 Rerank 探测已通过临时配置引用接入同一后台，支持未保存/禁用渠道、显式 Key 与端点覆盖；草稿独立于已保存配置及常规 Key 轮询状态。`callDecisionApi` 与统一模型请求的结构化决策已交给后台，支持 TypeSafe / OpenRouter、同协议虚拟主备及结构化结果归因；显式协议/Key 调用和设置页决策探测使用隔离草稿。仲裁状态机与审批授权沿用当前消费者。模型列表获取与设置页列表探测已使用独立 `models` 任务，空模型渠道草稿可直接查询，后台持有请求与诊断；模型身份与能力元数据沿用前端导入流程。同步图片/语音探测已复用草稿路径，并保留昂贵媒体请求的显式确认。专用语音转写已复用同一后台模型任务，使用独立 `transcription` 路由与共享 multipart 协议，支持物理/虚拟绑定及文件引用。Suno / MiniMax 音乐生成及 MiniMax 翻唱预处理已进入同一后台任务。媒体终态结果已支持任务级有界分块传输，大图片与二进制音频通过引用交接，客户端取完后释放任务；Responses 重放数据保持原样。同步图片与语音生成已接入 ports 注入的共享执行器，保留 OpenAI 编辑/遮罩、OpenRouter、Gemini、SiliconFlow、xAI 及二进制 TTS 协议；虚拟 image/audio 按现有候选策略回退。媒体工具的队列、会话持久化和结果资产导入仍由现有消费者持有。视频创建、轮询、结果下载与进度也已交给后台，支持 OpenAI、OpenRouter、Ark、Agnes 与 Gemini；上游接受任务后固定物理渠道，创建前的可重试失败沿用候选策略。Suno 保留全部音频、视频和封面结果；MiniMax 保留歌词生成、器乐、单步/特征翻唱和 hex/URL 音频。MiniMax 成功生成歌词后固定当前成员，后续合成失败停止。工具的翻唱预处理按显式 `musicAction` 提交绑定与音频来源，结果经 `musicCoverPreprocess` 返回；源标识、有效期和表单回填仍在工具消费者中维护。

超过 512 KiB 的模型 options 通过 `prepareInput/writeInput/releaseInput` 交接单次任务引用，每块最多 192 KiB；普通提交仅带绑定与 inputId。Blob 参考图和遮罩先规范化，文件引用沿用宿主读取。单份输入最多 64 MiB、Worker 待传输输入合计 256 MiB，默认最多 8 份、一分钟期限；半截、跨任务、冲突写及不合规输入在执行前拒绝，重复写可对账，取消和失败释放准备容量。刷新后的终态输出仍按原引用取回。双桌面隔离实例已验证大参考图/遮罩、文件引用、五类图片协议、图片/音频主备、草稿探测、取消/超时及刷新中途继续执行；使用本地 HTTP 对端和样例凭据。大预览帧已通过任务资源引用交接；双桌面代理/TLS 和公开上游模型列表已对照，带鉴权真实上游的流式、取消与 Inspector 已完成。

代理策略与 VCP 地址已由 Worker 从宿主指定数据根读取，并固定到请求 scope；设置保存后用于新请求，在途请求沿用原副本。Renderer 仅提交请求头模板所需的窗口呈现身份。任务元数据保存在应用数据根的 `llm-runtime/task-records.json`；Worker 重建后将原在途记录转为 `interrupted`，旧任务引用可查询。结果、事件与媒体缓存由当前 Worker 持有。阶段 1.3 的前三项及带鉴权真实上游对照已完成；本地网络边界与公开模型接口已有双桌面证据，详细记录见文末 2026-11-13 验收段落。

### 2. 双桌面统一 Bun 后台

共享上下文实现已迁入 `src/background-runtime/context/`，附件文件策略、安全路径和宿主请求/响应客户端位于 `host/`。`BackgroundRuntimeServices` 按宿主能力装配上下文、模型与渠道任务，统一负责退出回收；Electron 原路径保留兼容导出，正式 Electron Bun 进程已使用共享所有者。上下文业务只依赖资产根和当前文件策略端口。

Windows Bun 1.4.4 已通过真实子进程的 CJS bundle 验证：加载现有 N-API 图片模块、PNG/JPEG/WebP 编码、4 张长图切片、真实 gzip tokenizer 资产与精确计费，同时覆盖缓存撤权、字节快照、取消和关闭回收。两端均已接入共享 Bun `0.29.0-bun-worker`。Electron 开发态准备本地 gzip 资产，分发包将 Bun/Worker 放入 `resources/background-runtime/`，图片扩展与 tokenizer 从 `app.asar.unpacked` 读取；Windows 真实目录分发包已完成启动、模型流式与退出验证。

- [x] 复用 Electron 已有 `BackgroundContextServices`、`BackgroundModelServices` 及共享核心，将业务实现迁入可共享模块；保留现有上下文与模型能力。
- [x] 抽离 `process.parentPort`、utility process 消息封装和宿主服务依赖，为 Tauri / Electron 分别提供生命周期与平台能力适配器。
- [x] 两端接入同一 Bun 业务运行时和业务协议；完成既有能力交接后再切换 Electron 启动入口，收敛被替代的 Node Worker 路径。
- [x] 验证 Worker 异常退出后的请求失败表现、中断状态、下一次启动恢复可见记录及应用退出回收；任务执行恢复按专门策略处理。
- [x] 补齐 Linux 的启动、就绪、退出和资源布局验证，核对两端上下文、模型、流式与取消链路；沿用 Bun 加 JS bundle 的交付方式。
  - Linux x64：Tauri 生产前端 Debug 和 Release Debian 解包运行均已通过就绪、虚拟绑定、模型/向量/决策/列表、诊断、刷新、取消与正常退出；Release 确认使用包内资源路径。Electron 实际目录包和 Debian 包中的 Bun、N-API 图片扩展及 tokenizer 已通过后台执行验证；默认 sandbox 生产窗口与 Main/Worker 生命周期、两端隔离 Debian 安装升级、资源修复及卸载也已通过。共享 Bun 网络切换后的两端真实窗口复验已完成。
  - Linux Tauri 原应用身份的正式 Debian 安装、桌面入口、后台资源更新与修复已完成，见末尾验收记录。
- [ ] macOS 两端完整链路及安装升级实机验收，待设备。
- [x] 清理已迁入的 Renderer 路由与执行所有权，保留移动端原有适配；同步渠道架构和 Electron/Tauri 开发文档的实际实现范围。

### 3. 聊天与 Agent 任务迁移（后续阶段）

依赖阶段 1、2 的渠道执行入口和共用运行时。后续迁移会话权威状态、上下文管道和 Agent/工具编排，补齐任务记录、事件缓冲、快照与重连对账。窗口断开后任务由后台持有；后台退出后先恢复可见记录及中断状态，再按具体任务能力恢复执行。

详细约束见 [C/S 设计第 4—6 节及 Phase 3](../design/llm-chat-embedded-bun-cs-architecture.md#phase-3-聊天与-agent-任务迁移)，施工任务在对应阶段另立清单。

### 4. 自包含交付、无头部署与远程接入（后续阶段）

业务迁移后完善 Bun compile 自包含产物，桌面托管与无头启动装配同一后台入口、业务模块及各自宿主适配器。先明确原生组件依赖、平台能力组合和 Dedicated 数据根目录，完成无 GUI 启动，再接远程鉴权、设备授权与多客户端。

详细约束见 [C/S 设计第 7—9 节及 Phase 4](../design/llm-chat-embedded-bun-cs-architecture.md#phase-4-自包含交付、无头部署与远程接入)。原生扩展、共享库、辅助进程和静态 Web UI 按实际交付需求列明。

## 迁移边界

- Bun 渠道服务承担模型候选、凭据选择、物理请求执行、失败回退与执行归因；双桌面上游网络传输优先统一到 Bun，共用现有 Node 网络实现。
- LLM Core 保持宿主无关，包含候选解析、执行策略与可复用数据契约。
- 宿主适配器提供最小化的密钥、系统代理解析和持久化能力；桌面上游连接统一由 Bun 持有。Worker 凭据通过受控通道传递，命令行和日志保持脱敏。
- Renderer 继续处理用户绑定、流式视图、审批交互和人工控制。
- 现有持久化格式保持兼容；SQLite 或其他事务存储改造另行评估和规划。
- 本清单维护渠道执行与双桌面统一运行时的实施任务，聊天、无头和远端阶段仅记录依赖与架构入口。

## 推进规则

- 按阶段迁移，每阶段保持 Tauri 与 Electron 可运行；完成一项后更新本清单和对应架构文档。
- 验证围绕公共行为与真实运行链路，优先测试路由/执行契约和对应桌面宿主，不增加重复的实现细节测试。
- Bun 当前基线为 1.4.4，运行时版本与根 `packageManager` 对齐，后续随项目配置维护；打包脚本校验官方发布资产 SHA-256。
- 单文件可执行交付在业务迁移后完善；运行时、原生扩展与共享库按平台/架构验证并记录实际依赖。

## 阶段 1.1 验证记录（2026-11-07，Windows x64）

- 共享核心、后台 RPC、Renderer 桥和 Electron 模型执行的相关测试通过；并发 HTTP 用例验证旧请求固定原端点、模型、凭据和请求头，新请求读取更新配置，成功与失败记录保留路由版本。
- 真实 Tauri Bun 1.4.4 与 Electron Node utility process 均通过物理/虚拟候选解析、配置错误结构化传回、旧协议客户端拒绝及错误后的继续调用。验证使用 Dev Control 独立数据目录和显式样例配置。
- 前端、Electron 与 LLM Core 类型检查、Rust 编译检查、平台隔离检查及 Vite 生产构建通过。

## 阶段 1.2 配置交接验证（2026-11-07，Windows x64）

- 真实 Tauri Bun 1.4.4 与 Electron Node utility process 均通过门面保存、后台读取、并发旧 revision 冲突和凭据配对检查；Renderer 刷新后保持原 Worker，配置重新加载一致。
- 在隔离样例目录延迟文件锁，保存已接受后正常退出；两端均完成结构文件写入并回收 Worker。后台服务关闭入口后拒绝新增 RPC，已接受事务继续排空。
- 配置、文件边界、模型服务、宿主和运行时相关测试 59 项通过；配置门面与凭据既有用例通过。前端与 Electron 类型检查、平台隔离检查、Rust 编译检查及 Vite 生产构建通过。

## 阶段 1.2 Key 状态交接验证（2026-11-07，Windows x64）

- 真实 Tauri Bun 与 Electron Node 均通过门面 / RPC 共用轮询、熔断后切换、全部禁用原因、哈希状态投影及错误凭据脱敏检查；主窗口修改后，另一真实窗口的状态投影同步更新。
- Renderer 刷新沿用同一 Worker，Key 禁用和熔断状态保持；终止隔离 Worker 后，下一次调用重建所有者，加载持久状态，原客户端接受新所有者较低的 revision。
- 延迟隔离实例的 Key 文件锁，增量操作已接受后正常退出；两端均完成状态写入并回收 Worker。
- 配置、Key 所有者、后台 RPC、模型、宿主、文件及生命周期相关测试 69 项通过，既有前端 Key 行为测试 8 项通过。前端与 Electron 类型检查、平台隔离检查、Rust 编译检查及 Vite 生产构建通过。

## 阶段 1.2 网络能力交接验证（2026-11-07，Windows x64）

- 原 Node HTTP、协议执行与后台模型相关测试持续通过。正式 Bun 1.4.4 子进程分别使用共用 Node 网络适配器和 Rust capability HTTP 适配器，完成共享模型服务的 SSE、虚拟回退、流中取消、请求超时及本地代理错误分类；HTTP 对端使用显式样例服务。
- 私有初始化测试验证：宿主初始化前拒绝调用，同一 Worker 只接受一次网络能力注入，普通 RPC 响应保留诊断信息且未带入 capability token。
- 真实 Windows Tauri / Electron 均通过更新后的 ready 与配置 RPC 验证，运行时版本分别为 0.7.0-bun-worker / 0.9.0-node。完整 Renderer 后台请求链与真实上游验证继续按 1.3 实施。
- 相关后台测试 81 项、前端传输测试 16 项通过；前端与 Electron 类型检查、平台隔离检查、Rust 编译检查及 Vite 生产构建通过。

## Bun / Node 对照验证（2026-11-06，Windows x64）

本地对照版本为 Bun 1.4.4、Node 22.17.0、Node 26.13.0。临时脚本与原始报告保存在仓库内 `.tmp/bun-node-features/`。

- 当前 `target: "bun"`、CommonJS 产物在 Bun 下正常响应；Node 两版均退出码 0 且没有输出，不能把该产物直接交给 Node 作为回退。
- 为同一 Worker 源码生成临时 `target: "node"`、CommonJS 产物后，三版运行时均通过 ready、ping、候选顺序、禁用成员错误、未知方法错误、无效 JSON 错误码、心跳及 stdin EOF 退出检查。比较时排除时间戳、PID 等动态字段。
- 独立本地能力探针在三版均通过：分块 UTF-8 SSE 读取、等待响应头期间的 AbortController 取消、自定义请求头、中文路径二进制读写与重命名、SHA-256、子进程 UTF-8 标准输入输出。这些探针与真实上游请求链分别记录。
- 直接执行 `src/background-runtime/worker.ts`：Bun 成功；Node 22.17.0 默认命令报 `ERR_UNKNOWN_FILE_EXTENSION`；Node 26.13.0 在 llm-core 无扩展名导入处报 `ERR_MODULE_NOT_FOUND`。
- 无效 JSON 的稳定错误码同为 `INVALID_REQUEST`，解析器错误文字有差异。错误处理应使用错误码。
- 当前 Worker 的 `runtime.getInfo.engine` 固定为 bun；对照版本身份由实际可执行文件与独立探针确认。后续若支持多运行时，需要调整该诊断字段。
- 真实上游流式执行、流传输中途取消、代理/TLS、原生扩展、资源占用和跨平台差异仍待对应迁移阶段验证。

## 阶段 1.3 后台任务入口验证（2026-11-07，Windows x64）

- Tauri Bun `0.8.0-bun-worker` 与 Electron Node `0.10.0-node` 已接入同一任务协议。真实双桌面隔离实例使用本地 HTTP 假上游，验证重复提交只发送一次上游请求、SSE 游标读取、虚拟渠道按 primary → backup 回退、流中取消、等待响应头超时及独立 Embedding。
- 刷新真实主窗口后 Worker 与任务所有者保持，按原游标读取剩余输出；请求在途编辑配置时，旧任务沿用原 revision，新任务读取更新 revision。真实分离窗口提交后关闭，主窗口仍可查询任务并读取成功结果。
- 共享调度在成功、失败和取消时发布尝试投影；后台保留实际渠道与模型归因，错误消息通过固定投影脱敏。物理 Embedding 任务经共享 Key 选择与健康策略，取消后保留所选 Key 的健康状态。
- 相关后台测试 10 文件 / 90 项、共享核心渠道测试 19 项通过；两种 Bun 网络适配器均覆盖任务协议、失败尝试与流中取消。前端 / Electron / LLM Core 类型检查、Rust 编译检查、平台隔离检查及 Vite 生产构建通过。
- 真实外部上游、代理/TLS、Inspector 和现有消费者交接继续按本节实施。

## 阶段 1.3 桌面 Chat 门面与诊断交接验证（2026-11-07，Windows x64）

- Tauri Bun `0.9.0-bun-worker` 与 Electron Node `0.11.0-node` 的实际 `useLlmRequest` 门面均通过本地 HTTP 样例上游验证：SSE、保存 Key 的显式探测、流中取消、等待响应头超时、primary → backup 回退、Inspector 响应与请求快照完成回调。快照完成在响应分段回调之后送达。
- 真实主窗口提交在途请求后刷新，两端沿用原 Worker 和任务所有者；通过原任务引用和 cursor 取得后续输出及完整终态。会话与聊天 UI 的自动重连对账仍按后续聊天迁移实施。
- 诊断按需采集，与普通任务投影分开读取；请求头、敏感 URL 参数及已知凭据脱敏，响应网络分块之间拆开的凭据也会遮罩。诊断超限、读取失败及消费回调异常保持模型结果正常返回。
- 本批相关测试 13 文件 / 99 项通过，正式 Bun 子进程的 Node 与 Rust 两种 transport 均验证业务请求标识、诊断正文与完成水位。前端与 Electron 类型检查、平台隔离检查、Rust 实际启动编译及 Vite 生产构建通过。
- 普通 messages Chat 已迁移；媒体、转写、Rerank、独立 Embedding 门面和后台偏好读取继续推进。真实外部上游及代理/TLS 对照继续保留在阶段 1.3。

## 阶段 1.3 独立 Embedding 门面交接验证（2026-11-07，Windows x64）

- Tauri Bun `0.10.0-bun-worker` 与 Electron Node `0.12.0-node` 的实际 `callEmbeddingApi` 门面均通过本地 HTTP 样例上游验证：物理动态模型、单目标虚拟绑定、传输观察器、Inspector、响应读取中的取消和等待响应头超时。
- 桌面调用按 `profile.id` 引用已保存的渠道；即使调用方副本带有其他 URL 或 Key，后台仍使用权威配置和共享 Key 所有者。物理未录入模型在请求 scope 内临时参与路由与执行归因，配置中的模型列表保持原样；虚拟模型沿用显式绑定约束。
- 真实主窗口提交 Embedding 后刷新，两端保持 Worker 与任务所有者，原任务引用可读取完整向量结果与实际目标。会话与整批知识库作业的恢复仍随各自任务所有权迁移。
- Chat 与独立 Embedding 复用提交去重、连接中断后的任务引用、取消确认、错误分类和终态释放逻辑。Embedding 的后台诊断按实际物理尝试采集，通过同一脱敏、水位与回放协议交给调用方。
- 相关测试 14 文件 / 103 项通过；Browser Embedding 既有用例 2 项通过；正式 Bun 子进程的两种网络适配器验证独立客户端、动态路由及脱敏观察事件。前端与 Electron 类型检查、平台隔离、Rust 实际启动编译和 Vite 生产构建通过。
- 阶段 1.3 继续推进媒体、转写、Rerank、直接探测消费者、后台偏好读取及真实上游与代理/TLS 对照。

## 阶段 1.3 统一模型 Rerank 执行验证（2026-11-07，Windows x64）

- 删除旧 OpenAI 重排分支的模拟成功响应。统一模型请求通过共享 Rerank 协议实际发送请求，OpenAI 兼容与 Cohere 共用执行器，返回 `LlmResponse.rerank`；校验文档、topN、结果索引、重复项和有限分数。
- 桌面 `useLlmRequest` 的 Rerank 复用现有模型任务 DTO、凭据选择、主备回退及诊断链路；查询和文档在回退中保持原样，诊断响应字节沿用非流式业务语义，结果公开前仍可按策略回退。
- 真实 Tauri Bun `0.11.0-bun-worker` 与 Electron Node `0.13.0-node` 使用隔离数据和本地 HTTP 样例上游，通过物理重排、已保存 Key 引用、业务 requestId、topN、虚拟 primary 503 → backup、读取中取消、等待响应头超时及无效结果拒绝。Inspector 和请求快照收到脱敏诊断与结构化终态。
- 主窗口提交重排后刷新，两端均保持 Worker 和任务所有者；原引用读到完整排序结果及 rerank 归因。正式 Bun 子进程的两种网络适配器也通过物理与主备重排客户端验证。
- 后台相关测试 15 文件 / 121 项、LLM Core 3 文件 / 47 项、Browser Embedding/Rerank 2 文件 / 3 项通过；前端、Electron 和 LLM Core 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。
- 设置页直接重排探测、媒体、转写、后台偏好读取与真实外部上游/代理 TLS 对照继续推进；阶段 1.3 保持进行中。

## 阶段 1.3 专用语音转写交接验证（2026-11-07，Windows x64）

- `useLlmRequest` 的专用 STT 请求已交给后台，沿用模型任务 DTO 的 `transcriptionInput`；新增独立 `transcription` operation、`openai-audio-transcriptions` 路由和端点覆盖，避免沿用 Chat 协议归因。移除旧提前返回分支，成功 Key 健康更新与请求捕获收尾进入统一执行流程。正文位于 `content`，语言、时长和分段保留在 `LlmResponse.transcription`。
- 共享 OpenAI multipart 执行器供 Browser 与双桌面 Worker 使用。客户端将 Uint8Array 转为可传输 Base64，任务入口校验音频来源；桌面音频转写引擎直接提交资产文件引用，native 网络策略同样通过宿主流式上传，长音频沿用原有文件边界。
- 虚拟渠道可配置 Rerank 和语音转写用途；转写候选检查 ASR 能力，主备保持同一音频及提示，每次尝试使用成员自身 Key、网络和端点。模型编辑器可单独设置转写协议及路径。
- 真实 Tauri Bun `0.12.0-bun-worker` 与 Electron Node `0.14.0-node` 使用隔离样例配置及本地 HTTP 对端，通过 2 MiB 文件上传、含非 ASCII 字节的音频、已保存 Key 引用、虚拟 primary 503 → backup、响应读取中取消、等待响应头超时及结构化诊断。上游确认文件字节数与二进制前缀一致。
- 两端刷新主窗口后保持原 Worker 与任务所有者，原引用可读取正文、语言、时长、分段及实际渠道。Electron 再次核对窗口 timeOrigin 已变化且任务仍 running 后完成上游响应。渠道请求的刷新存续已验证；转写队列、FFmpeg 与衍生文本写入的任务所有权仍按后续阶段迁移。
- 后台相关 8 文件 / 91 项、Core 3 文件 / 47 项、Browser 与转写消费者 6 文件 / 16 项通过；两种正式 Bun 网络适配器均覆盖文件引用、字节音频和转写主备。前端、Electron 和 Core 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。真实设置页走查确认转写用途、成员排序和配置状态正常。
- 阶段 1.3 继续交接设置页直接探测、媒体生成及真实外部上游/代理 TLS 对照。后台网络偏好读取已完成，见后续验证记录。

## 阶段 1.3 后台网络偏好交接验证（2026-11-07，Windows x64）

- Worker 从宿主指定数据根读取已保存的代理策略及 VCP 地址，固定到每个请求 scope。读取器只返回这两项投影，兼容 UTF-8 BOM、缺失文件默认值和旧设置写入期间的短暂半截 JSON；文件格式错误返回固定、可恢复的错误消息。
- 任务 scope 保留窗口呈现身份，供已有请求头模板使用；代理和 VCP 字段在任务入口拒绝。共享 RPC 升为版本 2，两端宿主均拒绝旧协议。
- 真实 Tauri Bun `0.13.0-bun-worker` 与 Electron Node `0.15.0-node` 使用隔离样例数据和两台本地 HTTP 假代理，通过保存代理切换、Renderer 内存值覆盖尝试、VCP 工具消费兼容性变化、损坏设置在上游前失败、重新保存恢复及窗口刷新后继续请求。刷新保持原 Worker / 任务所有者，继续使用已保存代理。
- 行为测试验证旧 scope 保持原代理与 VCP 兼容性，新 scope 使用保存后的策略；同时覆盖取消读取、无效配置脱敏及策略注入拒绝。后台相关 7 文件 / 86 项、Browser 桥与共享分派 2 文件 / 13 项通过；前端与 Electron 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。
- 阶段 1.3 继续交接设置页直接探测和媒体生成，随后完成真实外部上游及代理 TLS 对照。阶段 2 的 Electron Bun 切换与跨平台验证仍在后续队列。

## 阶段 1.3 设置页草稿模型探测交接验证（2026-11-07，Windows x64）

- 设置页 Chat、Embedding 和 Rerank 探测已复用后台模型任务。配置准备入口接收未保存的物理渠道草稿，返回单次、限时引用；普通任务提交只包含引用与业务输入。客户端变更编辑表单后，已准备的草稿保持原快照。
- 显式 Key、禁用渠道、端点覆盖和自动协议选择沿用原操作语义。显式端点检查在草稿内清除对应模型的旧路由选择，正式配置保持原样。草稿选择自己的首个/显式 Key，逐 Key 检查仍由设置页按检查结果调用既有健康状态门面，普通草稿请求保持常规轮询和健康存储。
- 草稿引用使用后取走，等待使用的引用一分钟过期、数量上限 32、单份最大 1 MiB；客户端结束时释放剩余引用，Worker 退出时清空。过期或未知引用在访问上游前失败，已接受任务的重复提交沿用原回执。
- 真实 Tauri Bun `0.14.0-bun-worker` 与 Electron Node `0.16.0-node` 使用隔离数据及本地 HTTP 假上游，通过三类端点检查、流式增量、首响应诊断、显式 Key、草稿与保存配置隔离、取消和超时；刷新真实窗口后保持原所有者与在途草稿请求，按原引用读取成功结果。任务 DTO 和 Inspector 请求诊断均通过凭据脱敏核对。
- 草稿取消集成验证发现取消信号后的轮询可形成忙循环，已调整为持续让出事件循环，确保网络清理与终态查询能够完成。后台相关 8 文件 / 92 项、设置页及桥接相关 5 文件 / 44 项通过；前端与 Electron 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。
- 后续继续交接模型列表、结构化决策与媒体执行/探测，并完成真实外部上游及代理 TLS 对照；阶段 1.3 保持进行中。

## 阶段 1.3 结构化决策与协议探测交接验证（2026-11-07，Windows x64）

- `callDecisionApi` 和统一模型请求通过 `decisionInput` 进入后台任务，复用共享 TypeSafe System One / OpenRouter Decisions 协议、配置快照、Key 选择、请求头模板及网络策略。结构化答案位于 `LlmResponse.decision`，执行归因随结果返回；普通调用仅提交保存绑定及业务输入。
- 显式协议或 Key 的兼容调用、设置页两种决策协议探测复用单次草稿引用，支持禁用/未保存渠道及端点覆盖，正式配置与常规 Key 状态保持原样。虚拟渠道显式覆盖引导到成员探测；扩展字段在 admission 阶段禁止覆盖模型、状态、问卷与资产。
- 同协议虚拟主备在 HTTP 503 时转备，缺少必答项等语义错误按 `non_retryable_error` 停止。候选协议一致性与现有 fail-closed 策略保持一致。仲裁状态机、审批授权和工具执行的所有权按后续阶段迁移。
- 真实 Tauri Bun `0.15.0-bun-worker` 与 Electron Node `0.17.0-node` 使用隔离样例与本地 HTTP 假上游，通过两种协议、保存配置优先、资产/请求头、503 主备、语义错误停止、草稿探测、取消、超时及诊断脱敏。刷新后确认窗口 timeOrigin 更新、原任务仍在途且所有者保持，随后按原引用读取结构化答案。
- 后台相关 8 文件 / 86 项、Browser/设置页/仲裁器 4 文件 / 53 项、Core 4 文件 / 63 项通过；前端、Electron 与 Core 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。阶段 1.3 继续交接模型列表、媒体请求与探测，并补充真实外部上游及代理 TLS 对照。

## 阶段 1.3 模型列表与列表探测交接验证（2026-11-07，Windows x64）

- `fetchModelsFromApi` 的桌面路径及设置页列表探测使用后台 `models` 任务，复用草稿准备、取消、超时、诊断与查询回执。草稿允许空模型列表，支持未保存/禁用渠道、显式 Key 和自定义端点；普通提交只携带草稿引用、渠道 ID、请求标识及超时。
- 物理渠道发现继续使用自身首个/显式 Key，保持常规 Key 轮询和健康状态。后台复用 Core 的模型列表协议，返回原始响应及 Provider 模型投影；前端继续物化模型身份、能力和发现路由。OpenRouter 保留 `output_modalities=all`，Ollama 保留原生 `/api/tags` 路径。
- 请求凭据及自定义请求头经后台诊断脱敏；缓存状态、缓存期限等安全响应头继续用于既有模型列表日志，未知头值保持遮蔽。调用方传入凭据或端点等任务选项在 scope 创建前拒绝。
- 真实 Tauri Bun `0.16.0-bun-worker` 与 Electron Node `0.18.0-node` 使用隔离数据和本地 HTTP 假上游，通过空模型草稿、自定义端点、显式 Key、请求头模板、OpenRouter / Ollama、设置页列表探测、取消及超时。窗口刷新后确认 timeOrigin 更新、原所有者和在途请求保持，按原引用读取模型列表；保存配置与草稿源对象保持原样。
- 后台相关 7 文件 / 82 项、Browser 模型列表与设置页探测 2 文件 / 25 项通过；前端与 Electron 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。阶段 1.3 剩余媒体请求与探测、真实外部上游及代理 TLS 对照；双桌面 Bun 统一仍按阶段 2 推进。

## 阶段 1.3 媒体终态结果分块交接验证（2026-11-07，Windows x64）

- 后台任务增加 `channels.readOutput`，媒体二进制及超过 64 KiB 的 Base64 通过任务内不透明引用交接，读取按所有者与任务校验，单次最多 192 KiB 原数据。终态 JSON 回执继续限制 4 MiB；含媒体的较大回执连同完整 Provider 重放数据转为 JSON 引用，客户端取回后恢复原响应结构。
- 每任务媒体资源最多 64 MiB，Worker 合计最多 256 MiB，超过容量返回可行动错误。共享二进制音频只保留一份资源；释放、过期、响应投影失败与后台退出均归还容量。资源沿用 Worker 内存所有权，重启后的中断可见记录按阶段 2 推进。
- 通用客户端保持现有 Base64 / ArrayBuffer 类型与响应字段，取回全部数据后释放任务；传输中断保留原成功任务和引用供对账。任务 DTO 与媒体 JSON 封装中的执行归因统一完成 revision 补全及错误脱敏。
- 真实 Tauri Bun `0.17.0-bun-worker` 与 Electron Node `0.19.0-node` 使用隔离配置及本地 HTTP 对端，通过 Responses 返回约 4 MiB 的有效 PNG（Base64 约 5.3 MiB），取回字节与原图一致，完整重放条目保持原样。普通任务 read 最大约 1.1 KiB，媒体分块约 256 KiB。取回第二个分块前刷新窗口，确认 timeOrigin 更新后按原引用重新取回，释放后原媒体引用失效。
- 后台相关 7 文件 / 81 项通过，覆盖大图片与重放数据、二进制音频共享、跨任务引用隔离、容量释放/过期/失败回收、传输中断及取消。前端与 Electron 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。本批完成媒体终态传输基础，专用生成协议、附件输入、大预览帧及媒体探测继续推进。

## 阶段 1.3 同步媒体执行与大输入交接验证（2026-11-07，Windows x64）

- 同步图片/语音生成及设置页媒体探测交给后台任务，执行器通过 ports 注入共享网络能力。保留 OpenAI 编辑/遮罩、OpenRouter 图片端点、Gemini、SiliconFlow seed/timings、xAI 参数过滤及 TTS 实际返回格式；虚拟 image/audio 沿用现有主备策略。媒体工具的排队、会话和结果资产导入沿用现有消费者。
- 超过 512 KiB 的 options 通过任务绑定的单次 inputId 上传，单块最多 192 KiB，普通 submit 只含引用与模型绑定。Blob 参考图/遮罩先规范化，文件引用由宿主读取。单份最多 64 MiB，Worker 待传输合计 256 MiB，默认最多 8 份、一分钟期限；完整上传、owner/request 匹配和展开 admission 校验后才可执行。冲突写/半截输入拒绝，重复写及提交回执丢失可对账，取消/失败归还容量。
- 真实 Tauri Bun `0.18.0-bun-worker` 与 Electron Node `0.20.0-node` 使用隔离配置和本地 HTTP 对端，验证有效大 PNG Blob 与 mask 的 multipart 字节、样例文件引用、五类图片协议、图片/音频主备、WAV 原字节及共享 ArrayBuffer、禁用渠道草稿探测、取消与超时。大参考图使用 29 次分块写入，单次 RPC 约 256 KiB，submit 小于 1 KiB。
- 两端在图片请求执行中真实刷新窗口，核对 timeOrigin 已变化、原任务仍在执行；原引用取回终态的 4,196,671 字节 PNG 与原图一致。后台相关 10 文件 / 104 项、Browser/设置页 2 文件 / 23 项、Core 媒体/虚拟渠道 4 文件 / 46 项通过；前端与 Electron 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。
- 阶段 1.3 继续处理异步视频/音乐、大预览帧和真实外部上游及代理/TLS 对照；阶段 2 的双桌面 Bun 统一尚未完成。

## 阶段 1.3 视频任务交接验证（2026-11-07，Windows x64）

- 桌面视频请求由 ports 注入的共享执行器负责创建、轮询和结果下载，沿用 OpenAI、OpenRouter、Ark、Agnes 与 Gemini 协议、参考帧与 Provider 参数。进度与上游任务 ID 经已有事件/缺口快照交付；终态视频恢复原 URL / ArrayBuffer 契约，较大二进制使用任务资源分块。
- 虚拟 video 在创建阶段的明确可重试失败后可转备；收到上游任务快照后固定原渠道，轮询或下载失败保留停止归因，避免再次创建。后台统一期限覆盖轮询等待和下载，取消停止本地轮询及在途传输；远端作业的终止由 Provider 能力决定。完成的轮询等待及时释放取消监听。
- 真实 Tauri Bun `0.19.0-bun-worker` 与 Electron Node `0.21.0-node` 使用隔离数据和本地 HTTP 对端，通过五类视频协议、进度、创建 503 转备、接受后轮询 503 停止、取消及超时。有效样例 MP4 为 822,631 字节，分块取回后与源文件一致；submit 小于 1 KiB，普通任务 read 最大约 1.8 KiB。
- 两端在视频轮询中真实刷新，核对 timeOrigin 更新与原任务/进度保留，再按原引用取回结果。后台相关 7 文件 / 61 项、Browser 视频 1 文件 / 9 项、Core 异步媒体/虚拟渠道 3 文件 / 38 项通过；前端与 Electron 类型检查、平台隔离、Rust 实际启动编译和 Vite 生产构建通过。
- 音乐消费者、大预览帧、真实外部上游及代理/TLS 继续推进；视频设置页自动探测仍沿用原有范围，媒体队列与会话/资产持久化保持现有消费者所有权。

## 阶段 1.3 音乐与翻唱预处理交接验证（2026-11-07，Windows x64）

- Suno / MiniMax 音乐调用使用 ports 注入的共享执行器。Suno 保留简单/自定义模式、续作参数、进度及全部歌曲音频/视频/封面；MiniMax 保留歌词生成、器乐、单步/特征翻唱、URL / hex 音频、格式、时长与歌词摘要。
- 虚拟 music 支持接受前的明确可重试失败转备。Suno 返回任务回执后固定渠道；MiniMax 歌词生成成功即发布进度并固定渠道，后续合成失败保留停止归因。多阶段请求共用任务取消与期限，Inspector 经同一后台传输采集。
- 工具的 MiniMax 翻唱预处理改为提交 `musicAction: "cover-preprocess"`，返回 `LlmResponse.musicCoverPreprocess`。后台读取凭据、处理 URL / Base64 输入并校验用途与参考来源。显式预处理保留模型能力元数据尚未填充时的可用性；Worker 根据实际成员校验 Provider 与翻唱模型。工具继续维护音频源标识、24 小时有效期、歌词和特征回填。
- 真实 Tauri Bun `0.20.0-bun-worker` 与 Electron Node `0.22.0-node` 使用隔离样例与本地 HTTP 对端，通过 Suno 多资产、MiniMax 歌词/音频原字节、实际工具预处理及特征翻唱、接受前转备、接受后停止、取消和期限。576,078 字节的有效 WAV 作为大预处理输入，经 4 次写入交接；普通 submit 最大约 1.2 KiB，任务 read 最大约 2.6 KiB。
- 两端同时保持 Suno 轮询与 MiniMax 合成请求，在真实刷新后核对新 timeOrigin、原引用与在途状态，再按原引用读取终态；Suno 资产保持完整，MiniMax 音频与源样例一致。后台相关 10 文件 / 88 项、Browser MiniMax 3 文件 / 11 项、Core 异步媒体/虚拟渠道 2 文件 / 26 项通过；前端、Electron 与 Core 类型检查、平台隔离、Rust 实际启动编译和 Vite 生产构建通过。
- 阶段 1.3 继续处理大预览帧、真实外部上游及代理/TLS 对照；双桌面 Bun 统一、崩溃中断记录和会话任务迁移按后续阶段推进。

## 阶段 1.3 大预览帧交接验证（2026-11-07，Windows x64）

- 超过 64 KiB 的预览字符串存入独立任务资源，事件与缺口快照仅携带引用，`channels.readOutput` 可在任务运行期间分块读取。客户端恢复原 data URL / Base64 与 index 回调，小预览沿用内联交付。终态媒体与预览各自持有容量。
- 连续预览合并为最新一帧；删除旧预览事件时记录缺口水位，落后客户端按包含正文、推理、响应分段和最新预览的快照继续。任务 read 为已交付引用保留 30 秒读取期限，每次分块读取续期；替换后的旧帧在读取期限结束后回收。最新帧随任务保留，取消或失败后仍可查看，释放、记录到期和 Worker 退出统一回收。
- 预览单任务最多 16 MiB，Worker 合计 64 MiB。预览容量或事件/快照空间紧张时保留上一帧，后续预览按可用容量继续发布；预览传输失败单独告警，已接受的生成请求继续执行。终态媒体沿用单任务 64 MiB、合计 256 MiB 的独立预算。
- 真实 Tauri Bun `0.21.0-bun-worker` 与 Electron Node `0.23.0-node` 使用独立数据根、本地 HTTP SSE 和样例凭据，通过 4,196,671 字节有效 PNG 的连续预览、旧帧读取中替换、小预览、取消与期限。两端各在后台流仍运行时真实刷新窗口，再用原引用恢复最新预览、读取最终图片并释放记录；预览与终态均与源字节一致。普通 read 最大约 1.3 KiB，单块回复约 256 KiB，全部上游请求的授权和自定义头校验通过。
- 后台相关 7 文件 / 74 项通过，覆盖预览合并、读取续期、跨任务隔离、共享容量、取消、到期与终态预算独立性；Browser Responses 回归、前端与 Electron 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。
- 阶段 1.3 剩余真实外部上游及代理/TLS 对照；阶段 2 继续交接 Electron 上下文和宿主通信、统一 Bun，并完善崩溃中断可见记录与其他平台验证。

## 阶段 1.3 代理/TLS 与公开上游对照（2026-11-07，Windows x64）

- 修复 Electron HTTPS 代理连接的证书策略：当前请求的 `relaxIdCerts` 同时作用于代理 TLS 与目标 TLS；HTTP 目标经 HTTPS 代理转发也使用同一策略。严格请求在放宽请求前后均拒绝自签名身份，设置保持请求级隔离。
- 修复原生连接失败的候选回退：共享核心识别连接重置、拒绝、DNS 及超时等明确网络错误码，接受前可按既有预算转备。显式停止、取消、HTTP 状态分类及流式输出后的固定成员规则保持优先。错误码识别范围为连接建立和传输类错误。
- 修复 Tauri 对数字 IP 的代理绕过条件：localhost、IPv4/IPv6 回环地址直接访问，其余 IP 和域名遵循当前代理模式；显式自定义代理对非回环 IPv4/IPv6 生效。Rust 回归通过真实 HTTP 转发核对数字地址和 localhost 的行为。真实窗口对照中，同一数字地址在修复前仅 Electron 经代理成功，修复后双桌面均按显式代理完成流式请求。
- 真实 Tauri Bun `0.22.0-bun-worker` 与 Electron Node `0.24.0-node` 使用独立数据根、公开测试身份与本地 TLS/代理对端，通过严格/放宽直连、HTTP CONNECT、HTTPS CONNECT、HTTP 经 HTTPS 代理、流中取消与期限。上游回执前连接重置后均按 reset → backup 完成请求；实际 Inspector 注册器收到请求、流、响应及错误，保留两次尝试归因，Inspector 诊断保持脱敏，代理认证和宿主 capability 均未转发到上游。
- 两端分别在严格证书校验下，通过直连与本机显式 HTTP 代理访问 OpenRouter 公开模型列表；四条真实上游路径均成功返回规范化模型记录，验证未使用用户 Key。模型发现成功与 Inspector 的本地流式证据分别记录。
- 后台相关 7 文件 / 60 项、Core 虚拟渠道 23 项、Rust 代理 8 项通过；前端、Electron 与 Core 类型检查、平台隔离、Rust 实际启动编译及 Vite 生产构建通过。新增 TLS 用例保护代理认证边界、请求级校验、流中取消/期限/退出，真实连接重置回归保护接受前主备切换。
- 阶段 1.3 最后一项继续保留：带鉴权真实上游的 Chat 流式、取消和 Inspector 对照需要可用测试凭据。后续继续阶段 2 的共享 Bun 与宿主通信交接，同时保留这项验收记录。

## 阶段 2 共享上下文与 Bun 原生能力验证（2026-11-07，Windows x64）

- 上下文、附件、图片、Token 计算与文件安全实现迁入共享后台；`BackgroundRuntimeServices` 统一持有服务并回收 scope，宿主通过资源根和文件策略端口接入。内部宿主客户端和请求/响应契约一并迁入，Electron 原入口保留兼容导出。
- 真实 Bun 1.4.4 CJS 子进程通过现有 N-API 图片模块、PNG/JPEG/WebP 编码、4 张长图切片与真实 tokenizer 资产验证，计费为精确文本 2 + 图片 1020 Token；同时验证字节快照、动态撤权、独立 scope 释放、准备中取消和应用级关闭。
- 上下文、宿主、模型、生命周期及资产路径相关 12 文件 / 116 项通过；补充的 Bun 网络适配与文件命令检查通过。前端及 Electron 类型检查、Vite 生产构建、平台隔离通过；正式 Tauri Bun bundle 的 ready、ping、候选解析和退出通过。
- 真实隔离 Electron `0.24.0-node` 通过共享所有者启动、本地 HTTP 流式请求和取消；窗口刷新后沿用同一后台进程，正常退出后后台进程已回收。接着交接两端 Bun 宿主通信与上下文资源布局。

## 阶段 2 双桌面 Bun 入口与 Electron 分发资源交接（2026-11-07，Windows x64）

- Tauri 与 Electron 使用同一 `src/background-runtime/worker.ts`、业务所有者、JSON Lines 和运行时版本 `0.25.0-bun-worker`。Electron Main 通过 `background-bun-process.ts` 管理私有管道，保留初始化授权、宿主方法白名单、版本检查、心跳、异常代次隔离与退出排空；旧 Node Worker 源文件和构建入口已移除。
- `prepare-background-runtime.ts` 复用官方归档与 SHA-256 校验，从根 `packageManager` 读取版本，为两端生成相同 Worker。Electron 开发态生成文件系统可读的 gzip tokenizer，目录分发包将 Bun/Worker 放入独立 resources，图片扩展与 tokenizer 使用明确的 ASAR 解包路径。
- 相关后台 6 文件 / 32 项通过，tokenizer 资产 4 项通过；Electron/前端类型检查、Vite 构建、平台隔离、Rust 实际启动编译及 `electron:package:dir` 通过。真实 Bun 子进程覆盖模型流式与取消、崩溃后重新连接与配置保留，以及随包运行时缺失时的结构化启动失败。
- 真实隔离 Tauri 与 Electron 窗口均报告 Bun 1.4.4，完成本地 HTTP 流式、取消及窗口刷新后进程保持；正常退出后对应后台进程已回收。真实 Electron 目录分发包完成启动、保存配置、模型流式与正常退出；使用随包 Bun、实际解包图片模块和 tokenizer 再次通过四片长图、三种图片编码和精确 1022 Token 计费。
- 后续交接 Worker 异常退出后的任务可见记录与中断状态，补齐 macOS/Linux 验证并继续清理桌面 Renderer 执行所有权。

## 阶段 2 持久任务记录与中断对账（2026-11-07，Windows x64）

- 共享运行时更新为 `0.26.0-bun-worker`，RPC 保持版本 2。应用级记录存储以原子文件维护任务引用、类型、渠道/模型绑定、状态、时间和配置 revision，最多 256 条，终态保留 7 天。提交回执等待记录写入，物理执行前再次保存运行状态；读写失败返回可行动的 `TASK_RECORD_STORAGE_FAILED`。
- 新 Worker 在接受渠道操作前，将旧 preparing/running 记录保存为 interrupted。read/list/cancel 支持旧任务引用，旧 owner 的 submit 继续拒绝；恢复读取保留调用方游标和已显示的部分输出，原请求由用户核对后决定后续操作。
- 恢复记录通过 `resultAvailable: false` 明示结果缓存已释放；已成功但未消费的记录保留 succeeded。客户端消费当前结果后，release 同时删除持久元数据；中断记录保留供查询。终态写盘失败时，当前结果照常交付并单独告警；缓存到期后的旧运行记录呈现为中断。退出等待任务及记录队列收尾，记录错误也会完成其余所有者回收。
- 相关 7 文件 / 62 项通过，覆盖落盘前零上游调用、提交失败、跨 owner 中断查询、成功记录恢复、释放后重启、记录损坏/修复、路径重定向、容量/保留期、终态写盘失败与退出。真实随包形式 Bun 经过三代进程，核对流中崩溃、已完成记录、原引用拒绝重发、持久删除和正常退出。
- 真实隔离 Tauri / Electron 均报告 Bun 1.4.4 与新运行时版本。流式期间强制结束 Worker 后，新代次正确查询中断与成功记录，并保留原 cursor；本地上游每端各收到一次原请求。确认消费删除记录后，应用正常退出将新增在途请求保存为 cancelled，两个后台进程均已回收。前端/Electron 类型检查、Vite 生产构建、平台隔离及 Rust 实际启动编译通过。
- 后续继续清理桌面 Renderer 旧执行所有权，补齐 macOS/Linux 与安装升级验证；带鉴权真实上游流式对照仍需可用测试凭据。聊天/Agent 任务所有权和无头交付继续按后续阶段推进。

## Renderer 执行边界清理与统一向量请求（2026-11-07，Windows x64）

- 通用 `useLlmRequest` 按宿主能力选择后台或浏览器客户端，桌面用途分类和绑定校验交给后台。浏览器模型执行器、Key 适配和 Provider 注册表移至惰性加载的专用模块；浏览器虚拟 Chat 使用共享本地候选解析。桌面 Worker 错误沿原调用返回，原任务引用继续用于对账。
- 补齐统一模型请求 `embeddingInput` 的后台执行：保存任务、固定配置、按实际成员选 Key、传输诊断、成功/失败回报和取消均走共用中间件。返回既有向量维度摘要与 usage；独立 Embedding 继续返回向量数据。虚拟向量绑定保留现有空间兼容约束，单成员可执行，多成员在派发前提示修复配置。
- Recall 查询向量缓存未命中时通过 `callEmbeddingApi` 提交逻辑绑定；内存缓存和共享后端缓存继续复用结果。统一请求与 Recall 原有 Renderer 直连路径已交接，渠道错误保持原结构返回。
- 运行时更新为 `0.27.0-bun-worker`，RPC 保持版本 2。后台/门面及决策、同步媒体、音乐、视频 11 文件 / 122 项、Recall 和浏览器 Embedding 3 文件 / 15 项通过；真实随包形式 Bun 覆盖统一向量请求。前端/Electron 类型、Vite 生产构建、平台隔离与 Rust 实际启动编译通过。
- 真实隔离 Tauri 与 Electron 各通过虚拟绑定统一向量请求及诊断、独立向量请求、Recall 缓存未命中及二次命中、Chat 流式和取消；上游每端各收到一次 Recall 请求。刷新保持原后台进程，正常退出后两端 Bun 均已回收。
- Renderer 清理继续处理设置探测的执行前置解析及模型列表/决策门面的浏览器传输分支，阶段 2 的清理总项继续保留。跨平台、安装升级和带鉴权真实上游验证按原范围接续。

## 设置探测与操作门面执行边界收尾（2026-11-07，Windows x64）

- 设置探测将自动路由草稿直接交给后台，端点覆盖只表达本次检查意图；后台解析模型绑定、实际协议与请求归因。桌面检查沿用费用确认、流式与响应语义校验，自动决策端点标签读取后台尝试记录。
- 浏览器模型列表、决策与设置探测执行器移至惰性加载模块；桌面门面直接提交后台。删除已失去生产调用的 Renderer 调度包装，将其回归用例迁至共享调度器入口。移动端适配保持原样。
- 缺少模型协议时保留跨进程错误分类，设置页继续提供模型路由修正入口。Inspector 从后台 capture 接收渠道类型、实际协议、用途与路由来源，并保留设置检查上下文和脱敏边界。
- 运行时更新为 `0.28.0-bun-worker`，RPC 保持版本 2。真实隔离 Tauri / Electron 各通过六类设置探测、显式端点覆盖、未配置路由提示、模型列表、普通决策和显式协议草稿、取消及 Inspector 对照。探测保持已保存配置和源草稿，刷新保留原 Worker。
- 后台相关 7 文件 / 86 项、模型列表/决策/设置探测与共享调度器 4 文件 / 41 项通过。前端/Electron 类型检查、Vite 生产构建、平台隔离与 Rust 实际启动编译通过；应用正常退出后两个 Bun Worker 均已回收。
- 阶段 2 的 Renderer 清理项完成。macOS/Linux 实机、正式安装升级及带鉴权真实上游流式对照继续按原范围验证；聊天与 Agent 所有权、会话状态和无头交付按后续阶段推进。

## Linux 后台与目录包资源验证（2026-11-07，Ubuntu x64）

- 在 Ubuntu 24.04.4 LTS、Linux 7.0.0-38-generic、x86_64 上使用独立原生 worktree、隔离应用数据根和本地 HTTP 样例服务。正式 Bun 1.4.4 通过现有准备脚本下载并校验官方归档；运行时为 `0.28.0-bun-worker`，RPC 为版本 2。
- 原生图片扩展 release 编译通过；后台进程、上下文、渠道、决策和模型列表 5 文件 / 27 项测试通过，覆盖真实 Bun 管道、取消与重启、PNG/JPEG/WebP、gzip tokenizer 和上下文回收。Linux 前端类型检查、Vite 生产构建及 Electron 目录分发构建通过。
- 从实际 `release-electron/linux-unpacked/resources/` 启动 Bun/Worker，使用该包 `app.asar.unpacked` 中的原生扩展和 tokenizer：ready、ping、后台配置保存、SSE、请求 capture、取消、三种图片格式及精确分词均通过，Worker 正常退出码为 0。此项验证覆盖包内后台资源，Electron 图形宿主另行验收。
- 真实 Tauri 生产前端 Debug 使用 Rust 宿主与随构建准备的 Bun 资源，通过物理/虚拟候选、后台流式及实际渠道归因、独立向量、TypeSafe 决策、模型列表和脱敏诊断。刷新后原 PID、启动时间与在途任务保持；按原引用取消成功。应用正常退出后 launcher、Tauri 与 Worker 均已回收。Release 的安装资源目录和升级行为继续保留待验。
- Electron agent 启动器复用现有 Linux 桌面会话解析，在 SSH 下补齐当前用户的 Wayland/X11、运行目录和会话总线。实际启动已到 Chromium：当前 helper 所有权/权限不满足 SUID sandbox 要求，系统同时限制非特权 user namespace；缺少管理员权限，图形实例尚未启动。保留默认 sandbox，交由环境管理员完成发行包或受支持的 sandbox 配置后继续。
- 阶段 2 跨平台总项继续保留；macOS、Linux 图形宿主及安装升级、带鉴权真实上游流式对照按原范围接续。日志与临时验证脚本位于 `.tmp/channel-backend-runtime/`。

## Linux Release Debian 资源路径验证（2026-11-07，Ubuntu x64）

- Tauri 原生 Release 编译与 Debian 打包通过，生成 `AIO Hub_0.7.1-alpha.2_amd64.deb`。在隔离目录解包后直接启动包内可执行文件，使用独立数据根及本地 HTTP 样例服务；启动环境清除 `AIO_BACKGROUND_RUNTIME_DIR` 和 `APPDIR`，由正式资源目录解析选择 Bun。
- 运行进程的可执行文件与命令行确认加载解包目录的 `usr/lib/AIO Hub/background-runtime/bun` 和 `worker.cjs`，包内 Bun 权限为 755。共享运行时为 `0.28.0-bun-worker`、Bun 1.4.4、RPC 2；配置保存、物理/虚拟候选、SSE 与实际渠道归因、向量、TypeSafe 决策、模型列表及脱敏诊断通过。
- 通过本次进程显式启用的 loopback WebKit Inspector 操作真实 Release 页面，`dev_control_identity` 返回空，应用开发控制桥保持关闭。刷新后原 Worker PID、启动时间和在途任务保持，按原引用取消成功；正常应用退出码为 0，应用、Worker 与临时 Inspector 均已退出。
- Electron 从已验证的生产暂存产物生成 Debian 包，解包后的 `opt/AIO Hub Electron/resources/` 保留 Bun/Worker 与 `app.asar.unpacked` 原生图片及 tokenizer 资源。实际执行通过 ready、ping、配置保存、流式、capture、取消、PNG/JPEG/WebP、精确分词和 Worker 退出码 0。
- Electron Debian 包带 Ubuntu AppArmor profile，安装脚本根据 user namespace 可用性设置 sandbox helper 权限并安装配置。当前账户缺少系统安装权限，本批保留系统现有安全设置。两端完成的是实际安装包资源与解包运行验证；系统安装、升级覆盖及 Electron 图形宿主继续待验。

## Windows NSIS 安装与后台资源覆盖（2026-11-07，Windows x64）

- 使用现有 Tauri NSIS 模板与资源映射，覆盖样例应用名称、标识、进程名、协议和版本，在 `.tmp/channel-backend-runtime/windows-install-fixture/` 安装。日常应用的安装位置、协议和数据目录保持原样；两个样例版本为 0.0.1 与 0.0.2。
- 普通 Release 的 0.0.1 样例通过静默安装，安装目录包含主程序、`background-runtime/bun.exe` 与 `worker.cjs`；真实主窗口加载完成，应用启动包内 Bun。本机 WebView2 未采纳通用环境变量里的 CDP 参数，页面调用检查使用既有 `perf-instrumentation` Release 验收构建，通过 `AIO_WEBVIEW2_ADDITIONAL_BROWSER_ARGS` 显式启用 loopback 端口。
- 通过共享配置所有者预置物理/虚拟渠道和公开样例凭据，使用 0.0.2 安装器的 `/S /NS /UPDATE` 覆盖原安装目录。安装与注册版本更新为 0.0.2，原数据目录和配置 revision 保持；安装后真实页面通过虚拟渠道流式请求、实际成员归因、脱敏诊断及流中取消。
- 在应用与 Worker 退出后，将已安装 Bun 副本置为无效文件、Worker 替换为旧产物，再用同一 0.0.2 安装器覆盖。两份资源均恢复可用，实际后台报告 Bun 1.4.4、`0.28.0-bun-worker`、RPC 2，配置 revision 继续保持。
- 运行进程确认 Bun 从本次安装目录启动，父进程为该样例应用；`dev_control_identity` 返回空。升级与修复后的应用均正常退出码 0，Worker 和 loopback CDP 端口回收。
- 标准卸载完成，安装文件、卸载注册与样例协议关联已移除；专用样例数据与 DataDir 偏好按保留数据策略保留。原始日志和临时脚本位于上述隔离目录及其父任务目录。
- 本批覆盖本地 NSIS 安装模板、资源覆盖和数据保持。应用内在线更新沿用发布指南记录；Electron 同模板安装升级的后续验证见下一节，其他平台继续按原范围推进。

## Windows Electron NSIS 安装与后台资源覆盖（2026-11-07，Windows x64）

- 当前 `bun run electron:build` 通过 Electron / 前端类型检查、原生扩展准备和 Vite 生产构建。沿用 `electron/builder.config.cjs` 的 ASAR、原生资产与后台资源映射，仅覆盖样例身份、协议、版本、输出目录及安装 UI 选项，生成 0.0.1 / 0.0.2 两份本地 NSIS 安装包。
- 使用独立应用标识、NSIS GUID 与协议，安装到 `.tmp/channel-backend-runtime/electron-install-fixture/Installed App/`，数据固定到相邻 `Data/`。日常安装及渠道配置保持原样；普通生产构建通过启动参数启用 loopback CDP，开发控制桥保持关闭，Electron sandbox 沿用默认设置。
- 0.0.1 安装后，真实页面保存物理 / 虚拟渠道与公开样例凭据，通过本地 HTTP 服务完成虚拟渠道 SSE、实际成员归因和脱敏诊断。0.0.2 静默安装覆盖同一路径后，安装注册版本更新，原配置 revision 和凭据配对保持，流式请求、诊断及流中取消通过。
- 在样例应用与 Worker 均退出后，将安装目录的 Bun 副本置为无效文件、Worker 换为旧产物，再使用同一 0.0.2 安装器覆盖。安装后的真实后台重新报告 Bun 1.4.4、`0.28.0-bun-worker` 与 RPC 2，配置 revision 保持。
- 三次启动均核对 Worker 可执行文件来自该安装目录的 `resources/background-runtime/bun.exe`，父进程为对应样例 Electron 主进程。应用正常退出码均为 0，Worker 及 CDP 监听端口已回收。
- 标准卸载后，样例主程序、卸载注册和专用协议关联已移除，独立渠道数据按保留策略保持。原始结果、安装日志与临时脚本位于上述隔离目录及其父任务目录。
- 本批完成 Windows 双桌面安装模板的后台资源覆盖与数据保持验证。Linux 系统安装及 Electron 图形宿主、macOS 完整链路和带鉴权真实上游请求仍待相应环境接续。

## Linux 隔离 Debian 安装、升级与 sandbox 验证（2026-11-07，Ubuntu x64）

- 延续前批实际 Release 产物，使用独立包名、安装路径和应用数据根执行系统级安装。Electron 沿用正式 electron-builder Debian 配置生成 0.0.1 / 0.0.2 样例；Tauri 使用实际 Release Debian 中的二进制及资源载荷，保留资源相对布局，重新封装为独立 Debian 样例。原有 `aio-hub 0.6.2-alpha.2` 保持原版本。该范围覆盖发行载荷的安装与资源更新，Tauri 原应用身份的桌面入口和就地升级留待发行验收。
- Electron 安装脚本成功加载专属 AppArmor profile。系统继续启用非特权 user namespace 限制，helper 为 root/0755；应用使用默认 sandbox 启动真实 `aiohub://app/` 窗口，Renderer 的 `Seccomp=2`、`NoNewPrivs=1`。确认包内 Bun 1.4.4 是 Main 的直接子进程，开发控制身份关闭。
- Electron 初始安装和升级均通过虚拟绑定到物理渠道的 SSE 与脱敏诊断；升级保持配置 revision，流中取消成功，真实页面刷新保留原 Worker PID、启动时间和在途任务。正常退出码为 0，Main 与 Worker 全部回收。
- Tauri 初始安装和升级通过候选解析、SSE、Embedding、TypeSafe 决策、模型列表、诊断、刷新保持及取消。运行时从隔离系统安装前缀下的 `usr/lib/AIO Hub/background-runtime/` 加载 Bun，升级保持配置 revision，开发控制身份为空，正常退出回收宿主和 Worker。安装时通过 APT 补齐声明的 `gstreamer1.0-plugins-bad` 及其依赖。
- 两端分别移走测试安装目录内的 `worker.cjs`，重装同版本 Debian 包，确认资源恢复后再次启动；Bun ready/ping、原配置 revision 与正常退出回收通过。最后卸载两个样例包，安装目录、Electron 命令链接和 AppArmor profile 已清理，隔离数据根保留。
- 调试脚本通过 Node 22 驱动 Playwright/CDP，Tauri 使用 WebKit Inspector。首轮脚本遇到 Bun 1.3.14 的 CDP 握手超时，以及 Chromium 合并进程标题后的参数读取差异；修正临时驱动后完成上述验收。应用实际 Worker 始终使用包内 Bun 1.4.4。
- 合并后的 `f5bb0f405` 在独立 Linux 原生 worktree 完成前端类型检查、Vite 生产构建、Electron 类型检查和 Rust `cargo check`，全部通过。Rust 保留既有未使用项与依赖未来兼容性警告。本批包内后台核心源码与合并后版本一致；安装验收沿用前批 Release 产物。
- 证据在 VM 的 `.tmp/channel-backend-runtime/linux-{electron,tauri}-install-fixture/`，结果与窗口截图同步至宿主机 `.tmp/linux-validation-20261107/`。本批承接前批产物，合并后源码的检查结果另列于该目录；macOS 与带鉴权真实外部上游流式对照继续按原范围推进。

## 双桌面共享 Bun 网络与旧代理清理（2026-11-07，Windows x64）

- Tauri / Electron 的生产 Worker 共用 `node-transport.ts`、`node-fetch.ts`、文件展开和重定向实现，运行时升级为 `0.29.0-bun-worker`。Tauri 初始化帧只建立后台所有者，系统代理通过私有 `llm.proxy.resolve` 调用返回 URI；Electron 保留 Chromium PAC 解析。Rust 使用 `proxyres 1.5.7` 读取系统配置并解析 PAC，URL 校验和脱敏失败回复位于薄宿主接口。
- Rust 持续读取 Worker 输出，独立处理代理能力请求、心跳和 Key 事件。宿主能力回复与窗口轮询解耦，关闭时通过 stdin EOF 排空后台并回收进程。
- `common.ts` 的桌面请求通过 `network.prepare/write/start/poll/cancel` 进入 Bun。编码输入超过 512 KiB 时使用既有输入资产的 192 KiB 分块；响应每块最多 64 KiB，头部和字节等待均使用短轮询。取消可立即释放调用方等待，后台继续处理已接收的清理；页面停止消费一分钟后回收临时连接。
- 临时请求上限为 32 个，单份编码输入上限 64 MiB，待上传输入最多 8 份、总量 128 MiB。渠道任务仍由既有后台任务所有者持有。请求数据与凭据仅在本次传输中使用。
- 已删除桌面 Rust LLM 回环转发、启动命令、port/token capability、旧 Worker transport 和开发代理端口配置；Electron Main 的旧 LLM 网络分支同时清理。Inspector 内部捕获沿用前端钩子与后台诊断，外部 Inspector 的独立入站代理保留。移动端使用自己的传输与原生文件命令，本批代码范围保持在桌面。
- 相关网络与模型集成 13 个文件、101 项用例通过，Renderer/bridge 契约 19 项通过。真实 Bun 子进程验证了系统代理回调、超过 8 MiB 的分块上传、压缩响应、上游 429 与本地文件失败区分、响应头等待取消、流式/回退及崩溃恢复；另覆盖 IPC 回复与清理均停滞时的调用方取消。Rust 私有能力的非法地址/凭据 URL 拒绝用例通过。
- Tauri 私有初始化模式的实际 Bun 子进程另行通过代理 URI 回调、2,359,296 字节本地文件上传、流式取消及正常退出；系统代理解析回复由临时驱动提供，用于核对私有管道与 Bun 传输装配。该样例与真实窗口宿主验收分别记录。
- `build:tsc`、`check:electron`、`build:vite` 与 Rust `cargo check` 通过。全仓库 `lint` 完成并报告已有警告；平台隔离检查通过。`check:tauri-commands` 报告原有的 6 处参数签名差异，涉及 native-plugin、symlink-mover 和 system-pulse，本批未改动这些调用。
- 真实窗口验收保留待办：隔离 Tauri 开发构建已完成，启动在 HTTP 插件缓存初始化处返回 Windows 拒绝访问；隔离 Electron 构建与原生扩展编译完成，开发进程启动返回退出码 3。两端均未进入本批窗口网络验收。环境恢复后继续复验系统/PAC 与自定义代理、TLS、上传、流式取消及 Inspector 归因；Linux/macOS 的新传输链路也需在各自宿主复验。

## 共享 Bun 网络的 Linux 真实窗口复验（2026-11-07，Ubuntu x64）

- 将当前已提交版本快进到既有独立原生 worktree，使用 Bun 1.4.4 准备 Worker，Vite 生产构建与 Tauri Debug 实际编译通过；运行时为 `0.29.0-bun-worker`，RPC 2。通过 Dev Control 启动隔离数据实例，从生产资源页面直接调用真实 Tauri IPC，网络由 Rust 宿主和 Bun 私有管道装配。
- 本地公开 fixture 验证了系统代理解析后的直连、带鉴权 HTTP 自定义代理、HTTPS 代理、HTTP CONNECT 与 SOCKS5 远端 DNS；TLS 严格策略拒绝自签名样例，显式放宽后直连及代理路径成功。系统解析调用使用 `localhost.localdomain` 触发真实宿主能力；另以进程级 KDE 环境、独立 `kioslaverc` 和本地 PAC 脚本验证 HTTP、HTTPS、SOCKS5 远端 DNS 与 DIRECT 分支，用户桌面的原始配置保持原样。
- PAC 复验发现并修正两处问题：Linux 隔离/便携数据重定向会改变 `XDG_CONFIG_HOME`，现于重定向前初始化系统配置来源；系统解析器返回的 `socks5://` URI 现统一映射为代理端 DNS，与 Chromium PAC 指令保持一致。现有代理契约用例补充该 URI 形式，真实窗口完成修复前失败及修复后通过的对照。
- 2,359,296 字节文件引用上传与大原始输入分块上传均按对端接收的字节长度及摘要核对；multipart 保留文件与文本字段。gzip 解码、重定向终态、上游鉴权和控制头过滤通过；缺失本地文件返回脱敏错误。
- 等待响应头与接收首段流字节后的取消均及时返回，对端确认连接已关闭。虚拟渠道按 primary 503 → backup 成功顺序完成 SSE，执行记录保留实际成员与两次尝试；独立 Embedding、模型列表和脱敏诊断通过。
- 在渠道 SSE 运行期间真实刷新页面，核对页面 timeOrigin 已变化，Worker PID/启动时间和原在途任务均保留；随后取消、释放成功。调用应用正常退出入口后，应用与 Bun 进程均已回收。
- 证据位于 VM `/home/mty/aiohub-merged-20261107/.tmp/channel-network-linux/`，页面驱动使用该实例的新数据根；原生检出与其他验证工作区的用户数据保持原样。构建后将本轮生成的两个增量缓存目录移至共享盘并保留原路径符号链接，以释放原生文件系统空间。

- 修复后重复通过完整窗口网络、渠道回退、刷新和正常退出检查。相关 HTTP/TLS 两文件 14 项通过，前端及 Electron 类型检查、Vite 生产构建与 Linux Tauri 实际编译通过。改动文件的 Rust 格式检查通过；全桌面 Rust 格式检查仍报告既有文件的格式差异，本批保持原样。
- Linux Electron 当前构建通过类型检查、原生扩展 release 编译及生产前端打包，默认 sandbox 预览因开发依赖内 `chrome-sandbox` 的属主/权限配置中止，尚未进入本批真实窗口网络验收。前批隔离 Debian 安装样例已卸载，沿用其历史记录；本批继续保留安装与运行权限边界。
- 同步到 Windows 的证据在 `.tmp/channel-network/linux-validation/`；该目录与临时 fixture 均受 Git 忽略。macOS、当前 Electron 窗口以及带鉴权真实外部上游继续待验。

## 当前验收接续（2026-11-07，Windows x64）

- Windows 已重新运行 `bun run electron:build`，类型检查、原生扩展准备及 Vite 生产构建通过。当前 `dist-electron/background-runtime/` 为 Bun 1.4.4 / `0.29.0-bun-worker`，构建后的 Worker 已包含系统 SOCKS5 URI 到代理端 DNS 的映射。
- 主人在独立桌面终端运行预览，同样得到退出码 3；随后跳过应用入口直接运行 Electron 45.2.1 的 `--version` 与 `--help`，也返回 3。相同二进制在 `ELECTRON_RUN_AS_NODE=1` 下执行版本与脚本均返回 0。此前将问题仅归因于 Agent 执行身份的判断已撤回。
- 原生调试器捕获到 Chromium 创建沙箱窗口站的失败：`CreateWindowStationW` 返回空句柄，Win32 错误为 5（拒绝访问），NTSTATUS 为 `0xC0000022`；该路径向上传递 `SBOX_ERROR_CANNOT_CREATE_WINSTATION`（12），随后触发启动中止。失败发生在应用 JS 与开发桥加载前。后续同字节路径对照和完整性标签对照已将原因收窄到工作区继承的 Low mandatory label，撤回此前对整个宿主会话窗口站权限的判断。开启 Chromium 日志时仍未生成更早的有效日志。
- Windows 原生断点与返回值证据位于 `.tmp/channel-network/electron-native-debug-early.log`、`electron-winstation-debug.log`、`electron-winstation-error.log`。当前预览复验仍返回启动器退出码 1，错误保留 Electron 退出码 3；日志在 `.tmp/channel-network/windows-preview-signal-fix.log`。
- 修复启动器对信号中止的误判：构建子进程与应用预览统一检查数字退出码和终止信号。四项相关回归与 Electron 类型检查通过；Ubuntu 同一生产资源预览因既有 helper 配置收到 `SIGTRAP` 时，启动器现明确返回 1 并报告信号。VM 日志在 `.tmp/channel-network-linux/electron-preview-signal-fix.log`，本轮未修改沙箱或宿主权限配置。
- 按主人提供的 DSH 线索只读检查安全描述符：工作区根携带 `S:AI(ML;OICI;NW;;;LW)`，原生探针和 Electron EXE 继承 Low 标签；其上级目录没有该标签。普通 `Get-Acl` 的默认 DACL 输出遗漏了这一信息，单独收紧新建探针 EXE 的 DACL 仍失败。
- 本机 DSH NEXT 2.0.22-next 安装包内的 `@deepseek-ai/dsh-sandbox-windows-acl` 模块，`grantWrite` 明确合并 capability SID 授权、Everyone 的目录删除子项限制和可继承 Low mandatory label，形态与工作区现状一致。模块的撤销路径会按剩余 capability 授权决定是否保留 Low 标签；再次 provision 也可重新写入标签。现有记录未包含历史写入事件，标签来源由安装代码与现状交叉印证。
- 同一份 Electron dist 复制到 D 盘自建临时目录后，默认 sandbox 下 `--version` 返回 `v45.2.1`；工作区内原位置失败。进一步在工作区内新建隔离副本，只改变 EXE 完整性标签：Low 时原生中止，Medium 时退出 0 并输出版本，改回 Low 后再次中止；两份 EXE 内容一致。该副本通过 .NET 直接启动时，中止返回值为 `0x80000003`，与此前启动器报告的 3 一并保留。
- 独立原生探针同样完成 Low → Medium → Low 对照：窗口站创建依次为错误 5、成功、错误 5。在另一个自建目录上仅设置可继承 Medium 标签，未使用 `/T`，其子探针继承更新后成功，目录 DACL 保持不变。当前失败的因果已由完整性标签的可逆实验确认。
- 定位阶段仅修改自建 fixture 的标签。标签审计与实验记录位于 `.tmp/channel-network/security-label-audit.json`、`integrity-isolation-20261107/{native-label-comparison,electron-label-comparison,directory-inheritance-comparison}.json`；DSH 安装包相关静态源码摘录保存在 `.tmp/channel-network/dsh-static-acl/`。
- 经主人明确许可，已备份工作区根与关键运行文件的标签和 DACL，在工作区根执行 `icacls "<工作区根>" /setintegritylevel "(OI)(CI)Medium"`，由继承机制传播，命令返回 0。工作区根、`node_modules`、原 Electron EXE、目录版应用 EXE 与 `.git` 的标签均已为 Medium，以上抽查对象 DACL 保持不变。备份保存在工作区外的系统临时目录，位置记录于 `.tmp/channel-network/integrity-recovery-location.txt`。
- 恢复后，原位置 Electron 的 `--version` 退出 0 并输出 `v45.2.1`；直接复用已有生产构建，以隔离实例 `channel-integrity-recovery` 启动预览，真实窗口首页就绪，启动诊断为空。经应用正常退出入口关闭后，启动器退出 0。证据为 `.tmp/channel-network/electron-original-after-integrity-repair.json`、`windows-preview-integrity-recovery.log` 与 `integrity-recovery-{windows,diagnostics,screenshot,exit-request}.json`。该检查覆盖本次权限修复与原生启动恢复；随后完成的 Windows 双桌面网络验收见末尾记录。
- 核对 DSH 的实际配置与执行分支：该版本 Windows `workspace-write` 的 Low 标签行为固定，后端配置缺少独立的标签开关；会话可通过 `/permission` 查看与切换预设。`danger-full-access` 分支跳过 ACL confinement，但内置预设同时设置 `approval: never`，文件沙箱与审批边界随之改变；`permission.defaultPreset` 只影响未来会话。切换模式及退出均会保留已有工作区授权与标签。相关安装包源码与摘录保存在 `.tmp/channel-network/dsh-config-static/`，本轮 DSH 配置保持原样。
- 接续：Windows 双桌面新版网络已完成下述真实窗口复验。后续让 DSH 在该目录执行 `workspace-write` 可能重新设置 Low 标签，需安排独立工作副本或隔离运行环境。Linux Electron 继续使用正确安装 sandbox helper 的运行环境；macOS 真实运行环境与授权测试渠道仍待提供。本批保留对应未完成项。

## 共享 Bun 网络的 Windows 真实窗口复验（2026-11-07，Windows x64）

- 工作区 Medium 标签恢复后，Electron 直接复用已有生产构建，以独立数据根和默认 sandbox 启动。Dev Control 通过显式开启的 loopback CDP 访问真实窗口，Worker 为 Bun 1.4.4 / `0.29.0-bun-worker`。
- Electron 通过本地公开 fixture 核对直连与控制头过滤、Windows 原生系统代理解析后的 loopback 直连、带鉴权 HTTP 代理、HTTP CONNECT、HTTPS 代理、SOCKS5 代理端 DNS、自签名 TLS 的严格拒绝与显式放宽、gzip 解码及重定向终态。对端记录收到 16 个请求与 5 条代理路径。
- 2,359,296 字节文件引用上传及大原始输入分块上传均按对端接收的字节长度和摘要确认；multipart 保留文件及文本字段，缺失本地文件返回脱敏错误。等待响应头及接收首段流字节后的取消均及时返回，对端确认连接已关闭。上述网络行为共 15 项。
- 渠道通过 primary 503 → backup 的 SSE 回退，执行记录保留实际成员与两次尝试；独立 Embedding、模型列表及请求诊断脱敏通过。在渠道 SSE 运行期间真实刷新页面，确认 timeOrigin 变化、Worker PID/启动时间与在途任务保留，随后取消并释放成功。应用正常退出后宿主与 Worker 均已回收，启动器退出 0。
- Electron 证据位于 `.tmp/channel-network/windows-runtime-validation/`，包含网络、渠道、刷新、启动诊断、进程回收和汇总记录；本批使用独立开发实例，原用户配置保持原样。
- Windows Tauri 重新准备当前 Bun/Worker，完成 Vite 生产构建及含生产资源的 Debug 原生构建；保留既有 `SearchStopReason::Busy` 未使用警告。以独立数据根运行 WebView2 窗口，复用同一上游与代理 fixture，15 项网络行为全部通过；虚拟主备 SSE、实际成员与尝试记录、Embedding、模型列表、脱敏诊断、真实刷新、Worker/在途任务保持和流中取消同样通过。正常应用退出后宿主与 Worker 均回收，启动器退出 0。证据位于 `.tmp/channel-network/windows-tauri-validation/`。
- Windows Tauri 的生产资源验证使用临时启动器复用 `prepareDevControl` 和项目控制会话模块；该平台的资源 origin 为 `http://tauri.localhost`。正式独立运行 CLI 当前仅面向 Linux，临时驱动严格固定本次实例与 loopback 端点，沿用页面身份、启动身份和 PID 校验。启动器与驱动均位于 `.tmp/channel-network/`，正式 Dev Control 能力范围保持原样。两端真实页面启动诊断为空。
- Linux 原生验证检出当前为 `803982632`，业务源码与本批一致。再次检查开发依赖 helper 仍为当前用户所有，默认 sandbox 预览条件尚未满足；VM 的 `sudo -n` 返回需要密码，未修改 helper、AppArmor 或系统 user namespace 策略。Linux Electron 当前网络复验继续等待正式安装环境；macOS 和带鉴权真实外部上游仍按原待办保留。

## Linux Electron 新版网络复验安装包准备（2026-11-07，Linux x64）

- 复用 Linux 原生检出的当前生产构建，制作独立 Debian 测试包 `aiohub-electron-runtime-fixture 0.0.3`。检出为 `803982632`，与 Windows 当前实现的差异仅为文档。包使用独立应用目录、可执行文件、桌面入口和协议名；原有 `aio-hub 0.6.2-alpha.2` 保持已安装状态。
- 首次打包在 Debian 最后组装阶段失败，VM 原生磁盘空间接近耗尽。旧测试包与旧解包目录已归档到共享盘，解包目录归档前通过 `tar --compare` 核对；随后复用已生成的 `linux-unpacked`，将最终包输出到共享盘。
- 经主人授权，使用 `uv cache prune` 清理约 1.6 GiB 失效缓存，并清理 10 月 29 日留下的旧依赖备份及两个 Node 下载归档。旧依赖备份含大量与保留缓存共用的硬链接，本批删除额外释放约 0.33 GiB；现有工作区依赖引用已核对。缓存清理记录为 Linux 检出的 `.tmp/channel-network-linux/cache-cleanup-receipt.json`。
- 安装包检查发现暂存主程序继承了来源目录的 `0777` 权限，本批在临时打包目录中移除组及其他用户的写权限后重新封包。正常安装沿用 electron-builder 提供的 sandbox helper 权限选择与应用专属 AppArmor profile；系统 sandbox 策略保持原样。
- 安装包及安装说明位于共享目录 `D:/CodexShared/aio-hub-Ubuntu/.tmp/channel-network-linux-20261107/electron-network-deb/`，VM 对应 `/mnt/hgfs/CodexShared/aio-hub-Ubuntu/.tmp/channel-network-linux-20261107/electron-network-deb/`。最终包为 `AIO-Hub-Electron-0.0.3-linux-amd64.deb`，大小 203,997,616 字节，打包退出 0。包内 Bun 1.4.4、Worker `0.29.0-bun-worker`、应用 ASAR 与原生模块布局已核对，关键文件与暂存内容一致；主程序、Bun 与 helper 为 `0755`，Worker 为 `0644`，应用文件均为 root 所有且无其他用户写权限。证据为共享目录中的 `package-inspection.json`；本批结束时 VM 原生盘可用约 3.4 GiB。
- 后续已获得正常安装授权并完成 Linux Electron 新版网络的真实窗口复验，结果见下节。macOS 与带鉴权真实外部上游仍沿用原待办。

## 共享 Bun 网络的 Linux Electron 真实窗口复验（2026-11-07，Linux x64）

- 使用标准包管理器正常安装隔离 Debian 测试包 `aiohub-electron-runtime-fixture 0.0.3`。安装脚本配置应用专属 AppArmor profile，helper 为 root 所有、权限 `0755`；默认 sandbox 生产窗口正常启动，Renderer 的 `Seccomp=2`、`NoNewPrivs=1`，沿用系统的 user namespace 限制。
- 显式开启 loopback CDP，在独立数据根与系统临时工作目录运行实际安装版。Worker 从 `/opt/AIO Hub Electron Runtime Fixture/resources/background-runtime/bun` 启动，版本为 Bun 1.4.4 / `0.29.0-bun-worker`，父进程为本次应用 Main，生产开发控制桥保持关闭。
- 复用 Windows 双桌面与 Linux Tauri 的公开 fixture，15 项网络检查全部通过，覆盖直连与控制头过滤、原生系统代理解析、鉴权 HTTP 代理、HTTP CONNECT、HTTPS 代理、SOCKS5 代理端 DNS、TLS 严格拒绝与显式放宽、gzip、重定向、文件引用、multipart、大输入分块、脱敏文件错误，以及等待响应头和流中取消。网络检查结束时，对端确认 16 个请求、5 条代理路径及取消连接释放；2,359,296 字节文件和原始输入上传均按长度与摘要核对。
- 虚拟渠道 primary 503 → backup 的 SSE 回退通过，结果保留实际成员与两次尝试；独立 Embedding、模型列表和请求诊断脱敏通过。真实页面刷新后 timeOrigin 变化，Worker PID/启动时间及在途 SSE 任务保持，随后取消并释放成功。
- 安装版默认关闭开发诊断采集，本次通过显式 loopback CDP 复用项目诊断脚本，在页面初始化前安装采集器后重新加载；刷新后的页面初始化诊断为空。正常退出应用返回 0，Main、Worker 和 fixture 服务均已回收。真实窗口截图、网络、渠道、刷新、sandbox 和进程回收结果保存在 Windows 检出的 `.tmp/channel-network/linux-electron-installed-validation/`，Linux 原始记录位于 `.tmp/channel-network-linux/electron-installed-validation/`，共享安装包目录的 `validation/` 保留副本。
- 验收后正常卸载该隔离测试包，安装目录、命令链接、桌面入口及专属 AppArmor profile 文件已移除，隔离数据和证据保留。原有 `aio-hub 0.6.2-alpha.2` 仍为已安装状态，VM 原生盘可用约 3.4 GiB。Linux 双桌面当前共享 Bun 网络的真实窗口复验至此完成；macOS 与获授权的真实外部上游对照继续待办。

## Bun 资源升级与跨平台准备修正（2026-11-07，Windows x64）

- 双桌面资源准备共用版本隔离的 Bun ZIP 缓存，升级缓存布局时沿用通过当前发布摘要校验的旧归档；缓存损坏时在当前调用内重新下载，下载完成并核对发布摘要后原子写入缓存。下载或校验失败时保留已安装的可用运行时。
- 保留 Windows 运行中同字节可执行文件的复用，准备目录切换目标平台后移除旧平台 Bun 与历史 Node 可执行文件，避免打包混入旧资源。
- 资源行为测试 10 项与启动器退出状态测试 4 项通过；真实 Bun 私有管道生命周期测试 3 项、脚本类型检查及定向 lint 通过。Windows 正式资源准备成功。
- 已在 Windows 实际准备 macOS x64 / arm64 的 Bun 1.4.4 与共享 Worker，核对 Mach-O 架构分别为 x86_64 / arm64。该结果覆盖下载、解包、目标选择和 Worker 构建；macOS 的启动、签名、窗口、退出与安装升级仍需实机。产物位于 `.tmp/channel-runtime-followup/{x86_64,aarch64}-apple-darwin/`。

## Linux Tauri 原应用身份正式 Debian 验收（2026-11-07，Ubuntu x64）

- 从当前源码重新构建 Release Debian，使用正式包名 `aio-hub`、安装路径 `/usr/bin/aiohub` 与 `/usr/lib/AIO Hub/`，以及原 `/usr/share/applications/AIO Hub.desktop`。生产开发控制身份关闭，验收使用显式 loopback WebKit Inspector 和隔离数据根。
- 先备份 VM 原有 `0.6.2-alpha.2` 安装，再由包管理器升级至既有正式 `0.7.1-alpha.2` 包；创建测试渠道后，用本次重建的同版本包就地替换，将后台从 `0.28.0-bun-worker` 更新至 `0.29.0-bun-worker`。应用发布版本沿用根配置。
- 各次启动均通过 `gio launch` 调用原桌面入口。确认主程序使用 `/usr/bin/aiohub`，直接子进程使用 `/usr/lib/AIO Hub/background-runtime/bun`，版本为 Bun 1.4.4；更新后的配置 revision 保持原值。候选解析、SSE、Embedding、结构化决策、模型列表与诊断脱敏通过。真实页面刷新保留 Worker 和在途任务，随后取消、释放及正常退出成功。
- 移走安装目录中的 `worker.cjs` 后重装本次 Debian 包，资源恢复；再次从原桌面入口启动后，就绪、ping、配置保留与正常退出均通过。验收驱动改为在页面导航和挂载完成后提交 IPC，避开首轮连接落在初始化页面导致的等待超时。
- 正常恢复 VM 原有 `0.6.2-alpha.2` 包，18 个原安装文件与备份逐项一致，本次新增后台资源已随降级移除。测试应用、Worker 和本地上游均已退出，业务数据使用独立目录。资源准备与启动器相关测试在 Windows / Linux 均为 14 项通过，Linux 同时覆盖可执行权限。
- 原始安装、构建和行为记录在 VM 的 `.tmp/channel-runtime-followup/`；JSON 结果、安装及构建日志已同步到本机 `.tmp/channel-runtime-followup/linux-evidence/`。

## 阶段 1.3 获授权真实上游验收（2026-11-13，Windows x64）

- 使用主人提供的专用 New API 测试渠道和 `agnes-2.5-flash`，通过 `BackgroundRuntimeServices` 的 `channels.*` 任务协议执行真实请求；凭证只通过本地进程环境注入，未写入仓库。
- `models` 任务成功取得上游模型列表；带鉴权的流式 Chat 成功返回 `upstream-ok`，同时收到响应分段和推理增量，执行记录包含单次真实渠道尝试。
- `captureDiagnostics` 成功回放 `request`、`response-start`、分块、`usage` 和 `capture-complete` 事件；任务结果、诊断回执和回退记录的序列化内容均通过凭证泄漏断言。
- 流中读取到首批响应后发出取消，任务进入 `cancelled`，返回 `TASK_CANCELLED`，保留已收到的响应事件。
- 虚拟渠道按 `broken → real` 执行回退：首个成员产生可重试传输错误，第二成员成功返回，执行记录保留两次尝试、最终实际渠道和回退决策。
- 本次渠道为 HTTP loopback，`proxy.mode=none`；TLS 路径没有可适用的真实端点。代理/TLS 行为继续由既有双桌面 fixture 覆盖。

## 本轮可执行范围收尾（2026-11-07）

Windows / Linux 的当前渠道运行时施工与本机验收已完成，获授权的真实外部上游对照也已完成。当前清单剩余项依赖 macOS 设备；macOS 双架构资源准备已完成，启动、签名与安装升级在取得设备后继续。聊天 / Agent 与无头部署继续按阶段 3、4 的独立清单推进。
