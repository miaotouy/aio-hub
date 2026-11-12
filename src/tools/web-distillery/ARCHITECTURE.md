# 网页蒸馏室 (Web Distillery) — 架构文档

> 最后更新：2026-11-12

## 1. 概述

网页蒸馏室是一个多模式网页内容提取工具，设计目标是**高纯度地从任意网页中提炼出有价值的内容**。它同时服务于两个场景：

- **Agent 自动化调用**：通过后台 `BackendToolRegistry` 保留 `quickFetch` / `smartExtract` / `jinaFetch`，并提供统一 `fetchPage` 与 `searchWeb` 入口供 LLM Agent 调用。
- **人工交互操作**：提供可视化的交互式配方编辑器，让用户通过点选元素来定制提取规则，并保存为站点配方复用。

工具提供以下提取方式，按页面特点和服务偏好选择：

| 模式          | 触发方式                            | 特点                                                             |
| ------------- | ----------------------------------- | ---------------------------------------------------------------- |
| `fast`        | `quickFetch()`                      | 优先 HTTP，动态页面可回退本地浏览器                              |
| `smart`       | `smartExtract()`                    | 后台隔离页面渲染，支持 SPA                                       |
| `jina`        | `jinaFetch()`                       | Jina Reader 云端提取引擎，免本地渲染高保真输出，支持全局偏好设置 |
| `deepseek`    | `fetchPage({ engine: "deepseek" })` | DeepSeek 云端 Markdown 正文提取，复用 LLM 渠道                   |
| `interactive` | 交互配方 Tab                        | 可视化浏览器视口，人工拾取规则                                   |

### 共享正文提取与后台迁移

