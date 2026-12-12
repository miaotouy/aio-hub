# 聊天框接收角色卡：先选用途，再导入

> 2026-12-12 · 桌面聊天框已支持酒馆与 AIO Hub 角色卡混合预检；使用向导可查看、解包和导入酒馆 PNG / JSON。

用户在任意智能体的聊天框里拖入角色卡，AIO 在本地读取原文件，先问用户想把它导入大厅，还是留在消息里当附件。这个选择发生在创建附件、写入资产库和检查模型视觉能力之前。即使附件已满，用户也能导入角色。

## 用户看到什么

混拖酒馆和 AIO Hub 角色卡时，聊天框只弹一次选择。标题固定为「检测到角色卡」，每行列出角色名、来源格式和文件名：

> **检测到角色卡**<br>
> Aster　SillyTavern V3 · PNG　Aster.PNG<br>
> Nora　AIO Hub · PNG　Nora.agent.png<br>
> 取消　**作为附件添加**　**导入智能体**

- **导入智能体**：打开现有的「导入智能体预检」，核对角色、模型和世界书选项。用户在预检窗口确认后才写入大厅。保留当前聊天、草稿和已有附件。
- **作为附件添加**：把原文件交回原有附件流程，照常处理数量限制、预览和占位符。这样用户可以先把卡发给向导讨论。PNG 使用带元数据的原始字节，预览图只负责显示。
- **取消、Esc 或关闭**：跳过本批角色卡。进入导入预检后再取消，同样结束本次导入。预检失败时沿用现有错误提示，交由用户重新选择用途。

**一批文件只问一次。** 选择对本批卡统一生效。普通文件按原顺序照常添加；选「作为附件添加」时，按最初的文件顺序合并后再算名额。例如只剩一个附件位，依次拖入一张卡和一张截图，选择导入时，截图仍能占用这个位置；关闭选择框也保留截图。

## 首期：把识别放在两条入库路径之前

| 输入入口                             | 源码预查结果                                                                                                                                                                                                                                                                                                                                                                                 | 接入位置                                                                                                                                                 |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 拖入本地路径、点击「选择附件」       | [MessageInput.vue](../../src/tools/llm-chat/components/message-input/MessageInput.vue) 的 `onPaths` 和 [messageInputStore.ts](../../src/tools/llm-chat/stores/messageInputStore.ts) 的 `selectAttachmentPaths` 通过 `addSelectedPaths` 调用 [useAttachmentManager.ts](../../src/tools/llm-chat/composables/features/useAttachmentManager.ts) 的 `addAttachments`，后者一开始就按剩余名额截断 | 两个主动添加入口先共用一次用途选择，剩余路径再交给 `addAttachments`。仅对实际新增的附件插入占位符                                                        |
| 粘贴文件、宿主以 `File[]` 交付的拖放 | [useFileInteraction.ts](../../src/composables/useFileInteraction.ts) 在 `convertFilesToAssets` 内创建临时资产并启动上传，等 `onAssets` 收到结果时已经晚了                                                                                                                                                                                                                                    | 在调用 `convertFilesToAssets` 前通过 `beforeAssetImport` 让聊天输入框筛选原始 `File[]`。用筛选后的列表计算粘贴提示，空列表直接结束。其他使用方保持原行为 |
| 侧栏拖入角色卡                       | [AgentsSidebar.vue](../../src/tools/llm-chat/components/sidebar/AgentsSidebar.vue) 已直接调用 `transferMenu.importFiles(files)`                                                                                                                                                                                                                                                              | 保留这个明确的导入入口，直接进入预检                                                                                                                     |

只对用户在聊天输入框主动添加的原始文件询问用途。Alt 拖入路径、粘贴纯文本路径或链接继续插入文字。[路径转附件](../../src/tools/llm-chat/composables/input/useChatInputManager.ts)、历史消息编辑、已有资产引用和其他工具发来的附件保持各自的操作语义。避免在底层资产管理器统一弹窗。

### 识别和导入预检分开做

