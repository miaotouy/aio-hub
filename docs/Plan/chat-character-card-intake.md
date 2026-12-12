# 聊天框接收角色卡：先选用途，再导入

> 2026-12-12 · 首期已实现：桌面聊天输入框识别酒馆与 AIO Hub 角色卡，复用智能体大厅预检。向导工具留待后续。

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

在隔离的 Electron 开发窗口中走查了混合拖放、粘贴、取消、按 Esc、打开预检和作为附件添加。测试 PNG 入库后与源文件逐字节相同。向导读取路径、下载链接与改卡能力仍在后续范围内。

## 后续：向导按用户意图处理角色卡

- **已添加的附件**：附件预览可标记「酒馆角色卡」，提供重新进入预检的操作。[聊天上下文](../../src/backend/chat/image-references.ts) 已提供图片 `asset_id`，[智能体管理工具](../../src/backend/agents/agent-tool.ts) 已有当前聊天媒体引用校验和本地文件读取入口。向导可据此读取卡片摘要，按需查看开场白、世界书或正则。JSON 附件另行核对引用范围，现有媒体引用只覆盖图片、音频和视频。
- **用户发来的路径或链接**：收到明确请求后，按文件权限读取本地路径，或获取 PNG / JSON 直链的原始内容，再走相同的识别与导入流程。发布详情页、网盘分享和目录批量迁移另排。
- **向导工具**：候选方法为 `inspect_character_card` 和 `import_character_card`。前者只读，后者展示导入摘要并由用户确认。角色设定和世界书作为待处理数据，由程序转换，模型只需选择来源、解释内容和协助决定导入选项。

世界书和酒馆预设的独立文件识别按后续需求安排。