- `src/shared/web-distillery/` 持有六阶段清洗算法、类型、能力目录、内置配方及程序化提取器；解析／清洗／日志通过端口注入。窗口 `core/transformer.ts`、阶段构造器和旧类型入口保持兼容，默认装配 DOMParser 与 DOMPurify。
- `src/backend/web-distillery/extraction.ts` 提供有界解析池，独立受管 Bun 子进程执行同一共享算法。请求校验并复制数据型规则，内置程序化提取器通过已知 ID 选择；每次解析使用独立惰性 DOM，页面脚本和网络资源保持关闭。池限 2 并发、32 项接受量，30 秒包含排队，取消及退出等待进程排空。
- `scripts/prepare-distillery-runtime.ts` 生成自包含解析 Worker，由两宿主共享后台准备入口调用；结果与诊断分离，输入／输出限量为 8／16 MiB。工作台通过结构化后台任务使用这些资源；人工配方编辑保留独立 iframe。
- `src/background-runtime/web-distillery/native.ts` 由 Bun 直接装配现有原生叶子，独立持有 HTTP／代理及身份状态；`src/backend/web-distillery/local.ts` 接通 HTTP 至正文解析，随 BackendServices 关闭排空。网络投影及浏览器升级判断由后台执行入口统一使用。`fetchBrowser` 内部入口已复用原生代理与共享页面核：Bun 固定配方快照，Electron 与 Tauri Windows／Linux 创建隔离页面，导航继续经过会话代理，取消及后台代际恢复等待页面关闭。Tauri 构造时移除应用协议及 IPC handler，在远程导航前原生关闭消息传输，统一命令分发额外校验页面标签；页面窗口跳过应用窗口状态与前端监控。Windows 使用每任务独立 InPrivate 环境，等待浏览器进程退出后删除目录；Linux 使用临时上下文，终止页面进程并清理站点数据。页面并发为 4，HTML 上限 8 MiB，macOS 原生策略待接入。受管浏览器装配与平台边界见[整体重构方案第 94 节](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#94-tauri-受管浏览器与双平台原生验证2026-11-09)。

macOS 接续需先落实可观察的物理停止边界：当前 Wry 的 WKWebView 释放路径额外持有原生对象，窗口销毁与停止资源加载均须补充页面执行资源的退出证据。后续原生／进程隔离方案沿同一后台取消与排空契约接入，并在目标 SDK 和真实 macOS 宿主核对权限拒绝、阻塞页面取消及站点数据释放；源码复核见整体方案 §200。

- `src/backend/web-distillery/cloud.ts` 提供内部 Jina／DeepSeek 网页执行；每次操作固定保存态偏好，DeepSeek 通过 ChannelModelServices 固定渠道、密钥及网络快照。纯协议和结果映射由共享模块持有；统一执行入口将已接受偏好快照传入云端，复用已有渠道作用域。云端作用域有界接受、正文限量并随后台退出排空，见[整体方案第 100 节](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#100-云端网页引擎与渠道请求作用域2026-11-09)。

### 统一后台任务与窗口交接

`src/backend/web-distillery/execution.ts` 固定操作偏好与整批配方目录，完成一次身份选择、HTTP／浏览器回退、内容嗅探和最终正文解析。`tool.ts` 将五个公开字符串方法注册到后台目录，并提供 `fetchPageData`、`searchWebData`、`extractContentData`、`fetchSourceData` 四个窗口专用结构化方法。两类入口共用持久任务和固定领域错误，请求摘要保留来源和选择字段。

本地浏览器使用与 HTTP 相同的身份快照、LocalStorage、动作和滚动配置；实际 HTML 捕获完成并清理页面后，进入独立惰性解析进程。内置配方按 ID 复用源提取器，同时应用保存态声明式覆盖。整次操作最多接受 32 项、整体期限 300 秒，取消等待物理清理，关闭观察窗口保留已接受任务。方法元数据与文本结果格式化位于 `src/shared/web-distillery/`。

工作台的 URL、本地文件／文本、搜索与来源正文分别提交上述结构化方法。`composables/useDistilleryTask.ts` 持有窗口观察适配，Pinia 保存轻量进度与任务引用，`sessionStorage` 仅保存操作身份、任务 ID、停止意图和最后正文选择身份。切 Tab、页面停用及卸载只分离观察；返回或刷新后重连同一任务。接受回执尚未确认时，当前窗口保留固定命令并按原操作身份重试；刷新后通过任务目录找回已接受任务。

手动停止通过 `cancelAndDrain` 等待物理清理；停止回执尚未确认时保持停止态，刷新后继续确认同一任务。观察错误提供重新连接与确认后结束观察。正文选择按最新用户操作归属，旧抓取与来源任务乱序完成时保留新选择。完整结果由后台任务提供，窗口只在可见时应用，避免将大正文复制到响应式任务状态与会话引用中。人工配方编辑器继续持有独立视口，工作台执行使用后台隔离页面。详细施工和运行态验证见[整体方案第 102 节](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#102-网页工作台任务投影与窗口执行退出2026-11-09)。

### 全局设置体系

工具配置统一由 [`WebDistilleryConfig`](src/tools/web-distillery/types.ts:32) 定义，持久化到 `AppData/web-distillery/settings.json`：

- **Jina 专有**：`jina.apiKey`（Bearer Token）、`jina.engine`（default / readerlm-v2）、`jina.withGeneratedAlt`、`jina.targetSelector` / `waitForSelector` / `removeSelector`（对应 X-Target-Selector 等请求头）
- **网络偏好**：`network.timeout`（抓取超时）、`network.maxAutoScrolls` / `network.scrollDelay`（智能模式滚动策略）
- **默认行为**：`defaultMode`、`defaultFormat`、`defaultCleanMode`（纯净模式）
- **权威存储**：`src/backend/web-distillery/settings.ts` 通过直接 `distillerySettings.read/save` RPC 管理保存态，窗口通过 `config.ts` 持有版本化编辑投影。保存按预期版本校验并保留操作身份，丢失回执时可重试；首次写入备份旧文件原字节，保留未来字段。密钥随直接配置请求传输，跨窗口只广播失效通知。
- **编辑与执行**：Store 的 `updateConfig()` 使用 400ms 防抖提交，`resetConfig()` 保存默认值；执行入口每次通过 `readSavedDistilleryConfig()` 读取独立保存快照，编辑草稿保持在当前窗口。
- **界面状态**：「偏好设置」Tab 展示加载、保存及错误状态，提供重试保存和确认后重新加载；干净窗口自动读取其他窗口已保存的更改，有草稿或待确认保存时保留当前编辑。

---

## 引擎接入与执行入口

- `core/engines/catalog.ts` 集中声明引擎名称、输出格式、站点身份、选择器和浏览器能力，工作台与默认引擎设置从目录生成。
- 后台 `execution.ts` 固定已保存配置、解析默认参数、校验目标地址与格式，并组合本地与云端执行所有者。
- 后台 `local.ts` 承载原生 HTTP、受管浏览器渲染及本地内容解析；`cloud.ts` 适配 Jina／DeepSeek，Markdown 响应保存在正文中。
- `config.ts` 通过直接 RPC 读取后台保存态，窗口持有共享的版本化编辑投影；UI 的 Pinia Store 复用该投影，执行读取独立保存快照。
- Agent 字符串方法与窗口结构化方法在后台 `tool.ts` 注册，共用工具任务的接受回执、进度、终态结果和排空取消。
- 未提供的参数继承全局偏好，显式 `false` 保持原义。快速 HTTP 在页面需要渲染时只回退到本地浏览器；`allowBrowserFallback: false` 可关闭该行为。云端服务由用户显式选择。
- `FetchResult.quality` 为可空数值，云端缺少评分依据时使用 `null`，UI 隐去评分。交互式配方编辑继续作为独立工作区。

### 本地内容与剪贴板文本

蒸馏工作台工具栏提供「粘贴文本」，展开输入面板后可粘贴 HTML、Markdown 或纯文本，选择输入格式并执行处理。自动识别将 HTML 标签内容交给网页清洗流水线，其余内容按 Markdown 保留结构。文本处理与文件导入提交 `extractContentData`，继承保存态输出格式与清洗偏好，结果可预览、复制、导出和发送到聊天。当前窗口在 Pinia 保留最近一次本地输入；页面刷新后从后台终态结果的原始快照重处理。文件读取迟到时按页面活动代次丢弃。

本地来源使用 `file:///文件名`，保证文件名处于 URL 路径中，供转换器按扩展名识别 HTML、Markdown 与纯文本。

### DeepSeek Search / Fetch

- 纯协议位于 `src/llm-apis/adapters/deepseek/tool-protocol.ts`，负责端点、Unicode 参数校验、响应映射和可行动错误。`tools.ts` 保留窗口鉴权／网络适配，后台由 `execution/deepseekToolExecutor.ts` 接渠道任务作用域；两端共享 Search／Fetch 契约。
- `deepseek.profileId` 引用已启用的 DeepSeek LLM 渠道，复用 API 基础地址、自定义请求头、密钥仓库与网络偏好。空值表示自动选择，由渠道管理按列表顺序解析首个已启用的 DeepSeek 渠道，搜索页和设置界面展示当前自动选择结果；搜索和抓取共用该规则。显式绑定失效时提示重新选择，保留原绑定。原配置通过默认合并自动补齐该字段。
- 搜索页与偏好设置复用 `DeepSeekChannelConfig`，在当前页面选择渠道并通过弹窗新增或修改连接字段；保存复用 `useLlmProfiles.saveProfile()` 和渠道密钥仓库，合并最新渠道对象以保留模型及高级设置。取消编辑保持共享配置原值。接口地址预览与请求复用 `buildDeepSeekToolUrl()`。
- 工具请求等待 Key 状态加载，遵守启用、轮询及熔断状态。401 可按现有策略标记鉴权失败；账号级 429 与余额不足仅记录状态，保持 Key 可用性。每次用户操作对应一次请求，重试由调用方决定。
- 共享 `fetchWithTimeout` 使用 `requestKind: "tool"`，保持工具请求与模型诊断独立；`proxyBodyKind: "raw"` 保持查询及目标 URL 的 JSON 语义。
- DeepSeek Fetch 仅提供 Markdown。未指定输出格式时，优先采用引擎兼容的全局偏好，否则使用引擎首选格式；显式不支持的格式返回参数错误。
- `searchWeb()` 返回独立的结构化来源列表，保留标题、URL、短/长摘要、可选正文、站点和日期。网页搜索 Tab 支持选择来源、阅读摘要、打开原网页及提取正文。
- 来源选择提交 `fetchSourceData`；后台直接复用已附带正文，摘要结果通过 DeepSeek Fetch 获取正文后进入蒸馏工作台。搜索输入与来源选择由 Pinia 保留，搜索和来源读取各自提供停止及观察恢复。云端抓取结果使用 `quality: null`，HTML 快照仅由本地引擎提供。
- Search / Fetch 的官方限速均为账号级 5 QPS，分别计算。429 返回明确的稍后重试提示。接口按有效成功请求计费；工具与 UI 提示按次计费。

### 扩展方式

新抓取引擎需增加共享能力目录项、后台执行适配器与统一执行映射，复用统一结果、默认参数和错误模型。搜索能力使用查询输入和多来源结果类型，与单页抓取共享供应商连接配置；结果选中后可以交给抓取入口。

## 2. 目录结构

```
src/tools/web-distillery/
├── WebDistillery.vue           # 根组件，7 Tab 容器
├── web-distillery.presentation.ts # 窗口展示注册
├── task-state.ts               # 任务方法与轻量观察引用
├── config.ts                   # 后台偏好的版本化窗口投影
├── types.ts                    # 共享类型兼容导出
├── utils/
│   └── markdown.ts             # Markdown 轻量处理（链接剥离 / 标题提取）
│
├── core/                       # 核心引擎层
│   ├── engines/                # 共享能力目录兼容导出
│   ├── iframe-bridge.ts        # Iframe 生命周期 + 双向通信
│   ├── transformer.ts          # 共享管道的窗口默认装配
│   ├── recipe-store.ts         # 后台配方客户端
│   ├── action-runner.ts        # 动作序列执行器
│   ├── builtin-recipes.ts      # 内置配方库
│   └── stages/                 # 共享阶段的窗口兼容构造器
│       ├── preprocessor.ts     # 阶段1: HTML 解析
│       ├── metadata-scraper.ts # 阶段2: 元数据提取
│       ├── denoiser.ts         # 阶段3: 噪音过滤
│       ├── extractor.ts        # 阶段4: 主内容提取
│       ├── converter.ts        # 阶段5: 格式转换
│       └── postprocessor.ts    # 阶段6: 后处理组装
│
├── components/                 # UI 组件层
│   ├── distillery/             # 蒸馏工作台（快速/智能模式）
│   │   ├── DistilleryWorkbench.vue # Tab: 蒸馏工作台主容器
│   │   ├── BrowserToolbar.vue      # 工作台工具栏
│   │   ├── DistilleryTaskStatus.vue # 进度与观察恢复
│   │   └── PreviewPanel.vue        # 结果预览面板
│   │
│   ├── interactive/            # 交互模式专属组件
│   │   ├── InteractiveWorkbench.vue # 交互模式主布局
│   │   ├── InteractiveToolbar.vue   # 浏览器地址栏 + 工具按钮
│   │   ├── BrowserViewport.vue      # Iframe 挂载容器
│   │   ├── PageInfoBar.vue          # 页面标题+URL信息条
│   │   ├── ToolPanel.vue            # 右侧工具面板（三 Tab）
│   │   ├── RulesTab.vue             # 提取规则 Tab
│   │   ├── ActionsTab.vue           # 动作序列 Tab
│   │   ├── LivePreviewTab.vue       # 实时预览 Tab
│   │   ├── PickerStatusBar.vue      # 拾取器状态栏
│   │   ├── IdentityPanel.vue        # 身份卡片快捷切换
│   │   └── RecipeMetaDrawer.vue     # 配方保存抽屉
│   │
│   ├── settings/                # 全局设置
│   │   └── SettingsPanel.vue     # Tab: 偏好设置（Jina Key、默认行为、网络）
│   │
│   ├── cookie/                 # Cookie/身份管理
│   │   ├── CookieLab.vue           # Tab: 身份卡片管理主面板
│   │   └── CookieProfileCard.vue   # 单个身份卡片组件
│   │
│   ├── recipe/                 # 配方管理
│   │   └── RecipeManager.vue       # Tab: 站点配方管理
│   │
│   └── sniffer/                # API 嗅探
│       └── ApiSniffer.vue          # Tab: API 嗅探面板
│
├── composables/
│   ├── useDistilleryTask.ts    # 后台任务观察、恢复与显式停止
│   └── useLivePreview.ts       # 实时预览防抖逻辑
│
├── stores/
│   └── store.ts                # Pinia 全局状态
│
└── inject/
    └── selector-picker.js      # 可视化元素拾取器（按需注入）

src-tauri/src/web_distillery/
├── proxy.rs                    # Axum 本地代理服务器
└── inject/
    ├── bridge.js               # 双向通信桥（注入到被代理页）
    ├── api-sniffer.js          # API 嗅探器（拦截 XHR/fetch）
    └── anti-detection.js       # 反检测层（WebView 指纹伪装）
```

---

## 3. 架构分层图

公开工具链：`BackendToolRegistry → BackendToolRuntime → BackendDistilleryExecution → 原生 HTTP／受管浏览器／云端 → 独立正文解析`。

窗口工作台链：

```text
WebDistillery.vue / Pinia
    → useDistilleryTask（固定操作身份、接受回执、观察与显式停止）
    → backendToolsClient → BackendToolRuntime
    → BackendDistilleryExecution
    → HTTP / 受管浏览器 / 云端 → 共享正文提取 → 持久终态结果
```

人工编辑链：

```text
InteractiveWorkbench → iframeBridge → 窗口专属原生代理 → 被代理页面
                  ↘ Transformer / recipe-store / action-runner
```

后台隔离页面与人工编辑 iframe 分别管理生命周期；退出整个工具页面时只清理人工视口，后台已接受任务继续执行。

Linux Tauri 与安装态 Electron 已通过正式工作台任务验证动态提取、同来源请求头、页面权限隔离、配方跨文档导航、超时、刷新后取消与死循环脚本取消；原生页面与代理监听在任务完成前释放。Dev Control 窗口发现跳过隐藏受管页面，应用窗口身份核对保持启用。具体范围及实测见[整体方案第 196 节](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#196-e-linux-双宿主网页任务与受管窗口发现2026-11-12)。

---

## 4. 后端代理服务器

### 4.1 共享实现与宿主适配

本地引擎复用 Rust 的 `wreq` / `wreq-util` Chrome133 TLS/H2 指纹与 Axum 代理。`core.rs` 聚合抓取、网络、代理与加密模块；`commands.rs` 提供 Tauri 薄适配，Electron 经 `electron/web-distillery.ts` 调用 N-API 的 `WebDistilleryRuntime`。网络设置仅投影代理模式和地址，支持系统、直连、自定义代理及 loopback 绕过。

Electron 每个窗口/文档持有独立 runtime；同窗口代理控制按顺序执行，其他窗口独立运行。代理监听 `127.0.0.1:0`，前端通过 `distillery_get_proxy_origin` 获取 `http://<随机32位十六进制>.localhost:<端口>`。服务校验精确 Host，页面通过该私有来源加载。停止会取消在途代理请求、清理身份与来源状态并等待监听释放；刷新、渲染进程退出、关窗和应用退出释放对应 runtime。

### 后台任务请求配置

`DistilleryNativeOwner` 按会话固定保存态网络投影。受管浏览器通过 `startProxy({ url, headers })` 在原生代理启动前提交目标来源与请求头；此配置由 Bun 原生运行库直接接收，文档、同来源子资源及 API 共用，启动后保持固定，停止时清除。人工编辑窗口继续使用各自的代理与身份状态。

HTTP 与代理请求共享最多 10 跳的重定向发送器，期限覆盖整条跳转链。每次跳转校验 HTTP(S) 目标并按新目的地重新应用已固定的系统／直连／自定义代理投影及 loopback 绕过；跨来源时移除调用方请求头、Cookie 与鉴权字段。303 及 POST 的 301／302 转换为 GET 并清除正文相关头，307／308 保留方法和可重放正文。Host、代理鉴权、连接及消息分帧字段由传输层管理，输入端返回请求头错误。

### 4.2 路由

| 路由                                                                  | 职责                                        |
| --------------------------------------------------------------------- | ------------------------------------------- |
| `GET /proxy?url=...`                                                  | 获取 HTML、解码字符集、处理重定向并注入脚本 |
| `ANY /proxy-resource?url=...`                                         | 转发显式 CSS/JS/图片/API 资源请求           |
| `GET /__distillery/{bridge,sniffer,anti-detection,resource-proxy}.js` | 返回注入脚本                                |
| 其他路径                                                              | 按当前目标来源转发相对路径、表单及 API 请求 |

目标 URL 只接受 HTTP(S)，查询参数按传输层解码一次。响应读取上限为 32 MiB。响应移除阻止嵌入的安全头和已解码的长度/压缩头，远端 Set-Cookie 存入私有 Cookie Jar；本地响应带 `no-store` 和 `no-referrer`。转发 Referer/Origin 映射至目标站，跨来源资源与重定向使用来源绑定限制身份传播。

### 4.3 HTML 与身份注入

HTML 在 head 开始处注入目标路径 base、真实目标 URL、反检测/资源代理脚本，以及同步 LocalStorage 恢复脚本；body 末尾注入 bridge 与 API sniffer。注入兼容大小写标签，LocalStorage JSON 对 script 结束符安全编码。新页面先清理代理域的旧 LocalStorage，再恢复当前身份；跨来源主导航清理先前绑定身份。

配方绑定身份优先于 URL 激活身份，Cookie 和 LocalStorage 在首个目标请求与页面脚本运行前同步。加密沿用 `enc:` / `plain:` 及旧明文格式，Windows 使用 DPAPI，macOS/Linux 沿用系统凭证服务与 AES-GCM。

后台身份仓储的严格加密端口见 `src/backend/web-distillery/cookie-crypto.ts`：批次由受管独立进程执行，整批成功后返回，失败保留为领域错误。加密使用 `enc:` 格式；解密兼容旧密文、`plain:` 和旧明文。原生解密只读取已有密钥；macOS／Linux 的首次密钥创建持有用户级锁，服务错误与损坏密钥保留原状。单批最多 20,000 个值，8 个接受量与单进程执行，30 秒包含排队；取消与退出等待进程树清理。后台 `cookie-profiles.ts` 已接既有身份文件的实体／目录版本、原回执、保存前密文预检与首次精确备份；已有密文加密要求既有密钥，空历史身份允许首次初始化。两宿主提供 `distilleryCookies.list/get/match/matching/mutate/touch` 直接 RPC，无载荷通知用于刷新投影。窗口 `cookie-profile-store.ts` 负责命令与投影适配；CookieLab 保留独立草稿、打开时的实体版本与 LocalStorage，失败重试使用原命令，重新加载与另存由用户确认。`useCookieProfiles` 订阅失效并隔离读取代次；工作台抓取固定身份与保存命令，激活阶段使用保存回执，重试保持原目标状态。普通解密批次合并进行中的相同请求，独立取消作用域保持独立，见[整体方案第 99 节](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#99-cookie-窗口投影与身份文件交接2026-11-09)。

### 4.4 宿主命令

Linux 加密叶子调用 `secret-tool`，Debian 分发包声明 `libsecret-tools` 依赖；Electron 通过附加 FPM 依赖保留原有 Chromium 运行库声明。AppImage 和源码运行环境需准备该命令及可用的桌面 Secret Service，并在当前会话解锁凭证库。Windows DPAPI 与隔离 Linux 加密叶子的验证见[整体方案第 179 节](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#179-e-windows-跨卷权限与系统凭证交付2026-11-12)。Tauri 启动 Bun 时通过白名单传递 `XDG_RUNTIME_DIR` 与 `DBUS_SESSION_BUS_ADDRESS`，凭证子进程继续按自己的白名单继承当前桌面会话；Electron 沿宿主环境传递。Linux 双宿主已通过正式身份仓储 RPC 验证密文保存、刷新解密、篡改拒绝、Secret Service 停服／恢复及已有密钥缺失后的文件保留，见[整体方案第 193 节](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#193-e-linux-双宿主系统凭证会话与故障恢复2026-11-12)。

两个宿主提供相同的 11 个命令：快速抓取、启动/停止代理、查询端口/私有来源、设置/读取 Cookie、设置 LocalStorage、检测加密及批量加解密。历史调查的 9/9 为当时统计快照，当前命令表以 `electron/web-distillery.ts` 与 Tauri 适配器为准。

---

## 5. 注入脚本层

### 5.1 `anti-detection.js`

**必须最先执行**（同步注入在 `<head>` 打开后）。职责：

1. 隐藏 `window.chrome.webview`（WebView2 特征）和 `window.webkit.messageHandlers`（WKWebView 特征）
2. 将 `navigator.webdriver` 覆盖为 `false`（防 headless 检测）
3. 伪装 `window.chrome` 插件环境（部分反爬会检测 `chrome.runtime`）
4. 延迟隐藏 `__DISTILLERY_BRIDGE__` 等全局变量的可枚举性（`requestIdleCallback` + 500ms 延迟，避开 React Hydration 关键期）

### 5.2 `bridge.js`

在被代理页注入，建立 `window.__DISTILLERY_BRIDGE__` 对象。职责：

- 提供 `window.__DISTILLERY_BRIDGE__.send(payload)` 方法，通过 `window.parent.postMessage` 向父窗口（Tauri WebView）发送消息
- 接收来自父窗口的 `__distillery_eval` 消息，执行注入的 JS 脚本
- 每个 bridge.js 在服务器返回时注入随机 `nonce`，防止脚本重放

### 5.3 `api-sniffer.js`

拦截页面的 `XMLHttpRequest` 和 `fetch`，当检测到 JSON API 响应时，向父窗口发送 `api-discovered` 消息。

### 5.4 `selector-picker.js`

**按需加载**（非预注入）。在用户点击"🎯 拾取"按钮时，通过 [`iframeBridge.enablePicker()`](src/tools/web-distillery/core/iframe-bridge.ts:260) 动态注入。

职责：

- 给鼠标悬停的元素添加高亮边框
- 用户点击时生成 CSS 选择器并通过 bridge 发送 [`element-selected`](src/tools/web-distillery/core/iframe-bridge.ts:140) 消息
- 支持 `include` / `exclude` 两种模式，支持持久高亮同步

---

## 6. Iframe 通信桥 (`IframeBridge`)

[`IframeBridge`](src/tools/web-distillery/core/iframe-bridge.ts:15) 是前端核心单例，管理 Iframe 的完整生命周期。

### 6.1 消息类型

| 消息类型            | 方向        | 含义               |
| ------------------- | ----------- | ------------------ |
| `dom-extracted`     | Iframe → 父 | DOM 快照提取完成   |
| `dom-extract-error` | Iframe → 父 | DOM 提取失败       |
| `api-discovered`    | Iframe → 父 | 发现新 API 请求    |
| `cookies-extracted` | Iframe → 父 | Cookie 提取完成    |
| `element-selected`  | Iframe → 父 | 用户拾取了一个元素 |
| `element-hovered`   | Iframe → 父 | 鼠标悬停元素变化   |
| `picker-cancelled`  | Iframe → 父 | 用户取消拾取       |
| `__distillery_eval` | 父 → Iframe | 执行任意 JS 脚本   |

### 6.2 核心 API

```typescript
iframeBridge.init()                        // 启动代理服务器
iframeBridge.create({ url, container, hidden }) // 创建并加载 Iframe
iframeBridge.evalScript(script)            // 在 Iframe 中执行 JS
iframeBridge.extractDom(waitFor?, timeout?) // 触发 DOM 提取
iframeBridge.extractCurrentDom()           // 提取当前 DOM（不等待）
iframeBridge.waitForDomExtracted(ms)       // 等待 DOM 提取结果（Promise）
iframeBridge.enablePicker(options, cb)     // 启用可视化拾取器
iframeBridge.disablePicker()               // 关闭拾取器
iframeBridge.addHighlight(selector, mode)  // 添加持久高亮
iframeBridge.getCookies()                  // 触发 Cookie 提取
iframeBridge.setCookie(cookieStr)          // 注入 Cookie
iframeBridge.destroy()                     // 销毁 Iframe
iframeBridge.forceCleanup()               // 强制清理（含回调队列）
```

### 6.3 Iframe 沙箱策略

Iframe 设置了 `sandbox="allow-scripts allow-same-origin allow-forms allow-popups"`。

页面运行于独立的随机 loopback origin，应用主页面与代理页面保持跨来源隔离。`allow-same-origin` 供页面存储与注入脚本使用；接收消息同时校验 iframe 的 source 与 origin，父窗口向精确代理 origin 发送命令。Electron preload 仅向主 frame 暴露 IPC，子页面保持 sandbox 和 Node 隔离。DOM 快照使用 requestId 关联，超时/清理解绑回调；整个工具页面停用会销毁人工 iframe 和代理，晚到的提取/预览结果按当前请求代次丢弃；工具内部 Tab 切换保留人工视口。

---

## 7. 蒸馏管道 (Transformer Pipeline)

[`Transformer.transform()`](src/tools/web-distillery/core/transformer.ts:29) 编排 6 个阶段的清洗流程。每个阶段之间插入 `setTimeout(0)` 让出主线程，避免长时间阻塞 UI。

```
HTML 输入
   │
   ▼ 格式探测（RSS / 文件类型 → 走独立快速通道）
   │
   ▼ 阶段1: Preprocessor
   │   DOMParser 解析 HTML，提取 <script> 内容
   │
   ▼ 阶段2: MetadataScraper
   │   从 JSON-LD、OpenGraph、脚本变量中提取元数据
   │   支持 SiteRecipe.metadataScrapers 自定义规则
   │
   ▼ 阶段3: Denoiser
   │   移除广告、导航栏、侧边栏等噪音 DOM 节点
   │   遵守 recipe.protectedSelectors 白名单
   │
   ▼ 阶段4: Extractor
   │   程序化配方 → CSS 选择器 → 聚合页链接提取
   │   通用正文：Defuddle → Readability → body
   │
   ▼ 阶段5: Converter
   │   将 DOM 转换为目标格式：markdown / text / html / json
   │   保留段落边界，简单表格输出 Markdown，合并单元格保留 HTML
   │   cleanMode=true 时过滤 Markdown 及表格 HTML 中的链接、图片
   │
   ▼ 阶段6: Postprocessor
   │   空白清理、质量评分、组装 FetchResult
   │
   ▼ FetchResult 输出
```

### 特殊快速通道

- **RSS/Atom**：检测到 `<?xml` / `<rss` / `<feed` 开头时直接使用原生 `DOMParser` 解析，质量分强制为 `1.0`
- **文件类型 URL**（`.md`, `.json`, `.js` 等）：跳过 HTML 管道，直接按 MIME 类型包装输出

### 本地正文与文档结构

- 通用提取使用 `defuddle` 的浏览器入口，关闭异步站点抓取，复用已有获取到的 DOM。无有效正文或提取异常时，依次回退到 Readability 和原始 body。站点配方和聚合页规则保持更高优先级。
- 从 generator 元数据识别 LibreOffice、OpenOffice 和 Microsoft Office/Word 导出文档，对这些文档关闭 Defuddle 的 HTML 标准化，保留脚注锚点。标题为空时使用 `h1`，Office 文档还会从开头的大字号段落拼接分行标题。脚本元数据保留最高优先级。
- Markdown 转换保留段落与链接规则。含 `rowspan`、`colspan` 或嵌套表格的表格输出经 DOMPurify 白名单清理的 HTML，保留单元格顺序、合并关系和段落；简单表格继续输出 Markdown。命名脚注锚点以 HTML 锚点保留，预览渲染器需启用内联 HTML。
- 纯净模式在 Markdown 转换前移除 DOM 中的链接与图片，使 HTML 表格同步遵守该选项。

---

## 8. 配方系统 (Recipe System)

### 8.1 数据结构

```typescript
interface SiteRecipe {
  id: string;
  name: string;
  domain: string; // 精确域名匹配
  pathPattern?: string; // glob 通配符路径匹配
  contentPatterns?: string[]; // 正则，用于本地文件嗅探
  extractSelectors?: string[]; // 包含选择器
  excludeSelectors?: string[]; // 排除选择器
  actions?: ActionStep[]; // 自动化动作序列
  waitFor?: string; // 等待该 CSS 选择器出现后提取
  waitTimeout?: number; // 等待超时（ms）
  cookieProfile?: string; // 绑定的 Cookie 配置
  metadataScrapers?: MetadataScraperRule[]; // 自定义元数据提取规则
  protectedSelectors?: string[]; // 去噪阶段保护名单
  useCount: number; // 使用次数
  disabled?: boolean; // 禁用开关
}
```

### 8.2 动作步骤类型

```typescript
type ActionStep =
  | { type: "click"; selector: string }
  | { type: "scroll"; selector?: string; distance?: number; toBottom?: boolean }
  | { type: "wait"; value?: number; selector?: string; timeout?: number }
  | { type: "wait-idle"; timeout?: number }
  | { type: "remove"; selector: string }
  | { type: "input"; selector: string; value: string }
  | { type: "hover"; selector: string };
```

### 8.3 匹配优先级

`recipeStore.findBestMatch(url, content?)` 通过后台读取一次保存态快照，按以下优先级匹配：

1. `domain` + `pathPattern` 精确匹配
2. `domain` 域名匹配（忽略 path）
3. `contentPatterns` 正则内容嗅探（URL 规则未匹配且提供了正文时）
4. 无匹配 → 返回 `null`，使用 Defuddle 通用提取；无结果或异常时回退到 Readability

---

### 8.4 后台版本仓储与窗口编辑

- `src/backend/web-distillery/recipes.ts` 管理 `web-distillery/recipes.json`，提供 `distilleryRecipes.list/get/match/mutate` 直接 RPC。每条配方独立版本，保存与删除携带预期版本和操作身份；回执仅返回实体身份、接受版本及删除状态。
- 旧文件只读阶段保持原文；首次写入精确备份，缺少 ID 的旧配方获得稳定身份，随后固化到文件。顶层、配方附加字段及其他条目的原始数据继续保留。用户配方沿用域名与路径覆盖规则，内置配方可禁用并保留源定义。
- `RecipeData` 只承载声明式字段。内置程序化提取器由已知 ID 选择；窗口需要原有 Transformer 时在本地接回源函数。
- 匹配复用受管解析池，正则和 glob 在独立进程执行，排队与启动计入 30 秒总期限，工作进程完成输入校验并发出就绪帧后，规则执行限 2 秒；取消、超时与退出等待进程实际释放。匹配分支延迟初始化 DOM 依赖，结果对应接受时的配方快照。
- 窗口 `core/recipe-store.ts` 负责命令与投影适配。编辑器保存打开时的版本，失败保存保留原命令；重试成功后继续保留期间新增的草稿。重新加载需确认，已删除或冲突草稿可另存为独立配方。配方列表订阅失效通知并读取新投影，单个编辑草稿保持独立。

## 9. 状态管理

[`useWebDistilleryStore`](src/tools/web-distillery/stores/store.ts:60) 是工具的全局 Pinia Store。

### 关键状态分组

| 分组     | 字段                                                            | 说明              |
| -------- | --------------------------------------------------------------- | ----------------- |
| 基础     | `url`, `result`, `activeTab`, `localInput`                       | 窗口输入与结果投影 |
| 任务     | `taskSlots`, `resultOperationId`                              | 轻量观察与最后正文选择 |
| 搜索     | `search`                                                     | 查询与来源列表 |
| 交互模式 | `isLoading`                                                  | 人工视口加载状态 |
| 交互模式 | `pickerMode`, `pickerActionIndex`                               | 拾取器当前模式    |
| 交互模式 | `hoveredElement`                                                | 当前悬停元素信息  |
| 配方草稿 | `recipeDraft`, `isDraftDirty`                                   | 正在编辑的配方    |
| 实时预览 | `livePreviewContent`, `livePreviewQuality`, `cachedDomSnapshot` | 预览状态          |
| 发现数据 | `discoveredApis`                                                | API 嗅探结果      |
| WebView  | `isWebviewCreated`                                              | Iframe 是否已就绪 |

### 持久化

偏好设置由 Bun 仓储管理 `web-distillery/settings.json`；工作台 Store 引用窗口共享编辑投影，所有已接受保存通过版本校验与原子写入完成。站点配方已由 Bun 仓储管理；工作台保留独立编辑稿及待确认保存，Cookie 身份已接后台版本仓储，身份选择与执行均读取保存快照，详见[整体方案第 99 节](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#99-cookie-窗口投影与身份文件交接2026-11-09)。

---

## 10. 数据流图

### 10.1 URL 与本地内容

```text
用户输入 URL / 文件 / 粘贴文本
    → useDistilleryTask.run(fetchPageData / extractContentData)
    → tools.submit(operationId) → 持久接受回执
    → BackendDistilleryExecution 固定偏好、配方与身份
    → 原生 HTTP / 本地输入 → 独立正文解析
    → tools.waitForTask → 当前结果选择归属检查
    → store.setResult → UI 预览
```

快速 HTTP 按页面结果回退受管浏览器。窗口停用后分离 `waitForTask` 观察，后台操作继续执行；返回时使用同一回执恢复。

### 10.2 智能模式与浏览器回退

```text
后台已接受网页任务
    → local.fetchBrowser → 原生会话与固定身份
    → Electron / Tauri 受管隔离页面
    → 共享动作、等待、滚动与 DOM 捕获
    → 页面关闭与代理排空
    → 独立正文解析 → 持久终态结果
```

UI 的“停止”持久保存停止意图，通过 `cancelAndDrain` 等待执行资源回收。观察先收到取消终态时，仍等待控制回执确认后再开放后续操作。

### 10.3 交互模式通信流

```
InteractiveWorkbench
     │ handleLoadUrl()
     ▼
iframeBridge.create({ url, hidden: false, container: viewportRef })
     │         → iframe 可见，渲染在 BrowserViewport 内
     │
     ▼
[用户点击"🎯 拾取"]
RulesTab → iframeBridge.enablePicker()
     │    → 动态加载 selector-picker.js
     │    → evalScript("window.__distillerySelectorPicker.enable(...)")
     │
     ▼  [用户在 iframe 内点击元素]
selector-picker.js → window.__DISTILLERY_BRIDGE__.send({
                        type: "element-selected",
                        data: { selector, mode }
                     })
     │
     ▼
IframeBridge.handleMessage() → store.recipeDraft 更新
     │
     ▼
BrowserViewport watch(recipeDraft) → iframeBridge.addHighlight(selector, mode)
     │
     ▼
LivePreviewTab → useLivePreview → iframeBridge.extractCurrentDom()
             → transformer.transform() → 实时预览更新
```

---

## 11. UI 组件层

### 根组件 Tab 结构

[`WebDistillery.vue`](src/tools/web-distillery/WebDistillery.vue:49) 通过 Element Plus `el-tabs` 组织 7 个功能区：

| Tab name      | 组件                   | 功能                                        |
| ------------- | ---------------------- | ------------------------------------------- |
| `workbench`   | `DistilleryWorkbench`  | 本地／云端抓取与文本任务、结果预览、源码查看 |
| `search`      | `SearchWorkbench`      | 搜索来源、摘要预览与正文任务 |
| `interactive` | `InteractiveWorkbench` | 可视化配方编辑器                            |
| `recipes`     | `RecipeManager`        | 配方 CRUD、导入导出                         |
| `cookies`     | `CookieLab`            | Cookie 配置管理                             |
| `sniffer`     | `ApiSniffer`           | 已嗅探 API 列表                             |
| `settings`    | `SettingsPanel`        | 偏好设置（Jina、默认行为、网络）            |

### 交互工作台布局

```
InteractiveWorkbench
├── InteractiveToolbar          (地址栏、刷新、保存、Cookie、API 按钮)
├── .workbench-body
│   ├── .main-viewport-container
│   │   ├── PageInfoBar        (页面标题+URL信息条)
│   │   ├── BrowserViewport    (iframe 挂载点)
│   │   └── PickerStatusBar    (悬停元素实时信息)
│   └── ToolPanel              (右侧可调宽面板)
│       ├── IdentityPanel      (身份卡片快捷切换)
│       ├── RulesTab           (include/exclude 选择器管理)
│       ├── ActionsTab         (动作序列编排)
│       └── LivePreviewTab     (提取结果实时预览)
├── RecipeMetaDrawer            (保存配方元信息)
├── BaseDialog: CookieLab       (弹窗形式)
└── BaseDialog: ApiSniffer      (弹窗形式)
```

---

## 12. Agent 集成

`src/backend/web-distillery/tool.ts` 在 `BackendToolRegistry` 中暴露五个 `agentCallable: true` 的方法，窗口入口使用独立的展示注册：

| 方法           | 适用场景                                     | 关键参数                                                            |
| -------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| `fetchPage`    | 统一选择本地或云端引擎                       | `url`, `engine`, `format`, `cleanMode`, `allowBrowserFallback`      |
| `searchWeb`    | 搜索网页与带来源摘要                         | `query`, `count`, `needContent`, `originalQuestion`, `localization` |
| `quickFetch`   | 静态页、博客、API 文档                       | `url`, `format`, `cleanMode`                                        |
| `smartExtract` | SPA、动态内容、登录后页面                    | `url`, `waitFor`, `cleanMode`                                       |
| `jinaFetch`    | 公开文档、技术文章、学术资料（免浏览器开销） | `url`, `format`, `cleanMode`                                        |

抓取方法将结果通过 `src/shared/web-distillery/formatters.ts` 的 `formatFetchResult()` 格式化为 Markdown 字符串返回给 Agent。

`jinaFetch` 的请求通道：在 headers 中构建 Jina Reader 控制头（`X-Respond-With` / `X-Engine` / `X-Wait-For-Selector` 等，API Key 存在时附加 `Authorization: Bearer`），随后通过后台原生会话的原始 HTTP 叶子向 `https://r.jina.ai/{url}` 发起请求，避开前端 CORS 与 CSP 约束。未配置 Key 时走官方 20 RPM 免费限额。

Agent 布尔参数统一走共享归一化逻辑，`quickFetch` / `smartExtract` / `jinaFetch` 等入口不应各自实现字符串、数字和布尔值的分支解析。新增蒸馏模式或 recipe action 时，应补充参数归一化、拖拽交互和真实工具调用三类验证。

---