1. **识别来源。** [聊天文件分流](../../src/tools/llm-chat/services/chatCharacterCards.ts) 与[大厅预检](../../src/tools/agent-manager/services/agentImportService.ts) 共用[配置读取](../../src/tools/agent-manager/services/readAgentFile.ts)。识别酒馆和 AIO Hub 的 PNG、JSON，以及 AIO Hub 默认命名的 `.agent.yaml`、`.agent.yml` 和单配置 `.agent.zip`。混合批次逐个标注来源，单张 PNG 同时含 AIO 包和酒馆数据时按 AIO 读取一次。缺少卡片数据的截图、普通 JSON、无法确认的内容和多配置归档沿用附件流程。
2. **选择用途。** [角色卡选择框](../../src/tools/llm-chat/components/message-input/CharacterCardIntake.vue) 保留原始批次与普通文件列表。识别时只读配置，用户选择导入后再提取包内素材和世界书。后缀匹配忽略大小写；剪贴板文件缺少扩展名时按 MIME 补充导入文件名。
3. **复用大厅预检。** 聊天框与[大厅菜单](../../src/tools/agent-manager/components/management/AgentTransferMenu.vue) 通过 [useAgentImport](../../src/tools/agent-manager/composables/useAgentImport.ts) 各自持有预检结果，复用 [ImportAgentDialog.vue](../../src/tools/agent-manager/components/management/ImportAgentDialog.vue) 和[后台导入任务](../../src/backend/agents/imports.ts)。预检逐项显示实际来源和文件名。

在隔离的 Electron 开发窗口中走查了混合拖放、粘贴、取消、按 Esc、打开预检和作为附件添加。测试 PNG 入库后与源文件逐字节相同。

## 第二阶段：让向导处理酒馆角色卡

[使用向导](../../src/config/agent-presets/agent-config-wizard.ts) 3.1.0 接入[查看和导入角色卡](../../src/backend/agents/character-card.ts)，3.2.0 新增解包。预设改动随新建向导生效。已有向导可在智能体大厅工具设置中启用对应方法。

- **来源三选一。** `asset_id` 读取本轮聊天可见的原始 PNG / JSON 资产。[聊天上下文](../../src/backend/chat/image-references.ts) 为资产库中的 JSON 附件也提供引用。`source_path` 使用现有文件权限读取绝对路径。`url` 通过宿主网络读取 HTTP(S) 文件直链，下载前单独请求授权，遇到重定向提示提供最终地址。单张卡上限 32 MiB，本地文件还受文件工具设置约束。
- **先看内容。** `inspect_character_card` 默认返回角色名、格式、头像状态及预设消息、开场白、世界书条目和正则数量。按 `section` 查看描述、开场白、世界书或正则，每次最多 4000 个字符，可用 `next_offset` 续读。附件仍按聊天原有规则处理；正文提取与工具返回的摘要各自独立。
- **直接导入。** `import_character_card` 可指定新名称、跳过世界书或正则，沿用向导的模型。默认向导会请用户核对摘要；若为该智能体开启「全部通过」，下载与导入均沿用该审批设置。确认后用同一次读取的内容调用[大厅的导入流程](../../src/backend/agents/imports.ts)，保存头像、预设消息、开场白、正则和世界书，只新建角色。查看与导入是两次独立操作，直链会重新请求下载授权。
- **格式归属。** 两个入口共享[格式判断](../../src/shared/agents/card-format.ts)、[PNG 元数据读取](../../src/shared/agents/png-metadata.ts)及[酒馆转换](../../src/shared/agents/tavern-card.ts)。AIO Hub 包和双格式 PNG 交给大厅预检，保留原有的素材、配置与模型选择流程。

隔离 Electron 实例验证了直链下载授权、酒馆摘要、双格式转大厅及本地目录权限。后台集成用例在临时库中核对了向导工具范围、授权与拒绝、头像原始字节、世界书触发词和角色保存结果。

## 第三阶段：按需解包

`unpack_character_card` 复用查看时的来源和格式判断。用户要保留资料、跨条目搜索或对照多处设定时，向导在[当前会话工作区](chat-session-workspace.md)新建 `card-*` 目录。默认先展示角色名、来源、保存位置和文件清单，请用户确认。取消时保留原文件，已解包的目录可在后续对话中继续使用。

- 固定文件包括 `summary.json`、`description.txt`、`presets.json`、`greetings.json`。有世界书或正则时另写 `worldbook.json`、`regex.json`。描述和内嵌世界书取自原卡，预设、开场白和正则采用大厅转换后的内容。
- [正文搜索](../../src/backend/file-operator/search-content.ts)跳过超过 2 MiB 的单个文件。较大的部分按行优先分成有序的 `.001.txt`、`.002.txt` 等片段，长行按 UTF-8 字符边界切开，顺序拼接可还原正文。文件工具的路径与大小规则继续生效。
- 工具回执只含摘要、目录和文件名。向导用 `search_content` 查关键词，再用 `read_file` 读命中行附近的内容。后台集成用例用超过 2 MiB 的世界书走通了解包、搜索、按行读取。
- 解包资料用于查看。确认导入仍从原始附件、路径或链接读取角色卡。

## 后续候选

附件预览标记和重新进入预检、发布详情页或网盘分享解析、目录批量迁移、独立世界书与预设识别，以及按用户要求改卡。
