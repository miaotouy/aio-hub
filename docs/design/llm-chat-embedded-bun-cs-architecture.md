# LLM Chat 与渠道管理 C/S 架构及 Bun 独立后台设计

> **状态**：目标架构已确定，迁移进行中；2026-11-07 对照源码更新。Tauri 与 Electron 最终托管同一套 Bun 独立后台，桌面内置与无头部署共享业务核心和服务契约。下文分别标明当前实现、迁移目标与待验证能力；包名、客户端接口和服务协议示例仍为设计草案。
> **关联文档**：
>
> - [LLM Chat 当前架构](../../src/tools/llm-chat/ARCHITECTURE.md)
> - [WebView2 瓶颈与引擎迁移调查](./地基迁移调查/webview2-migration-investigation.md)
> - [移动端作为桌面 Companion 的连接构想](./mobile-desktop-companion-connection-concept.md)
> - [移动端与桌面端互通方式调查](./mobile-desktop-interoperability-research.md)
> - [虚拟渠道与模型执行边界](../Plan/llm-virtual-channel-investigation.md)
> - [渠道后台运行时迁移清单](../Plan/llm-channel-backend-runtime-plan.md)
> - [LLM API 当前架构](../architecture/llm-apis-architecture.md)
> - [模型执行路由契约](../architecture/llm-execution-routing.md)

---

## 1. 目标与现状

目标是将聊天与渠道管理的权威状态和执行生命周期迁出前端 WebView。会话树、上下文编译、Agent 任务，以及渠道配置、Key 管理、模型路由和请求执行由后台运行；桌面与移动客户端负责配置编辑、提交命令和订阅投影。

目标 Server 由独立 Bun 进程承载共享的 TS 业务核心，持有渠道、聊天与任务的权威状态。Tauri 与 Electron 管理后台生命周期、窗口和平台能力桥接；现有 Rust 网络、存储、检索与媒体能力按契约逐项适配。桌面内置与无头部署复用后台入口和业务模块，通过不同宿主适配器提供路径、凭据与原生能力。

当前先沿用随包运行时与 JS bundle 推进业务迁移，随后完善 Bun compile 自包含产物。版本基线为 Bun 1.4.4，与根 `package.json` 的 `packageManager` 对齐。

### 1.1 源码核对结论

| 当前事实                                                                                                                                                                                           | 对设计的影响                                                                                                         |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------- |
| `llm-chat` 的编排、状态与交互服务仍主要位于 WebView；部分网络、存储与计算能力由 Rust 承担。                                                                                                        | 需要迁出任务所有权及其依赖，单独更换网络请求实现无法达到后台运行目标。                                               |
| `core/pipeline/processor-catalogue.ts` 提供 11 个顶层处理器元数据；后台仓储保存开关与顺序，新运行作用域读取配置快照，`contextPipelineStore` 提供窗口投影。                                                           | “11 级”只描述当前默认注册规模，执行顺序与步骤数量应以配置为准。                                                      |
| 处理器仍引用聊天设置、异步任务 Pinia store、转写 composable、图片/PDF 工具与 UI 错误处理器。                                                                                                       | 运行环境抽象是迁移主体工作，现有目录无法直接整体搬入 Bun。                                                           |
| 当前检索处理器是 `recall-processor.ts`，通过 `src/tools/recall/services/api.ts` 访问思绪集；该门面仍依赖 Pinia 与 Tauri。                                                                          | 迁移应围绕现有检索服务契约，保留检索策略与缓存语义。                                                                 |
| `ChatStreamReceiver` 已处理 UTF-16 offset、请求起始标识和快照对账。                                                                                                                                | 可以复用客户端对账算法；网络游标、鉴权、版本检查与重放日志需要新增。                                                 |
| `llm_proxy.rs` 被共享的 `src/llm-apis/common.ts` 调用；`llm_inspector` 有独立的代理服务入口。                                                                                                      | 渠道与共享请求层迁移时统一评估网络实现，逐项交接消费者和抓包能力；旧代理的去留随该迁移确定。                         |
| 桌面渠道配置由共享后台 `LlmConfiguration` 持有，`useLlmProfiles.ts` 为客户端门面；Key 选择、轮询与健康状态由共享后台 `LlmKeyState` 持有；`useLlmRequest.ts` 与专用操作门面通过任务客户端提交后台。 | 渠道管理纳入后台迁移，覆盖权威配置、Key 状态、候选与预算及执行记录；配置 UI 保留为客户端。                           |
| Tauri 已通过 Rust 启动随包 Bun 子进程，JSON Lines Worker 支持 ready、心跳、运行时查询和 `channels.resolveCandidates`；Windows x64 已有安装包启动验证记录。                                         | 当前交付为 `bun + worker.cjs`；完整渠道请求执行、聊天任务迁移和其他平台验证继续按迁移清单推进。                      |
| 共享 `ChannelModelServices` 已装入双桌面 Worker；上下文服务、附件/图片/tokenizer、安全策略和宿主客户端已迁入 `src/background-runtime/`，Electron Bun 子进程使用共享业务所有者。                    | 双桌面已接入同一 Bun 入口和 JSON Lines；Windows 已验证真实 N-API 图片、tokenizer 及 Electron 目录分发包。            |
| 现有共享包包含 `@aiohub/llm-core`、`@aiohub/agent-preset-core` 等；当前尚无 `packages/chat-server`。                                                                                               | 优先扩展共享核心；本文的 `ChatBackend`、`BunRuntimeManager`、`ServerHostBridge` 与 `ChatTaskRunner` 均为拟新增抽象。 |

当前路由 RPC 为版本 2，逻辑绑定使用 `profileId/modelId/operation`，响应包含候选引用与 `configurationRevision`。Tauri 和 Electron 在宿主侧校验请求/响应协议，配置错误以稳定错误码传回。模型请求入口复制完整配置，后台接收对应的路由投影；解析、Key 选择、回退与物理执行沿用同一请求副本，新请求读取编辑后的配置。成功执行记录及渠道终止错误保留路由版本用于归因。路由版本覆盖路由元数据；配置业务写入口与凭据配对 revision 已迁入共享后台服务，Tauri / Electron Bun 通过存储适配器沿用原持久化格式，Key 增量操作与哈希状态投影也已接入同一 Worker，正常退出排空已接受的配置及 Key 事务。模型服务经宿主网络端口装配：双桌面 Bun 共用 Node HTTP 实现；Tauri 私有管道调用 Rust 的系统代理/PAC 解析，Electron 由 Main 调用 Chromium 系统代理解析。共享业务服务可在 Bun / Node 执行；后台任务提交、流式游标与取消查询已接入；Renderer 请求门面与其余消费者继续按阶段 1.3 迁移。

#### 共享上下文所有者（阶段 2）

`BackgroundRuntimeServices` 通过可选 `BackgroundContextHostCapabilities` 装配共享 `context/services.ts`，统一持有与关闭上下文 scope；宿主提供资源根、当前资产根与文件策略。`host/client.ts` 和 `host/protocol.ts` 保持内部请求/响应、取消等待及超时契约，两端共享 `worker.ts` 的 JSON Lines 入口；Electron 的 `background-bun-process.ts` 适配子进程消息，原 Node Worker 入口已移除。原 `electron/` 实现路径保留兼容导出。

Windows Bun 1.4.4 的实际 CJS 子进程已加载现有 `knowledge-addon.node` 和 gzip tokenizer 资产，验证图片编码/切片、精确 Token 计费、文件撤权复检、scope 快照、取消与所有者退出。Electron 正式 Bun 入口通过内部 `host.initialize` 取得独立数据根和上下文资源根，内部请求仍受 Main 方法白名单、代次及限额约束。Tauri 当前装配渠道模型能力，上下文所有者随聊天任务接线交接。

#### 当前渠道任务入口（阶段 1.3）

