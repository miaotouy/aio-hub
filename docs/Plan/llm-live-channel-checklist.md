# LLM 真实渠道待测清单

日期：2026-11-18。先用专用渠道发现可用模型，再按实际能力选模型；同一能力复用一次小样本，保留消费者独有的输入和结果检查。外发材料限本次生成的短句、图片、音频和示例 diff。

| 顺序 | 入口与使用场景 | 实测判据 |
| --- | --- | --- |
| 1 | 渠道设置：模型发现、协议与模型绑定 | 后台 `models` 成功，取回可绑定的模型 ID；核对模型清单和实际请求分别能证明什么 |
| 2 | LLM 聊天、Inspector、虚拟渠道 | 文本回复与标记一致；流式收到分段，首段后取消有终态；诊断与归因可读，备用成员能接续 |
| 3 | 翻译器、Git 提交助手、Git 分析、Recall 标签 | 检查短句译文、示例 diff 的提交说明、版本摘要和可解析的标签数组 |
| 4 | Agent、子 Agent、工具调用与结构化决策 | 使用无副作用的合成工具，核对参数、回传和第二轮结果；单独核对 decision 绑定 |
| 5 | 视觉聊天、智能 OCR、字幕 OCR 的模型路径 | 识别合成图中的已知字符；区分模型识图与各工具的采集/后处理 |
| 6 | Embedding Playground、知识库与检索、Recall | 两条合成文本返回有限值且等维的向量；有重排模型时核对候选索引和排序 |
| 7 | 转写、媒体生成 | 转写短音频；图像、语音、视频、音乐按模型和路由分别检查返回媒体或异步任务终态 |
| 8 | Windows 桌面与移动端 | 在隔离桌面实例走查可运行的业务入口。移动端模型探测和聊天单列，有设备再做端到端验证 |

定位入口：`packages/llm-core/src/types/routing.ts` 列出九类模型操作；`src/background-runtime/channel-task-protocol.ts` 定义桌面任务；`src/llm-apis/` 负责请求装配。桌面业务见 `src/tools/`、`src/backend/`；移动端入口在 `mobile/src/tools/llm-api/` 和 `llm-chat/`。此前的后台协议验收见 [渠道后台运行时迁移待办](llm-channel-backend-runtime-plan.md)。本轮分别记录真实业务入口、后台任务以及未覆盖项，避免用一个聊天成功推断其他功能。

## 实测记录

2026-11-18，Windows 独立 Electron、Tauri / WebView2 实例；Android 使用本轮重新构建的 x86_64 Debug APK、API 36 只读 AVD，通过 `adb reverse` 访问同一服务。桌面验证既有可见会话，也有从窗口直接执行的业务模块；表中列出了具体入口。短输入均为测试样例。

| 入口 | 结果与判据 |
| --- | --- |
| 渠道设置、模型发现 | 首次返回 16 个模型，追加 Gemini Embedding 后刷新得到 19 个。OpenAI Chat Completions 实际流式返回 `AIO42`（5 次正文回调）；设置页显式 Responses、Anthropic Messages 和 Gemini GenerateContent 探测均取得可读正文。 |
| 聊天、Agent | Electron 聊天页面经 `sendMessage` 发起一轮，助手节点为 `complete`，页面可见 `MINTLEAF`。在隔离实例用 `sub-agent.ask` 前台派发纯文本测试，工具任务完成并返回 `CEDAR34`。 |
| 工具、Inspector、取消、回退 | `deepseek-flash` 流式返回 `sample_lookup(code=ABC)`；回传固定值后，第二轮答复为 `JUNIPER-73`。Inspector 收到请求、分块、响应和取消事件；检查的事件中没有测试密钥。另一轮在收到正文后取消，调用方收到 `AbortError`。虚拟渠道先命中离线成员，再经实际成员返回 `FIR23`，归因保留两次尝试。 |
| 翻译、Git、Recall 标签 | 翻译引擎流式返回“蓝猫在睡觉。”；Git 提交助手的提示构造与结果清理保留了红改蓝的事实，样本输出为英文，未满足指定的中文偏好。Git 分析生成的更新说明定位到重复导出。Recall 在 200 token 的 Agnes 样本中收到空正文；切换 `deepseek-flash` 并给 1000 token 后，业务解析出两个带权重的相关标签。模型与预算同时变化，此处未归因到某一因素。 |
| OCR 与图片转写 | Smart OCR 引擎从 Canvas 读出 `MAPLE 37`。Tauri 通过资产管理导入另一张 PNG，图片转写引擎以二进制读取，修复后台交接后返回 `BIRCH 54`。字幕工具共用 Smart OCR；屏幕选区和字幕时间轴本轮未走查。 |
| 图片与视频生成 | Electron 单图调用得到一个图片 URL；Tauri 媒体生成器用 `agnes-image-2.0-flash` 完成生成、下载与入库，任务关联一个结果资产。`agnes-video-2.5` 创建即返回 HTTP 400，照应用字段直连同一上游也得到 `plugin usage enum is not an allowed value`；`agnes-video-v2.0` 在媒体生成器中同样进入错误终态。尚无可供验证轮询和视频回放的任务。 |
| Android | 在新会话的实际输入框提交短句并点击发送，WebView 渲染 `ORANGE82`；从 `gemini-embedding-2` 的模型菜单进入检查页，显示成功 1、失败 0。完成后清理测试应用数据与端口映射，关闭本次模拟器。 |

