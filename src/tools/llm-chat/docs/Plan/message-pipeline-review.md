# 桌面 Chat 消息链路排查记录

2026-12-29，Windows Tauri / WebView2。下文区分主窗、独立工具窗和单独分离的聊天区。各窗均可直接观察后台生成，分离组件跟随上游选中的会话和分支。

## 一条消息怎么走

| 环节 | 代码入口 | 排查时看什么 |
| --- | --- | --- |
| 发送与重试 | [sessionGenerationManager](../../stores/session/sessionGenerationManager.ts) → [GenerationSubmissionQueue](../../services/generationSubmissionQueue.ts) | 发送时确定会话、分支和草稿。保存编辑基线后，发送箱持久化命令。回执丢失时沿用原操作 ID，收到回执只清理匹配的草稿。 |
| 受理与排队 | [generation-runtime](../../../../backend/chat/generation-runtime.ts) → [generation-session-runtime](../../../../backend/chat/generation-session-runtime.ts) | 后台冻结执行绑定，按分支依赖调度。忙碌分支的待发送输入先留在生成记录中。回执、助手节点首次出现、模型首字是三个时间点。 |
| 请求组装 | [single-node-executor](../../../../backend/chat/execution/single-node-executor.ts) → [pipeline-runtime](../../../../backend/chat/pipeline-runtime.ts) | 会话路径、转写和世界书进入本轮作用域。运行时按已保存的启用项和顺序选择处理器，组装结束再核输入预算。排查错序应对照实际发出或预览的消息。[处理器详情](../architecture/context-pipeline.md) |
| 模型与工具 | [chat-orchestrator](../../../../backend/chat/execution/chat-orchestrator.ts) → [response-handler](../../../../backend/chat/execution/response-handler.ts) | 工具循环可产生多段助手回复。正文和思考按有序块写入，连续同块增量可合并，偏移按 UTF-16 计。VCP 的用量观察和界面分段分开控制。 |
| 落盘与重连 | [generation-journal](../../../../backend/chat/generation-journal.ts) → [backendGenerationObserver](../../services/backendGenerationObserver.ts) | 通知只带生成 ID。首次读取或游标失效时取完整输出，随后分页读事件。重叠文本核对后仅追加新尾部，缺口触发整份重读。 |
| 窗口显示与保存 | [backendGenerationManager](../../stores/session/backendGenerationManager.ts) → [runtimeSessionView](../../composables/storage/runtimeSessionView.ts) → [MessageContent](../../components/message/MessageContent.vue) | 活动输出覆盖窗口中的显示值，计算编辑基线时还原已保存值。终态以会话仓储为准。单段正文由各窗本地的回放流供给渲染器。 |

## 已复现并修复

旧版分离聊天区收到第二份快照后，消息树里的正文和字数已经增长，画面等了 5.5 秒仍停在首段，生成结束才补齐。原因是渲染器订阅的本地回放流只在首次挂载时填充。当时先改成直接渲染快照。本次撤掉整树广播，分离组件从后台日志持续填充本地回放流，中途打开、暂停续写和重开均已核对可见正文。

## 优化优先级

1. **分离窗口直接观察 Bun，已保存的消息按节点更新。** 3000 节点样本中编辑一条消息，分离窗返回量从 19,194,536 B 降到 4,675 B，主窗回执 4,898 B。两窗完成更新原为 4.56 秒，改为增量传输后单独运行用时 1.33 秒，复用已提交文档并精简草稿计算后用时 1.25 秒。后台仍按整份文档读写，分离窗按版本追赶时的请求排队和查询耗时值得分开测量。见[跨窗同步设计与实测](detached-chat-backend-sync.md)。
2. **发出一条消息会读几次后台。** 回执处理先 `attach(sessionId)` 列出该会话历次生成，再 `watch(id)`。发送箱返回后，提交方又无游标 `read(id)`，只用快照判断要不要等待。无游标读取会还原整份输出。可先复用已观察到的任务状态，缺失时再查询。手动排队需要及时返回，窗口重连仍需识别刚结束的任务。现有会话读取合并测试统计的是 `sessions.get`，无法回答生成读取次数。
3. **长工具循环每次刷新都遍历已有输出。** 观察器会把所有输出交给窗口，窗口再逐节点核对活动块和正文。可先统计单轮随工具步数增长的投影耗时。若耗时明显，普通增量只更新变化节点，首次读取、会话树替换和缺口恢复仍重放完整输出。
4. **已结束任务的窗口缓存。** 会话详情按容量淘汰，观察器的 `runs` 和管理器的 `snapshots`、`branchOf` 仍保留旧记录。长时间切换会话时可跟踪这几张表的大小。清理前要核对过程分组、分支归属和重连恢复仍需哪些记录。

以下为改造前的复制成本。隔离 WebView2 中用 Vue 响应式会话树，每个节点含 1000 个汉字，历史栈为空。对 `JSON.parse(JSON.stringify(detail))` 预热两次，取后七次中位数。

| 节点数 | JSON 大小（十进制 MB） | 单次复制 |
| ---: | ---: | ---: |
| 100 | 0.31 | 1.7 ms |
| 1000 | 3.14 | 13.9 ms |
| 3000 | 9.44 | 51.1 ms |

测量范围仅含复制。实际窗口还要传输、比较和渲染。其余三项来自代码走查，收益待测。

## 哪些测试能抓到什么

- [响应与窗口观察](../../services/__tests__/backendGenerationObserver.test.ts) 把真实响应处理器产出的事件交给窗口观察器，保留前缀并交错发送正文、思考和 emoji。这里模拟日志读取。[有序消息落盘](../../../../backend/chat/ordered-generation.test.ts) 和 [生成日志](../../../../backend/chat/generation-journal.test.ts) 另测 SQLite、游标及重启恢复。
- [VCP 分段](../../core/execution/__tests__/single-node-vcp.test.ts) 检查流式过程、最终节点内容和路径。旧断言要求关闭分段便移除回调，误伤仍需观察上游用量的请求。
- [跨窗同步](../../composables/chat/__tests__/useLlmChatSync.test.ts) 通过真实同步引擎核对草稿提升、重连与分支选择的窗口载荷。[会话读取](../../stores/session/__tests__/observedSessionReader.test.ts) 验证迟到读取、漏过的短任务和并行分支的正文。[原生脚本](../../../../../scripts/rich-text/chat-sync-native.ts) 用暂停的本机模型检查生成期间的可见正文，最后对照已保存内容。
- 临时故障注入曾将 UTF-16 偏移改为码点数、忽略分段开关，对应用例均按预期失败。本次另复现了两次扫描之间已完成的回复缺少任务归属，补查后通过。