`src/background-runtime/channel-tasks.ts` 由应用级 `BackgroundRuntimeServices` 持有，Tauri 与 Electron Bun Worker 使用同一实现。DTO 位于 `channel-task-protocol.ts`。桌面 `useLlmRequest` 按宿主能力统一提交后台，普通 messages Chat、统一 Embedding/Rerank、专用 STT、同步图片/语音生成、视频/音乐任务与 `callEmbeddingApi` 的独立 Embedding 使用同一后台任务客户端。Browser/Test 的模型执行与向量适配按需加载，虚拟候选由共享内核本地解析。

| 方法                       | 行为                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `channels.getTaskInfo`     | 返回任务所有者、服务时间、提交窗口与缓存限额。                                                                  |
| `channels.submit`          | 校验绑定与输入，持久化接受记录后返回回执，独立 scope 执行请求；相同标识与相同正文返回原回执，正文变化返回冲突。 |
| `channels.read`            | 按所有者、请求标识和事件 cursor 返回状态、增量、尝试投影及终态结果；读取始终是短 RPC。                          |
| `channels.readOutput`      | 按任务引用、资源 ID 与字节位置读取运行中的预览或已完成媒体，单次最多 192 KiB 原数据。                           |
| `channels.prepareInput`    | 为单个请求预留大业务输入容量，返回一分钟有效的单次 inputId。                                                    |
| `channels.writeInput`      | 按连续字节位置写入 Base64 分块，单块最多 192 KiB；相同内容的重复写可对账。                                      |
| `channels.releaseInput`    | 释放尚未提交的输入；已消费或已释放的引用按幂等方式处理。                                                        |
| `channels.readDiagnostics` | 按任务引用与独立 cursor 读取显式启用的脱敏诊断，普通 read 返回诊断水位。                                        |
| `channels.cancel`          | 中止任务自己的控制器，客户端继续读取取消终态与尝试记录。                                                        |
| `channels.list`            | 枚举当前缓存及持久恢复的任务元数据，供新窗口发现和核对原任务。                                                  |
| `channels.release`         | 确认消费后删除持久记录并释放结果/事件，保留提交窗口内的去重回执。                                               |

请求标识采用 `${serverTime}:${randomUUID}`，客户端重试时复用原标识及正文。首次提交接受一分钟内的标识；已有任务直接返回原回执，短期去重回执到期后，原标识随提交窗口过期。Worker 重建会更换任务 `ownerId`。旧引用继续用于查询、取消确认和释放元数据；以旧 owner 提交返回 `TASK_OWNER_CHANGED`，客户端保留 taskRef 供对账。

任务经历 `preparing → running → succeeded/failed/cancelled`，释放后为 `released`。配置由 Worker 读取并固定到 scope；回执里的 `configurationRevision` 标识该配置快照。共享模型服务完成候选、凭据选择、协议分派和回退，调度每次尝试结束后发布归因投影。后台错误投影保留渠道、模型、协议和决策，尝试错误使用固定展示文本。

事件包含递增 sequence，覆盖正文、推理、响应 chunk、预览图片和媒体进度。缓冲保留最近 256 条且最多 512 KiB；cursor 落后于缓冲时返回 `resetRequired` 与当前文本/推理及响应分段快照，客户端以返回 cursor 继续读取。完整响应保留最终工具调用等结构化字段。Rerank 沿用模型请求 DTO 的 `kind: "chat"`，以 `rerankQuery/rerankDocuments/rerankTopN` 识别和校验；结果位于 `LlmResponse.rerank`，包含文档索引、相关性分数与用量，执行归因的 operation 为 `rerank`。后台通过共享协议处理物理和虚拟主备，结果公开前的传输诊断字节保持非流式语义。设置页直接 Chat / Embedding / Rerank / Decision / Image / Audio 探测先经 `configuration.prepareProbe` 交接敏感草稿，普通任务以单次 `probeId` 引用；后台固定草稿和已保存网络偏好，沿用共享模型执行器。草稿可测试禁用/未保存渠道及显式端点，独立于正式配置和常规 Key 状态；逐 Key 检查的人工健康结果沿用原设置页门面写回。待使用引用保留一分钟，最多 32 份、每份最多 1 MiB，使用时取走，客户端结束后调用 `configuration.releaseProbe` 释放剩余引用。结构化决策的 `callDecisionApi` 与统一模型请求通过 `decisionInput` 进入后台，返回 `LlmResponse.decision` 及执行归因；TypeSafe / OpenRouter 共用既有协议核心，同协议主备按现有错误分类回退。显式协议/Key 的兼容调用使用同一草稿入口。仲裁状态机与审批授权仍由消费者持有。模型列表门面 `fetchModelsFromApi` 与设置页列表探测使用独立 `kind: "models"` 任务，输入为渠道 ID、单次草稿引用、请求标识及超时；允许空模型渠道草稿，后台固定网络策略并执行 Provider 列表协议，结果位于 `LlmResponse.modelList`。前端继续物化模型身份与能力。首个/显式 Key 用于物理渠道发现，常规 Key 状态保持原样。同步媒体探测使用同一隔离草稿并保留显式费用确认。客户端补齐每个响应 ID 的未消费后缀，保留 VCP 多响应边界；仅上报正文的协议继续使用文本回调。专用 STT 同样沿用模型任务 DTO，以 `transcriptionInput` 携带音频、语言及提示；执行归因 operation 为 `transcription`，端点由独立 `openai-audio-transcriptions` 路由解析。正文保留在 `content`，结构化结果位于 `LlmResponse.transcription`。客户端将字节音频规范化为 Base64，桌面转写引擎优先提交文件引用，由既有宿主网络能力流式读取，文件内容沿用上传边界。虚拟转写验证成员 ASR 能力，非流式响应诊断按结果前回退处理。普通提交 DTO 与流式快照各限 1 MiB，快照预算包括响应分段内的文本副本，终态 JSON 回执限 4 MiB；大图片及二进制媒体采用任务内引用，通过 `channels.readOutput` 分块读取。含媒体且超过回执预算的完整响应采用 JSON 引用，保留 Provider 重放数据与媒体字段；客户端恢复原 Base64 / ArrayBuffer 契约后释放任务。单任务资源最多 64 MiB，Worker 合计最多 256 MiB，单次读取最多 192 KiB；释放、过期、失败和退出均归还容量。取回中断保留原成功任务供重新读取。输入、文本快照或终态媒体总量超限返回可行动错误。默认最多同时执行 8 个任务、保留 32 份任务内容和 4096 个短期去重标识，释放结果可归还内容槽位。普通终态结果保留十分钟，到期后在后续访问中回收。

任务 scope 仅提交请求头模板所需的窗口呈现身份（应用版本、浏览器 UA / Client Hints 和语言）。Worker 在准备请求时，从宿主指定数据根的 `app-settings/settings.json` 和 `vcp-connector/config.json` 投影代理策略及 VCP 地址，保存后用于新 scope，在途 scope 保持副本。偏好文件缺失时沿用系统代理和空 VCP 地址；读取或格式错误通过 `MODEL_PREFERENCES_INVALID` 提示重新保存。系统代理解析能力与持久化根由宿主提供。双桌面的 localhost 与 IPv4/IPv6 回环地址默认绕过代理，其余 IP 与域名遵循当前请求的代理模式。Node HTTP(S) 代理与目标连接共用当前请求的证书校验策略；严格请求保持独立校验。原生连接重置、拒绝、DNS 和超时错误在发布输出前按共享候选预算转备，取消与显式停止优先；已有输出后固定原成员。协议版本 2 拒绝旧版本及调用方注入的网络策略。显式逐 Key 探测传递已保存 Key 的哈希引用；后台仅接受物理模型任务绑定中唯一匹配的 Key，过期引用在请求发送前失败。普通任务 DTO 与诊断回调分离。