### Embedding：从接口到检索

| 样本 | 实际结果 |
| --- | --- |
| `gemini-embedding-001`、`gemini-embedding-2`、`gemini-embedding-2-preview` | 每个模型分别提交两条不同文本，均返回索引 0、1，各为 3072 维，全部为有限数值，两条向量有差异。 |
| Embedding Playground | 使用 `001` 对三条文本实算：`little dog` 与 `small puppy` 的余弦相似度 0.802，与 `income tax` 为 0.554。工具接收三条结果。 |
| Recall、知识库 | `gemini-embedding-2` 经 Recall 批处理返回两条 3072 维向量。Electron 和 Tauri 各自新建资料库，写入两份文档，均成功索引 2/2 个分块。以浇灌番茄为查询，实际策略为 `semantic`，园艺条目排在导出发票之前。 |
| 早先声明 `embeddings` 的聊天模型 | 显式探测 `deepseek-flash`、`deepseek-v4.1-flash` 返回 400，`glm-5.3`、`glm-5.3-flash` 返回 502。`deepseek-flash` 用同一渠道直连复核也返回 400。遇到此情况可直接绑定上表已验证的 Gemini 向量模型。 |

### 本轮修复

- **模型检查**：Gemini 协议下，`glm-5.3-flash` 两次检查未通过。Inspector 看到上游返回 HTTP 200、`MAX_TOKENS` 和空 `parts`，检查页却提示检查渠道配置。聊天探测现在请求简短的 `OK`，对已标记推理能力的模型将输出上限从 16 调到 256。相同模型和端点复测返回 `STOP`、可见 `OK`，通过语义检查。普通模型维持原上限。
- **桌面二进制附件**：窗口发送 `ArrayBuffer` 图片时，后台任务在 JSON 交接中丢失字节；此前 OCR 用已编码字符串可以成功，资产转写却失败。交接前编码消息里的内联媒体，包括工具回传中的媒体；单测覆盖完整缓冲区和带偏移的字节视图，实测见上表。
- **Android 构建**：移动聊天渲染器仍从迁移前位置导入 AST 类型，共享渠道凭证存储中的桌面别名又被 Vite 解析到移动目录。修正导入后，移动类型检查、Vite 构建与 Debug APK 打包通过；安装该 APK 后完成了上表两项移动验证。

### 复测条件与范围

- 该渠道尚未提供可识别的 Rerank、专用 decision、音频转写（STT）、TTS 或音乐模型。获得对应模型及端点后再各跑一个样本；视频需先确认该中转服务接受的创建参数。文本工具调用与 JSON 标签通过，不能据此勾选专用决策或重排。
- 网页蒸馏的 DeepSeek Fetch/Search 需要绑定 DeepSeek 类型渠道；普通聊天协议和同名模型无法替代该服务。知识库“证据摘要”由本地命中片段生成，外部模型通路已在向量化和语义检索两步验证。
- 二进制修复的真实输入样本是图片；音频、文档等共用交接有代码覆盖，专用转写、视频与音乐的上游成功终态仍待对应渠道。Android 结果仅覆盖上述模拟器，iOS 与其他桌面系统没有在本轮执行。
