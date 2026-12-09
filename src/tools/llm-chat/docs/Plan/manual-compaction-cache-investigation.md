# 手动压缩缓存与工具变更调查

日期：2026-12-09。范围：手动与内部摘要的请求组装、原生压缩结果提交、供应商工具变更规则。供应商命中率仍需实际 Usage 验证。

## 已确认的代码问题与修改

原手动入口没有生成中请求的材料快照，始终按摘要用途重建，动态环境与尾部注入也被移除。共用摘要入口另会清除思考设置、切换 `toolChoice: none`，结果合同可能引入新的输出 schema。消息正文看起来相同，完整请求前缀仍可能变化。

新增 `contextCompression.cacheOptimization`，界面为“优先复用对话缓存”，默认开启。同渠道同模型、结构化模板的整理优先复用冻结材料及请求参数，保留工具定义与顺序；末尾追加交接要求。已声明原生 `context_compact` 时仅接收一次该函数的 `handoff`。业务调用、混批、截断、空结果和取消继续走既有失败处理。

后台内存只保留最近四个会话材料；版本匹配后复用，补齐新完成的历史。缺少材料或已被编辑时沿既有管线重建。既有选区、保护区、保存与取消契约保持。跨重启恢复、供应商缓存资源创建、工具协议迁移和新的回退机制另行安排。

## 各家规则与当前策略

| 服务                     | 公开规则                                                                                                                                                  | AIO 本次策略                                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OpenAI                   | Prompt caching 要求前缀精确匹配，工具也需一致。Structured output schema 可作为前缀的一部分。官方建议保持完整工具定义，用 `allowed_tools` 限制可调用子集。 | 保留定义、顺序及已有输出格式；复用现有压缩函数。普通工具数组删减会损失其后的复用机会。`allowed_tools` 尚需扩展协议适配，本次沿原工具选择设置接收结果。 |
| Claude 普通工具          | 缓存顺序为 tools → system → messages；变更定义影响后续层，变更 `tool_choice` 影响消息层，思考设置也会影响消息缓存。                                       | 保留普通工具数组与选择策略，继续沿原思考设置；摘要输出额度不足时允许调整预算。                                                                         |
| Claude inline tools beta | 新工具声明或关闭操作可作为追加的消息块，避免改写开头的工具数组；deferred tools 也有独立装配规则。                                                         | 当前适配器使用普通工具数组，尚未支持 inline tool blocks。需专项协议接入后才能应用该能力；直接删除 `tools` 中的方法无法获得同样效果。                   |
| Gemini / Vertex          | 隐式缓存依赖共同前缀；显式缓存把内容、system instruction、tools 和 tool config 绑定为缓存资源，使用时的配置受资源约束。                                   | 保留工具与配置；缓存优先摘要避免额外生成输出 schema。当前功能复用请求材料，未新增显式缓存资源生命周期。工具变更后的隐式缓存精确边界未获得保证。        |
| DeepSeek                 | 磁盘缓存按重复输入前缀复用，命中是尽力而为；可由 `prompt_cache_hit_tokens` 观察。官方没有承诺工具任意变化仍保留消息缓存。                                 | 保留工具与原请求结构，避免切换摘要模式造成额外前缀变化。                                                                                               |
| 通义 Qwen / 百炼         | 官方列出命中条件：同模型、工具相同、请求前缀相同等；`tools` 不同会导致匹配失败。                                                                          | 保留工具定义。                                                                                                                                         |
| Kimi / Moonshot          | 官方自动缓存服务通过输入前缀复用；未找到能支持“只保留压缩工具仍命中整段历史”的明确契约。                                                                  | 沿通用保留策略。兼容 OpenAI 格式不等于拥有 OpenAI 的同一缓存实现。                                                                                     |
| GLM / 智谱及其他兼容服务 | 本次未找到明确覆盖工具变更与缓存分层的官方契约。                                                                                                          | 沿通用保留策略；依据实际渠道 Usage 再判断。                                                                                                            |

工具定义可见与工具执行分开处理：缓存优先摘要保持模型输入，结果处理器只接受交接，摘要请求不进入业务工具调度。由此避免靠删工具或切换 `tool_choice` 限制输出而破坏前缀。

## VCP 的实际边界

只读核对本机 VCP 源码 `modules/chatCompletionHandler.js`：`consumeVcpToolUseForbiddenPlaceholder()` 扫描开头连续 system 消息并删除标记，随后才进入消息预处理和上游请求。因此继续发送 `[[VCPToolUse=Forbidden]]` 关闭服务端执行，但不能把该客户端标记认定为上游必然失效点。

VCP 仍会重跑预处理；RAG 结果、动态路由、托管原生工具注入和协议转换都可能改变上游输入。客户端记录的缓存材料覆盖 AIO 实际持有的内容，托管循环内部的完整 provider 原生交换仍受原材料协议限制。未经真实上游 Usage 对照，不宣称 VCP 已命中。

## 官方资料

- [OpenAI Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)
- [OpenAI Function calling / Allowed tools](https://developers.openai.com/api/docs/guides/function-calling)
- [Claude Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [Claude Mid-conversation system messages and tool changes](https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages)
- [Claude Tool use with prompt caching](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching)
- [Gemini Context caching](https://ai.google.dev/gemini-api/docs/caching)
- [Gemini CachedContent API](https://ai.google.dev/api/caching)
- [DeepSeek Context caching](https://api-docs.deepseek.com/guides/kv_cache)
- [百炼上下文缓存](https://help.aliyun.com/zh/model-studio/context-cache)
- [Moonshot Context caching](https://platform.moonshot.cn/docs/guide/automatic-context-caching)

## 验证依据

已通过 67 个摘要材料、压缩运行与后台维护用例，30 个结果合同与流式结果用例，以及 9 个相关真实后台链路用例（包含先回复再手动压缩的完整链路）。类型检查、Vite 构建通过；真实 Electron 中已检查开关默认开启、关闭交互和面板布局。实际供应商计费与命中率尚未进行付费请求验证。