`captureDiagnostics` 显式启用单任务最多 4 MiB 的诊断日志，`readDiagnostics` 返回按尝试划分的实际 route、编译后的 WireRequest、响应头、网络正文、usage 与完成/错误事件。后台遮罩非白名单头、敏感 URL 参数与已知凭据，并跨响应网络分块保留脱敏重叠区。诊断日志超限后停止采集；模型执行继续。客户端按普通 read 的诊断水位回放到 transport observer、请求快照和 Inspector，并在业务流回调送达后执行完成回调。诊断异常单独处理。

客户端在提交回执不确定时先查同一任务，确认未接受后才以原标识、原正文重试；轮询失联保留 taskRef，继续由后台持有已接受请求。显式取消发送后台 cancel 并等候终态。独立 Embedding 与 Chat 共用提交对账、取消确认、诊断水位及终态释放。Embedding 按实际成员与协议采集诊断，传输事件回放到原观察器和 Inspector。`callEmbeddingApi` 的 profile 参数在桌面端用于引用已保存渠道；物理渠道允许未录入模型 ID 的维度/协议探测，后台在 scope 内补入临时模型并执行共享 Key 选择和归因，保存配置保持原样。虚拟模型继续按显式绑定解析。同步图片/语音生成及设置页探测已交给后台任务；Suno / MiniMax 音乐生成与 MiniMax 翻唱预处理已交给同一后台任务。统一模型请求 Rerank 已接入同一后台任务客户端，查询与文档在虚拟主备间保持原样，结构化终态与诊断按任务水位交付。统一 Embedding 同样走模型中间件，维度摘要与 usage 保持原契约，完成时回报所选 Key 成功状态；独立 Embedding 返回向量数据。虚拟向量组合沿用单成员绑定与空间兼容约束。Recall 查询向量缓存未命中通过独立向量门面执行，缓存命中继续直接返回既有向量。任务元数据由共享 `ChannelTaskRecords` 持有，存于宿主指定数据根的 `llm-runtime/task-records.json`，最多 256 条、终态保留 7 天。接受回执和物理执行分别等待 preparing/running 元数据保存。新 Worker 在开放渠道操作前把旧在途记录转为 interrupted 并原子保存，read/list 可查询原引用；读写失败保留原文件并返回 `TASK_RECORD_STORAGE_FAILED`，修复文件或权限后可重试。

恢复记录通过 `resultAvailable: false` 标识结果缓存已释放，终态成功记录仍保留 succeeded。恢复 read 保留客户端 cursor、返回空事件和 `resetRequired: false`，已有输出继续留在消费方。当前 Worker 的结果、媒体、诊断与事件缓存沿用原有内存预算；消费完成的 release 同步删除持久元数据，中断及未消费记录继续可查。终态保存失败时返回当前真实结果和独立 recordWarning；缓存到期后，缺少活跃执行的旧运行记录按 interrupted 呈现。退出等待记录队列结束，并继续回收其他服务。

同步媒体模型调用复用 OpenAI、OpenRouter、Gemini、SiliconFlow、xAI 协议执行器及既有参数映射；图片编辑、mask、二进制音频与实际响应格式保持原契约。image/audio 虚拟渠道沿用既有候选策略，非流式响应的诊断字节允许结果前回退。任务队列、会话状态和媒体资产导入由现有消费者持有。

视频创建、轮询与结果下载同样由后台任务持有，覆盖 OpenAI、OpenRouter、Ark、Agnes 与 Gemini，进度通过既有事件及缺口快照交接。创建前的明确可重试失败可转备；第一次上游任务快照固定物理渠道，后续轮询/下载失败停止并保留尝试归因。后台期限覆盖等待和下载，取消作用于本地轮询及在途传输；远端作业终止遵循 Provider 协议。视频 URL 和二进制 ArrayBuffer 保持原契约。刷新后的客户端可凭原引用查询进度和分块取回结果。

音乐请求复用 Suno / MiniMax 的协议和参数映射，Suno 回执及 MiniMax 成功生成的歌词会固定当前成员，后续失败停止并保留归因。MiniMax 的歌词和合成共用任务取消、期限及诊断，Suno 的音频、视频和封面完整保留。翻唱预处理沿用 `kind: "chat"`，以显式 `musicAction: "cover-preprocess"` 和 params 中唯一的音频 URL / Base64 来源识别，结果位于 `LlmResponse.musicCoverPreprocess`；后台读取选定成员的凭据，客户端继续负责源标识、有效期与表单回填。实际 Provider 和翻唱模型由执行器校验；显式预处理可用于能力元数据尚未填充的已保存模型。

模型 options 超过 512 KiB 时使用 `prepareInput → writeInput → submit(inputId)`。Blob 图片/遮罩在 JSON 序列化前转为规范 Base64，文件引用继续交给宿主读取。单份准备输入最多 64 MiB，Worker 合计 256 MiB、默认最多 8 份，一分钟后在后续访问中回收。分块连续写入，相同 offset/内容重试幂等；完整上传后才允许同一 owner/request 消费一次。展开输入重新执行 admission 并核对外层绑定，敏感草稿仍使用专门配置入口。提交按原引用 DTO 去重；取消/失败释放待提交容量，退出清空。普通 DTO 独立受 1 MiB 限制，展开校验允许输入预算加 DTO 包络开销。大预览帧通过独立资源交接，具体生命周期如下。

预览字符串超过 64 KiB 后转为任务资源引用，`channels.readOutput` 在运行中、成功、失败和取消状态均可读取该任务保留的预览。连续预览只保留最新事件；移除旧事件时记录缺口水位，落后客户端按完整流式快照恢复。任务 read 为交付的预览引用授予 30 秒读取期限，分块读取续期，避免新帧覆盖正在传输的旧帧；最新帧随任务保留，替换后的旧帧在期限结束后于后续访问中回收。单任务预览最多 16 MiB，Worker 合计 64 MiB，与终态预算独立。预览容量紧张时沿用上一帧，预览读取失败单独告警，生成任务继续执行。客户端串行恢复完整预览后才调用原 `onPartialImage(base64, index)`，结果交付完成后释放任务；显式释放、记录到期和 Worker 退出回收全部预览。

### 1.2 借鉴 Minecraft 的架构关系

本文借用 Integrated Server / Dedicated Server / Logical Client 三种角色，表达“本机与远端共用业务服务契约”。这一类比只约束权威状态与客户端的关系。

- **桌面本机模式**：Tauri 或 Electron 宿主托管同一套 Bun 后台；主窗口和分离窗口连接同一份权威服务，宿主通过适配器提供原生能力。
- **远端模式**：客户端连接已配对的服务器。会话、任务与上游渠道凭据归服务器，客户端保存视图缓存、草稿和阅读位置。本机正在运行的任务按原服务策略继续执行。
- **内容转移**：跨服务器搬运会话或 Agent 时，走显式导入/导出与资产打包。

单一权威写入者可省去双端离线副本的合并流程，但多个客户端提交互相冲突的命令时，仍需服务端串行化、版本校验与冲突反馈。复杂树可以设计合并算法；本方案选择以在线权威服务控制一致性成本。

### 1.3 窗口生命周期边界

[WebView2 调查第 2.6 节](./地基迁移调查/webview2-migration-investigation.md#26-后台-js-运行时与渲染窗口生命周期耦合)已记录任务与渲染窗口绑定的问题。应分别处理：

- **隐藏窗口**：WebView 仍存在；当前托盘代码有隐藏窗口的路径，隐藏本身无法保证释放渲染内存。
- **销毁或刷新 WebView**：目标架构下，独立服务继续执行任务，重开的客户端重新订阅。
- **退出桌面宿主**：Integrated Server 随 Tauri / Electron 宿主退出；需要脱离桌面应用持续在线时，使用 Dedicated Server。
- **后台组件崩溃或重启**：依靠持久化恢复可见状态，受影响的非终态任务默认标记为中断；具备专门恢复策略的任务再恢复执行。上游请求和工具副作用按各自策略确认，原生组件故障按任务依赖判断影响范围。

---

## 2. 业务边界与运行时分工

### 2.1 已明确的业务职责

- **聊天域**：会话树、上下文与宏、Agent/工具循环、压缩及自动命名；向渠道服务提交明确的模型绑定、operation、参数和任务上下文。
- **渠道域**：渠道与模型配置的权威管理、凭据和 Key 状态、虚拟渠道解析、候选选择、模型执行路由、执行预算、上游请求与实际执行记录。作为所有模型消费者共用的服务，独立于聊天域。
- **客户端**：配置表单、模型选择、输入与展示、草稿和阅读状态；通过授权接口更新后台配置或发起调用。关闭配置页或聊天窗口后，已接受请求及 Key 状态维护继续归后台。
- **平台能力**：文件、系统、原生插件、检索与媒体处理按能力契约接入。每个契约明确数据归属、取消和错误语义。

聊天、渠道和任务服务优先部署在同一 Bun 后台进程，通过普通领域接口调用。平台能力在宿主或独立原生组件中提供，跨进程调用以完整能力操作为边界，减少流式增量的重复转发。

### 2.2 Bun 业务后台与宿主分工

下表描述目标职责；当前已接入范围见第 1.1 节，具体能力交接在迁移清单维护。

| 能力                                | 目标归属                                                     | 迁移时需核对                                                                                   |
| :---------------------------------- | :----------------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| 会话树、上下文管道、宏与 Agent 编排 | Bun 聊天与任务服务                                           | 复用 TS 领域逻辑，抽离 Vue、Pinia、DOM 和 UI 服务依赖                                          |
| 渠道配置、模型元数据与虚拟组合      | Bun 渠道服务拥有业务写入口和配置版本                         | 沿用配置 schema、元数据固化规则与现有持久化格式                                                |
| 凭据与 Key 状态                     | Bun 渠道服务管理选择、轮询、健康和恢复；安全存储由适配器提供 | 区分业务 owner 与底层密钥存储，限制凭据访问范围                                                |
| 候选、模型路由与执行预算            | Bun 渠道执行服务                                             | 复用共享核心，统一单次请求中的取消、预算和尝试记录                                             |
| 上游 transport 与协议适配           | Bun 组合 Provider Core 与共享 Node 网络 transport            | 双桌面统一由 Bun 建立上游连接；宿主提供系统代理 / PAC 解析，交接 TLS、上传、流式取消与诊断行为 |
| 网关、设备鉴权与事件流              | Bun 服务入口                                                 | 先完成本机业务闭环，再接远端 TLS、设备授权与连接管理                                           |
| 持久化与任务记录                    | Bun 领域服务持有提交责任，存储适配器完成读写                 | 交接旧写入者，兼容现有数据格式，明确操作日志和恢复边界                                         |
| 原生检索、媒体、系统和插件能力      | Tauri / Electron 宿主适配器或独立原生组件                    | 保留能力契约，逐项确定桌面与无头模式的可用范围                                                 |

业务 owner 与物理执行组件分别记录。LLM 上游网络传输统一归 Bun；Rust / Electron 宿主继续提供系统代理发现、文件策略与原生能力，候选选择、重试与任务终态由 Bun 业务服务统一管理。

### 2.3 Bun 运行时基线与待验证能力

运行时采用 Bun 1.4.4。当前双桌面已使用相同 Bun Worker 入口，Windows 渠道执行、Electron 上下文资源及目录分发包已通过实际验证。以下能力随对应迁移阶段验证：

| 关注点          | 实施条件                                                                                                                    |
| :-------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| TS 复用         | 复用算法和 DTO，拆除 Vue、DOM、Tauri 与 UI 错误提示的传递依赖。现有共享包优先沿用。                                         |
| HTTP / SSE / WS | 目标网关由 Bun 承载，认证、背压、心跳与重连由应用协议定义；当前 Worker 的 JSON Lines 通信继续用于过渡。                     |
| SQLite          | 可按持久化需求评估 `bun:sqlite`；本轮沿用现有数据格式，事务存储迁移另立方案。                                               |
| 网络请求        | 双桌面 Bun 复用共享 Node 网络实现，负责 TLS、系统 / 自定义代理连接、HTTP/1.1、上传、取消与诊断；宿主负责系统代理/PAC 发现。 |
| 原生扩展        | 原生 addon、共享库与辅助进程按平台、架构及 Bun 兼容性逐项验证，交付时列明附属依赖。                                         |
| 运行时分发      | 当前使用随包 Bun 与 JS bundle，后续完善 compile 自包含产物；版本随项目配置维护，交付记录覆盖平台产物、许可、签名和更新。    |

Tauri 与 Electron 已统一由 Bun 的共享 Node 网络 transport 直接访问上游。Rust 通过私有 `llm.proxy.resolve` 能力调用系统代理/PAC 解析器，Worker 使用返回的代理 URI 建立连接；Electron 沿用 Chromium 解析。Rust 持续读取 Worker 管道，使宿主能力回复独立于页面轮询。桌面 `common.ts` 已改走 `network.*` 短 RPC：大输入分块上传，响应按需拉取，等待头部或流字节时保持取消可达；页面停止消费一分钟后释放临时请求。旧 Rust LLM 本地转发服务已清理，移动端保留原有传输。Inspector 内部捕获沿用 Renderer 钩子和后台诊断，外部代理独立提供入站监听服务；具体进度见[后台运行时迁移清单](../Plan/llm-channel-backend-runtime-plan.md#下一步优先双桌面统一-bun-网络传输)。

### 2.4 Integrated 与 Dedicated 的能力组合

- **Integrated Server**：Tauri / Electron 托管 Bun 后台，宿主适配器提供路径、凭据、文件、原生插件等能力。持久化根目录由宿主通过项目应用路径入口解析并交给后台存储适配器。
- **Dedicated Server**：复用同一后台入口与业务模块，使用显式配置的数据根目录和无头宿主适配器。依赖 Rust 或其他原生组件的能力需提供无 GUI 运行形态，尚未适配的能力在协商中标记为不可用。
- **移动端本机模式**：保留现有移动后端适配；连接远端时使用 `RemoteServerBackend`，共享服务契约和可脱离 UI 的代码。移动本机运行时的演进另行规划。

两种服务部署形态共享领域契约，能力集合按部署声明。`packages/chat-server` 仅作为聊天服务拆包示例；渠道服务是跨工具基础设施，包布局随业务边界确定。

## 3. 总体逻辑架构

下图为迁移目标。Tauri / Electron 托管与 Dedicated 无头启动装配同一 Bun 后台，平台能力通过宿主适配器提供。

```mermaid
flowchart TB
  subgraph Clients["客户端：平台 UI 与领域协议"]
    Desktop["桌面主窗口 / 分离窗口"]
    Mobile["移动端远程模式 / 其他桌面 / 浏览器"]
  end
  Consumers["其他模型消费者：Recall / 媒体 / 翻译等"]

  subgraph Backend["共用 Bun 后台：权威业务状态与执行"]
    Gateway["业务网关：设备鉴权、命令与事件"]
    Chat["聊天域：会话树、上下文、Agent 与任务"]
    Channels["渠道域：配置、Key、候选、路由、预算与执行"]
    Transport["上游 transport / Provider 适配"]
    Storage["存储端口：配置、会话、操作、任务与资产"]
    Platform["平台能力端口：检索、媒体、文件、插件"]
    Gateway --> Chat
    Gateway --> Channels
    Chat -->|"逻辑模型调用"| Channels
    Channels --> Transport
    Chat --> Storage
    Channels --> Storage
    Chat --> Platform
    Transport --> Platform
    Storage --> Platform
  end

  Desktop <-->|"命令 / 投影 / 事件"| Gateway
  Mobile <-->|"授权远程连接"| Gateway
  Consumers -->|"统一模型执行入口"| Channels
  Host["Integrated：Tauri / Electron 宿主"] -.->|"托管 Bun 生命周期"| Backend
  Dedicated["Dedicated：无头启动入口"] -.->|"装配同一业务运行时"| Backend
  Platform --> Adapter["宿主适配器：桌面 / 无头"]
  Adapter --> Native["现有 Rust / 原生组件 / 系统能力"]
```

客户端业务网关、后台领域调用与平台特权接口分别定义权限和调用范围。Bun 内部领域调用沿用普通接口；跨进程平台能力通过受控桥接访问。

当前 `src/background-runtime/protocol.ts` 定义的是 Worker 请求/响应和候选解析 DTO，两端使用相同 JSON Lines；Electron 适配器保留宿主现有生命周期事件门面。本文后续的 `ChatBackend`、命令、事件与远端连接协议为目标接口，随业务迁移逐步实现。

---

## 4. 模块剥离、数据所有权与命令契约

### 4.1 迁移矩阵

下表路径相对 `src/tools/llm-chat/`。Server 表示 Bun 业务后台；原生能力通过第 2.2 节的宿主适配器接入。

| 当前源码                                                                                        | 目标归属                          | 已确认的耦合与迁移工作                                                                                                                                                         |
| :---------------------------------------------------------------------------------------------- | :-------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/pipeline/*`、`core/context-processors/*`                                                  | Server                            | `PipelineEngine` 经 `@/utils/errorHandler` 引入 Vue / Element Plus；正则、异步任务、转写和资产处理分别依赖设置、Pinia、composable、图片/PDF 能力。需拆分领域数据与平台适配器。 |
| `macro-engine/*`、`core/context-utils/macro.ts`                                                 | Server                            | 保留解析、注册与求值逻辑；`system` 宏依赖 Tauri OS/app API，`tools` 宏依赖工具发现服务。系统信息、工具清单、资产元数据和求值时间均通过显式上下文提供。                         |
| `services/sessionPersistenceRepository.ts`、`sessionPersistenceCoordinator.ts`                  | Server                            | 替换 Tauri FS/path，保留现有备份回退、损坏隔离、修订号和写入协调语义。选定存储实现后还需定义文件替换、刷盘与崩溃恢复边界。                                                     |
| `services/requestSnapshot*.ts`、`core/context-utils/preview-builder.ts`                         | Server                            | 上下文分析器经查询接口取得预览投影；预览绑定会话与配置版本，并约束宏变量、任务和检索缓存等副作用。                                                                             |
| `composables/session/useNodeManager.ts`、`useBranchManager.ts`、`useSessionNodeHistory.ts`      | Server 领域逻辑 + Client 导航状态 | 抽离树操作与历史；50 步历史上限来自 `useSessionNodeHistory`。多客户端 Undo/Redo 需要校验目标版本和生成中的节点。                                                               |
| `composables/chat/useChatExecutor.ts`、`useSingleNodeExecutor.ts`、`services/llmChatService.ts` | Server 编排 + Client 输入适配     | 服务端持有请求、取消、压缩、自动命名、Sub-Agent 和工具循环；输入框读取、提示与草稿组装留在客户端。                                                                             |
| `services/chatStreamReceiver.ts`                                                                | Client，可抽成共享核心            | 复用 offset 拼接与快照对账；外层增加实例、任务/生成标识、快照版本和订阅生命周期校验。                                                                                          |
| `components/*`、`composables/visualization/*`、`composables/input/*`                            | Client                            | 保留渲染、输入、布局与平台交互。附件元数据/预处理可在客户端形成，权威资产注册与上游请求编译由服务端完成。                                                                      |

### 4.2 渠道管理迁移范围

下列源码路径相对仓库根目录。迁移覆盖配置与实际执行链路，配置编辑界面继续作为客户端保留。

| 当前入口                                                                                       | 后台迁移职责                                                        | 客户端与调用边界                                                                                         |
| :--------------------------------------------------------------------------------------------- | :------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------- |
| `src/composables/useLlmProfiles.ts`、`src/types/llm-profiles.ts`                               | 渠道/模型/虚拟组合的权威配置、版本、导入导出与引用维护              | 表单读取配置投影，经命令更新；模型元数据在创建、导入、刷新或显式应用预设时固化，执行端读取模型已保存值。 |
| `src/composables/useLlmKeyManager.ts` 及凭据存取适配                                           | Key 选择、健康状态、冷却/恢复与持久化，凭据按授权交给实际请求执行者 | 常规界面接收掩码与状态，凭据维护使用独立授权接口；Rust / JS 间是否传递 Key 随执行边界确定。              |
| `src/llm-apis/execution/channelRequestExecutor.ts`、`packages/llm-core/src/virtual-channel.ts` | 虚拟候选、回放目标、预算、取消、输出后成员固定与尝试记录            | 聊天、Recall、媒体等提交逻辑绑定与用途；各 operation 的支持范围按现有契约逐项迁移。                      |
| `src/composables/useLlmRequest.ts`、`packages/llm-core`、`src/llm-apis/`                       | 模型路由、Provider 参数构建、请求/响应与流解析、错误分类            | 共享核心复用于 Bun 渠道服务；前端 facade 改为后台调用适配，原生 transport 按整轮请求边界接入。           |
| `src/llm-apis/common.ts`、Bun 网络服务与 Inspector 接入                                        | 网络策略、上游连接、取消及诊断采集                                  | 业务消费者使用统一执行入口，Inspector 接收按权限脱敏的执行记录。旧路径按消费者迁移进度交接。             |

渠道域为每次逻辑请求关联绑定、配置版本、任务来源、取消标识和执行预算，输出规范化增量、结果、错误及实际执行信息。具体 DTO 优先沿用共享核心；客户端与 Bun 后台之间补充流式协议和取消确认，候选与预算在后台统一管理。

客户端可按 `ChatBackend` 与渠道配置/执行接口分开组织代码，但它们共用后端连接、服务身份、授权与事件基础设施。后台的聊天编排优先通过同一 Bun 进程内的渠道领域端口调用，跨进程调用保留在平台能力边界。

### 4.3 自包含命令与执行上下文

当前 `llmChatService.sendMessage` 在参数缺失时读取当前会话、当前 Agent 和输入框临时模型。目标服务入口改为显式命令。以下为领域草案，引用类型沿用仓库，新增类型的最终位置在拆包时确定：

```ts
export interface SendChatTurnCommand {
  operationId: string;
  sessionId: string; // 首期发送要求会话已创建
  parentId: string; // 必须是该会话中存在且允许追加的父节点
  expectedSessionVersion: number;
  agentId: string;
  modelSelection:
    { kind: "agent-binding" } | { kind: "explicit"; model: ModelIdentifier };
  content: string;
  attachmentIds?: string[]; // 当前 Server 已注册且调用者有权使用的资产
  disableMacroParsing?: boolean;
}
```

- 创建会话使用独立的幂等命令，并明确根节点初始化规则；发送命令校验 Agent、父节点和资产归属。
- 聊天服务固定本轮 Agent 与上下文配置版本，并把明确的模型绑定和调用上下文交给渠道服务。渠道服务负责校验绑定并固定本轮渠道执行配置快照，统一管理候选、替换、回退和重试预算；实际目标与尝试记录关联聊天任务。
- Sub-Agent 深度、工具权限与成本限制由服务端执行上下文推导；客户端提供的字段只能作为经校验的请求参数。
- 成功接受后返回 `operationId`、`taskId` 和会话版本；失败返回可分类错误，由各端 UI 决定提示方式。

### 4.4 并发写入与幂等

1. **单写入者**：同一业务数据集只有一个权威 owner。Bun 领域服务持有写入责任，存储适配器按领域提供读写；多个组件访问同一根目录时隔离其写入范围。切换时停止旧 owner 的自动保存并完成待写数据；旧 WebView 与新服务同时写相同 JSON 会绕过网络版本校验。
2. **配置与聊天分别交接**：渠道配置、Key 状态归渠道域 owner；会话树归聊天域 owner。Agent、世界书和资产管理的独立编辑入口也需通过对应后台更新。跨域使用带版本投影和变更事件，各域保持自己的写入责任。
3. **同一会话命令串行提交**：树变更与任务提交校验 `expectedSessionVersion`。多个生成任务可并行请求上游，但节点提交仍进入会话写入队列；编辑、删除、压缩和 Undo 遇到运行中的依赖节点时，明确拒绝或先取消并等待终态。
4. **版本分工**：新增逻辑 `sessionVersion` 标识内存中的领域提交；现有 `_persistence.revision` 继续标识持久化提交。流式增量另由 `generationId + offset` 定位，两类版本在快照中明确标注。
5. **持久化去重**：以服务器、调用设备与 `operationId` 定位操作，保存请求摘要和原始回执；同 ID、不同正文返回冲突。去重记录、会话节点与任务记录定义统一的提交/恢复边界，接受回执在可恢复提交后返回。沿用多文件 JSON 时需引入可恢复操作日志；若改用事务存储，另写格式迁移方案。
6. **上游结果不确定性**：服务在上游已接受请求、但本地尚未记录结果时崩溃，无法仅凭客户端 operationId 保证上游恰好执行一次。恢复时将此类任务标记中断或结果待确认，自动重发依赖上游幂等能力和任务策略。

### 4.5 共享树与客户端阅读状态

节点、拓扑、压缩结果和任务状态由 Server 持有。阅读位置、展开状态、草稿与当前查看分支按客户端保存。现有 `activeLeafId` 可以保留为存档默认分支；显式变更该默认值属于带版本的共享写操作。单纯查看另一分支应只更新客户端阅读状态，发送时仍显式提交 `parentId`。

---

## 5. 客户端 `ChatBackend` 与数据隔离

桌面和移动端已有各自 UI 与平台存储。优先共享 DTO、协议和可脱离 UI 的逻辑，各端通过适配层使用已有界面。

### 5.1 接口草案

```ts
export interface ChatBackend {
  readonly backendId: string; // 客户端配置 ID；连接后核验稳定 serverId
  readonly kind: "standalone-local" | "integrated-local" | "remote-server";

  listSessions(query?: SessionListQuery): Promise<SessionsIndexProjection>;
  getSessionSnapshot(sessionId: string): Promise<SessionSnapshotEnvelope>;
  createSession(cmd: CreateSessionCommand): Promise<SessionCreatedReceipt>;
  sendChatTurn(cmd: SendChatTurnCommand): Promise<TurnAcceptedReceipt>;
  cancelTask(cmd: CancelTaskCommand): Promise<TaskReceipt>;
  mutateTree(cmd: TreeMutationCommand): Promise<TreeMutationResult>;
  buildContextPreview(query: ContextPreviewQuery): Promise<ContextPreviewData>;
  getAssetAccess(assetId: string): Promise<AssetAccessDescriptor>;
  uploadAsset(file: Blob, meta: AssetUploadMeta): Promise<AssetProjection>;
  subscribe(
    options: SubscriptionOptions,
    handler: (event: ServerEvent) => void
  ): UnsubscribeFn;
}
```

示例聚焦聊天业务；渠道配置与统一模型执行是独立的共享后台能力，Agent、世界书、任务列表和操作状态查询也需配套接口。连接状态通过事件或各端响应式适配器呈现，协议层保持普通 TS 类型。取消操作明确指向 `taskId` / `generationId`，携带操作 ID；树变更命令同样携带预期版本。

### 5.2 模式与切换规则

| 维度       | 桌面本机内置服务                                            | 远端服务                                       | 移动本机后端                       |
| :--------- | :---------------------------------------------------------- | :--------------------------------------------- | :--------------------------------- |
| 连接       | Tauri / Electron 宿主提供本次就绪的回环地址与本机客户端凭据 | 配对后解析候选 Endpoint，验证服务身份          | 现有移动运行时适配                 |
| 权威数据   | 本机应用配置目录；由服务独占相应业务写入                    | 远端服务数据根目录                             | 移动端自己的存档与存储格式         |
| 客户端缓存 | 视图、草稿、阅读状态                                        | 按服务和设备身份隔离的投影缓存、草稿、阅读状态 | 沿用本机存储，缓存层可共用领域接口 |
| 资产       | 经授权的本地协议或回环流                                    | 受控资产接口；返回客户端可访问的地址/句柄      | 沿用移动资产注册与解析             |
| 离线       | 服务不可用时显示缓存和可行动错误                            | 已接受任务由远端继续执行；草稿留在客户端       | 按移动平台现有能力执行             |

缓存键至少包含稳定 `serverId`、当前授权身份与业务 ID，避免跨主机 ID 碰撞或切换设备凭据后泄漏旧投影。服务器重启只更换运行实例 ID；安装/存档迁移时如何保留 `serverId` 需随存储规范确定。

切换后端时取消旧订阅、清空 receiver 暂存与内存投影、替换资产解析器，并隔离未完成请求的回调。旧服务上已接受的任务继续归旧服务，界面保留任务入口；跨服务发送草稿前须重新上传或注册附件。远端断线期间仅保留草稿，写命令在重连后重新校验版本。

---

## 6. 流式事件、快照与断线重连

### 6.1 现有 receiver 的复用范围

`ChatStreamReceiver.receive()` 用绝对 UTF-16 offset 去重和补齐文本；节点缺失或出现缺口时请求快照。`snapshot()` 按 `requestStartTime` 对齐同轮请求并重放暂存增量。当前类没有服务身份校验、网络事件序号、过期快照拒绝或跨重启的任务恢复能力。

网络适配层应先校验 Server / 实例 / 会话版本，再将合法 payload 交给 receiver。以明确的 `generationId` 识别请求轮次，逐步替代仅依赖可选时间戳的识别方式。

### 6.2 事件与版本

- **事件信封**：携带 `protocolVersion`、`serverId`、`instanceId`、`seq`、事件类型及相关会话/任务 ID。cursor 编码实例和事件位置；授权过滤允许产生序号空隙。
- **`stream.delta`**：包含现有增量字段，并关联 `taskId` / `generationId`；正文与 reasoning 分别计算 offset。
- **`session.snapshot`**：包含领域版本、持久化修订号、运行任务投影及一致的事件水位。终态快照结束对应生成；较旧快照在 receiver 外层拒绝。
- **`task.state`**：覆盖排队、执行、审批等待、中断及终态。后台任务 registry 可复用投影思路，执行恢复由任务运行器负责。
- **`cursor.expired` / reset**：表示需要重新取得订阅范围的权威投影。范围包括会话列表、打开的会话、任务和已订阅配置，避免只恢复当前一条会话。

事件缓冲同时按条数、字节与保留时间设上限。大快照走独立查询；慢客户端限流或断开后重建投影，避免其阻塞任务或无限占用服务内存。重放前按当前权限重新过滤，撤销授权时终止既有订阅。

### 6.3 快照与订阅的衔接

1. 客户端携带上次 cursor 请求续订；窗口内的事件按顺序重放。
2. cursor 过期或服务实例变化时，通过服务端提供的“一致快照 + 水位”流程重建：在串行提交边界捕获投影与 cursor，再从该水位后补发事件。传输期间缓冲过期则重新开始。
3. 快照之后到达的旧事件根据水位丢弃；新事件经过版本与 generation 校验后应用。receiver 的 offset 对账仅负责单轮文本范围。
4. WebView 刷新或手机断线与任务取消解耦；后台执行组件重启后，受影响的非终态任务默认显示中断，具备专门恢复能力的任务再按策略恢复。原生能力调用与 Bun 任务运行器之间还需对齐取消、失败和终态确认。

浏览器原生 `EventSource` 无法任意设置 Authorization Header；拟采用 fetch 流读取 SSE，显式发送凭据与重连游标。若选 WebSocket，需设计适配客户端 API 的握手票据/认证过程。完整协议随实现确定，两种传输共用领域事件。

---

## 7. 宿主、进程协作与分发

目标为双桌面托管同一 Bun 后台。Tauri 与 Electron 已管理同一 Bun Worker 入口和业务协议，当前运行时为 `0.25.0-bun-worker`。Electron 分发包的 Bun/Worker 位于 `resources/background-runtime/`；原生图片模块与 tokenizer 资产从明确的 ASAR 解包目录访问。以下服务网关与跨平台进程保护约定继续按阶段落实，当前实现范围见第 1.1 节。

### 7.1 Bun 独立后台的生命周期

- **启动与就绪**：目标 Bun 服务绑定 `127.0.0.1:0`，经受控父子通道向宿主回报端口、协议版本、实例 ID 与能力；Tauri / Electron 宿主校验就绪与超时。平台接口另行握手。当前 JSON Lines Worker 的 ready / 心跳与未来 HTTP 服务就绪分别维护。
- **凭据分域**：本机客户端 token 与内部原生桥 token 分开生成，使用安全随机数；经受限 IPC/父子通道传递，日志与可见命令行参数中清除秘密。仅将客户端所需凭据交给被授权窗口。
- **Windows**：Job Object 使用 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`，宿主持有 Job 句柄且禁止子进程继承；优先挂入 Job 后再放行子进程执行。加入失败应终止启动。该机制在最后一个 Job 句柄关闭时终止关联进程，实际完成时间由系统调度决定。
- **Linux**：可使用 `PR_SET_PDEATHSIG`，处理父进程退出竞争及父线程语义，并结合父子管道/进程组管理后代。
- **macOS**：使用父子管道 EOF、平台进程监控与进程组退出策略；`prctl(PR_SET_PDEATHSIG)` 属于 Linux API。
- **正常退出与崩溃**：Integrated 随桌面宿主退出，Dedicated 使用独立的服务生命周期。正常退出先停止接受新命令，按任务策略取消/等待并完成可恢复写入，再退出 Bun；超时才强制结束。异常退出后恢复可见记录并将受影响任务标记中断，具备专门恢复策略的任务再恢复执行。

关闭窗口与保留托盘、销毁渲染窗口的具体策略需在真实 Tauri / Electron 环境验证。服务与渲染进程分离后仍需测量内存、启动耗时和大上下文负载，本文不预设内存收益数值。

### 7.2 领域调用与平台能力接口

Bun 内部业务服务通过普通接口调用，平台特权能力通过宿主桥接。Bun 无法直接调用 WebView 的 `invoke`，Electron 已通过私有 JSON Lines 适配器与 Main 通信；跨进程接口明确方法范围、数据大小、超时、取消和并发上限。

- **渠道执行**：Bun 渠道服务统一任务标识、预算和流式结果，供聊天与其他消费者按完整逻辑调用接入。原生 transport 持有连接时，通过适配器关联取消与终态；凭据按最小访问范围交付，重试由渠道服务管理。

- **检索**：抽出 `recall` 服务契约，保留当前查询编译、检索策略、向量配置、缓存隔离和资产代际语义；底层按需要调用 Rust `recall` / `knowledge` 能力。
- **媒体与系统能力**：图片/PDF、OCR、目录搜索、去重与原生插件等分别适配。依赖 WebView 的服务还需单独迁移；关闭窗口后继续执行的任务只能依赖独立运行的能力。
- **客户端工具**：经用户批准后，设备可声明自己提供的工具；路由绑定设备、工具版本与调用权限。设备离线、审批超时或撤销授权时，返回明确状态，避免自动转由另一主机执行。
- **审批与协议**：高危操作的授权由执行端落实；沿用 [tool-calling](../../src/tools/tool-calling/ARCHITECTURE.md) 和 [vcp-connector](../../src/tools/vcp-connector/ARCHITECTURE.md) 已定义的协议与授权流程。

### 7.3 打包与更新

按两步演进交付：

1. **业务迁移期**：沿用随包 Bun 1.4.4 与 JS bundle。Tauri 当前使用 `bun + worker.cjs`；Electron 在既有服务迁入共享业务模块后切换到同一 Bun 后台，先保持上下文、模型与宿主能力完整。
2. **交付完善期**：通过 `Bun.build({ compile: ... })` 形成自包含可执行文件，内嵌 Bun 与业务代码。桌面宿主托管该产物，无头入口装配同一业务模块与相应能力适配器；Web UI 静态资源按无头交付需求打包。原生 addon、共享库和辅助进程逐项确定分发方式。

资源准备按 Bun 版本和目标平台隔离 ZIP 缓存，损坏缓存可在本次准备中重取；发布摘要验证成功后原子更新缓存，再提取目标可执行文件。准备目录仅保留当前目标的 Bun，重复准备可复用运行中的同字节 Windows 文件。macOS 的跨平台资源准备与实机启动、签名验收分别记录。

运行时版本与仓库 `packageManager` 对齐，记录平台/架构、资源布局、许可、签名和升级覆盖行为。各后台组件、宿主、服务协议及持久化 schema 需要兼容协商；更新前协调各域 owner 停止写入，必要时备份。现有数据格式保持兼容，SQLite 或其他事务存储改造另立迁移方案。

---

## 8. 网关与远程安全边界

### 8.1 默认本机服务

默认仅绑定 `127.0.0.1`，仍要求客户端 token、Host/Origin 检查、严格 CORS 与 WebSocket Origin 校验。回环地址限制网络监听范围，本机恶意网页、DNS rebinding 或被盗 token 的风险仍需由认证和请求校验处理。

原生桥与业务服务使用独立凭据和方法范围。Tauri 窗口授权、WebView 网络策略和原生移动网络限制随接入配置核对。

### 8.2 用户开启远程连接

1. **网络与身份**：支持局域网、用户配置的 VPN/隧道；保持 Companion 构想中的官方中继边界。远程 API 使用经身份校验的 TLS，或经明确设计和验证的加密通道。VPN 可达性与设备授权分别检查。
2. **配对**：一次性二维码包含服务器标识、候选 Endpoint、公钥/证书指纹、短期 nonce 和有效期。握手验证持钥证明与防重放，授权端明确确认设备及 scope 后签发可撤销凭据。具体密码学协议与证书信任流程需单独确定。
3. **授权**：沿用 Companion 的 `chat:read`、`chat:write`、`assets:read`、`assets:upload`、`tools:execute` 等 scope，并检查具体会话、任务与资产访问权。渠道配置维护、凭据维护与模型执行另行细分权限；聊天权限仅授权其业务范围内的调用。吊销同时终止订阅、客户端工具挂载和未完成审批。
4. **凭据与投影**：上游 API Key 留在服务器，由模型执行层使用。模型列表、Agent、快照、请求分析和错误信息均返回按权限裁剪的投影；原始 Authorization Header、插件秘密与本地绝对路径需脱敏。
5. **资产**：使用可鉴权的流读取、同源会话或短期单资产签名地址；长期设备 token 留在凭据通道。接口校验资产归属、路径、媒体类型、大小和 Range 请求，渲染环境处理返回内容的执行风险。
6. **高危动作**：文件写删、Shell、浏览器自动化和高成本调用按执行端策略审批；无头部署提供自己的审批渠道或保持拒绝。UI 离线时审批保持等待或超时。

路由建议在协议设计时统一选定版本化前缀；桌面宿主与 Bun 的能力调用使用私有管道，远端客户端使用专用业务 Gateway。

---

## 9. 渐进实施路线与待定项

以下阶段按依赖顺序推进。渠道实施任务在[后台运行时迁移清单](../Plan/llm-channel-backend-runtime-plan.md)维护；聊天和远端阶段在本文保留架构约束，具体施工计划另行维护。

### Phase 1：渠道后台完整执行

- 以现有 Bun Worker 和共享核心为起点，交接渠道配置、凭据、Key 状态与配置版本，保留持久化格式。
- 后台接管候选、路由、请求、失败回退、预算、取消、超时和执行记录；客户端保留配置编辑、流式呈现与人工干预。
- 沿现有消费者逐项迁移调用门面，核对真实上游流式请求、取消、代理/TLS 与 Inspector，按实际依赖收敛旧 proxy。

### Phase 2：双桌面统一 Bun 后台

- 复用 Electron 的上下文与模型服务，抽离 utility process 的消息通道和宿主依赖，迁入可共享业务模块；为 Tauri / Electron 提供各自平台适配器。
- 两端接入同一 Bun 业务运行时，交接既有能力后再切换启动入口并清理被替代的路径。当前运行时加 bundle 的交付方式继续服务于迁移。
- 双桌面 Bun 已共用 Node 上游传输与文件展开，宿主提供系统代理/PAC 解析；桌面 `common.ts` 通过短 RPC 接入同一后台网络服务，旧 Rust LLM 本地代理已清理。
- 在真实双桌面环境核对就绪、流式与取消、已有上下文和模型能力、异常退出及应用退出回收；补齐各平台启动和资源布局验证。

### Phase 3：聊天与 Agent 任务迁移

2026-11-07 已启动包含工具系统管理器本体的整体后端重构。工具注册、工厂、生命周期、执行与上下文扩展随聊天一并交接；前端持有展示与客户端投影。首批后台工具核心、双宿主 RPC 和三个工具服务已接线，46 个内置工具的展示注册已独立，后台服务先加载可用配置再启动，上下文扩展纳入统一调用租约；全局目录、工具执行和基础审批已切后台任务；主聊天循环、动态装配和 Agent 权威仓储继续迁移。施工断点见[实施记录](../Plan/chat-agent-tool-runtime-backend-rebuild.md)。

内置工具按核心能力与实际依赖选择：优先工具管理器、文件安全编辑、受管进程／Shell／脚本和聊天上下文服务；筛选、批量替换等专项工具暂缓。已接入的三个工具保留，后续暂停外围功能扩展。统一切换时，暂缓服务退出旧前端执行入口；Agent 工具目录由后台投影。具体分组见[施工范围](../Plan/chat-agent-tool-runtime-backend-rebuild.md#11-内置工具取舍2026-11-07-调整)。

- 迁移会话权威状态、上下文管道、宏、Agent/工具编排，复用后台渠道服务；交接 Agent、世界书、资产等编辑入口的写入责任。
- 落实自包含命令、操作记录、任务终态、事件缓冲、一致快照与重连对账，客户端刷新或销毁后由后台继续执行已接受任务。
- 后台退出后恢复可见记录和中断状态，按具体任务能力提供执行恢复；保留上游结果待确认与工具副作用的处理边界。

### Phase 4：自包含交付、无头部署与远程接入

- 完善 Bun compile 产物和平台原生依赖清单，为同一后台入口装配桌面与无头适配器，明确 Dedicated 首期能力及数据根目录。
- 先完成无 GUI 启动和能力组合，再落实远端网关、TLS、设备配对与吊销、权限、资产访问和无头审批。
- 桌面、移动及浏览器客户端按服务契约接入；落实服务身份隔离、离线草稿、旧回调隔离和多客户端一致性。移动本机实现继续沿用。

### 后续实施需细化

- 凭据的底层存储与访问范围、配置 revision、现有写入者的交接顺序，以及各宿主能力的接口粒度。
- 原生 transport、检索、媒体和插件的适配落点，Dedicated 首期能力集合及其无 GUI 原生产物。
- 兼容现有格式的操作日志和任务恢复方案；事务存储如有需求，另行规划格式迁移与回退。
- 配对协议、证书信任、WebView/移动端连接方式及无头审批渠道。
- 预览的副作用规则、运行中节点的编辑约束和多客户端 Undo/Redo 语义。
- 各平台/架构的运行时与原生扩展兼容范围、退出策略、签名和升级协商。

## 10. OpenCode 工程参考

2026-11-06 对照本地 OpenCode 源码核对，参考版本为 `f212b86fb22b2788a507795399081119f2aabd4d`。以下链接固定到该版本，便于区分源码事实与 AIO 的目标设计。

| 已核对的源码事实                                                   | 工程入口                                                                                                                                                                                                                                                                      | 对 AIO 的参考                                                |
| :----------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------- |
| CLI 使用 Bun build 的 compile 与 bytecode 配置生成分平台可执行文件 | [CLI 构建](https://github.com/anomalyco/opencode/blob/f212b86fb22b2788a507795399081119f2aabd4d/packages/cli/script/build.ts)                                                                                                                                                  | 自包含后台是后续交付形态，当前 bundle 路线可继续承载业务迁移 |
| CLI 构建调用 Web UI 资源归档，并通过文件资源嵌入产物               | [资源归档](https://github.com/anomalyco/opencode/blob/f212b86fb22b2788a507795399081119f2aabd4d/packages/cli/script/app-assets.ts)                                                                                                                                             | 可复用于后续自带网页端的无头交付                             |
| Electron 构建准备 CLI，并通过 extraResources 放入桌面资源目录      | [桌面构建](https://github.com/anomalyco/opencode/blob/f212b86fb22b2788a507795399081119f2aabd4d/packages/desktop/script/build.ts)、[资源配置](https://github.com/anomalyco/opencode/blob/f212b86fb22b2788a507795399081119f2aabd4d/packages/desktop/electron-builder.config.ts) | 桌面宿主托管独立后台，壳的运行时与业务运行时分别管理         |
| 桌面通过 Service.ensure 启动或复用后台服务                         | [后台服务入口](https://github.com/anomalyco/opencode/blob/f212b86fb22b2788a507795399081119f2aabd4d/packages/desktop/src/main/service/background-service.ts)                                                                                                                   | 生命周期和版本协调可参考；AIO Integrated 默认随宿主退出      |

**AIO 的设计选择**：双桌面统一 Bun 后台，先完成渠道执行和业务状态交接，再迁移聊天任务，随后完善 compile 与 Dedicated 交付。OpenCode 同时维护的 Node SEA 路线仅记录为参考，本轮 AIO 后台目标为 Bun。

**待验证能力**：AIO 的真实上游请求、流中取消、代理/TLS、原生扩展、资源占用和跨平台运行仍按各阶段验证。独立进程提供生命周期隔离，任务恢复依赖第 6、7 节的状态与恢复策略。

## 参考依据

AIO 当前实现以第 1 节和迁移矩阵所列文件为准，2026-11-06 已补充后台 Worker 与宿主现状；OpenCode 源码参考见第 10 节。以下外部 API 链接沿用 2026-11-02 的核对记录：

- [Bun HTTP 服务](https://bun.com/docs/api/http)、[fetch / TLS / proxy](https://bun.com/docs/api/fetch)、[SQLite](https://bun.com/docs/api/sqlite)。
- [Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)：Kill-on-close 依赖最后一个 Job 句柄关闭。
- [Linux PR_SET_PDEATHSIG](https://man7.org/linux/man-pages/man2/PR_SET_PDEATHSIG.2const.html)：Linux 专有接口，含父线程与退出竞争语义。
- [MDN EventSource 构造参数](https://developer.mozilla.org/en-US/docs/Web/API/EventSource/EventSource)：原生接口提供 URL 与凭据模式选项，自定义 Header 需采用其他客户端实现。
