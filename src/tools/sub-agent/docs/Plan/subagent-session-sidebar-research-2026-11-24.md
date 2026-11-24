# 子会话在主会话下折叠：桌面会话导航方案

2026-11-24 · 已实施，默认在右栏阅读。范围为桌面 LLM 对话的左侧会话导航。与[子会话交互改进方案](./subagent-interaction-redesign-2026-11-19.md)互补：左栏负责找到子会话，阅读、续聊和审批继续由右栏子会话标签承担，任务中心继续使用。

## 参照：deepseek-harness 把三件事分开

- 找主会话：全局 Sessions 侧栏的所属会话行能提示子智能体正在工作。可对照 `apps/web/tests/sidebar-subagent-activity.e2e.ts` 中的 `ownerRow`。
- 找子会话：当前会话的 Session panel 有独立的子智能体目录。`packages/client/ui-subagent/src/client/SubagentsSection.tsx` 将运行中条目排前，大列表先显示五项；`SubagentCatalog.tsx` 中的展开按钮只控制后代，打开子会话和在侧边查看各有入口。全局侧栏内联树是给 AIO Hub 的适配建议。
- 找回上下文：进入子会话后，顶栏可沿父子路径返回或切换；主聊天里的创建摘要用任务描述辨识派发，参数和回执按需展开。可对照 `snapshots/web/subagent-conversation/nested.expected.md` 和 `apps/web/tests/snapshots/subagent-summary/lifecycle.expected.md`。

## 交互

### 点击走向

点左栏的子会话行时，主区切到它的根主会话，再通过 `useChatPanelActions` 在右栏打开或激活该子会话标签，定位最新任务。嵌套子会话同样由根主会话承载，右栏定位到被点的那一层，与任务中心“在聊天中查看”的定位规则一致。

这样主聊天的当前 Agent、草稿和阅读位置都按根主会话处理；子会话的输入只经右栏标签进入 `SubAgentRuntime` 的同一子对话队列，不会从主输入框绕过 `serial(conversationId)` 和任务记录。

- 自动切换智能体：设置开启时按根主会话的 `displayAgentId` 切换。当前 `SessionsSidebar.vue` 的 `handleSessionClick` 会按被点会话切换，子会话行需要改用根主会话。
- 选中态：根主会话行保持主选中，右栏当前激活的子会话行显示次级选中态。
- 点箭头只展开或收起，不切换会话。派发时更新数量与状态提示，保持当前折叠与滚动位置。
- 需要在主区看完整消息树时，用行菜单或右栏更多菜单的“打开完整会话”。主区顶部显示子会话标识和“返回父会话”，输入能力沿 11-19 方案分阶段开放，第一阶段只读。
- 父会话已删除或缺少归属的子会话作为顶层行显示。点击在主区打开，顶部注明父会话不可用。

### 行内容

带子会话的主会话行单独放展开按钮和子会话数量，有活动时补充运行数和待审批数。展开后子行使用 `SessionItem.vue` 已有的 `compact` 样式，标题按下节规则取，Agent 名或模型显示名为辅助信息。子会话再次接受任务仍占一行；若它派出下一级，则在该行继续展开。

### 标题

`ChatSessionIndex` 不记录是否手动改过名。以创建时的默认标题为基准，Agent 改名后，旧子会话仍用同一基准判断标题：

1. 新建子会话：`runtime.ts` 的 `childSession()` 用首条任务描述生成默认名（取首行，截断到约 40 字）。批量管理、收藏夹、搜索结果和右栏标签都直接得到可辨识的标题。
2. 导航关系中保存创建时的 `defaultName`。侧栏显示时，`session.name` 等于 `defaultName` 用任务标题，否则显示 `session.name`。
3. 旧数据回填 `defaultName` 时，用首条任务记录里 `snapshot.targetAgent.actorDisplayName` 拼出当时的 `子智能体：xxx`，之后 Agent 改名不影响判定。

### 排序、筛选与计数

- 顶层保持现有排序。子会话活动不改变父会话位置，父会话 `updatedAt` 只随它自身的写入变化（例如结果投递的 `system_event`）。
- 同一父会话下，运行中的子会话在前，其余按最近活动倒序。超过 5 项时只显示前 5 项和一行“还有 N 项”。
- 搜索和筛选（智能体、时间、收藏）对每一行单独判定。命中的子会话带出父路径；仅作为路径出现的祖先弱化显示，不计入命中数。退出搜索或清除筛选后恢复之前的展开态。
- 顶部计数 `displaySessions.length / sessions.length` 改为分子分母都按顶层行计算（主会话和无归属子会话）。未筛选时两数相等，避免折叠后看起来像开了筛选。
- 视觉缩进最多两级，更深层沿用第二级缩进并显示层级标记。组装树时记录已访问节点，遇到环按无归属处理。

### 管理操作

- 收藏、重命名、删除只作用于单行，不级联。删除父会话后子会话按无归属显示。
- 清理空会话跳过所有带子对话绑定的会话。子会话在 `journal.accept()` 创建后、`generations.submit()` 写入首条消息前 `messageCount` 为 0，提交失败的子会话也会停在 0 条，它们仍被任务记录引用。`sessionLifecycleManager.ts` 的 `clearEmptySessions` 目前只排除 volatile 会话，需要读取导航关系判断。
- 批量管理增加“全部 / 主会话 / 子会话”筛选，子会话行显示所属父会话名。

## 数据与实现切口

1. `src/backend/sub-agents/runtime.ts` 创建普通会话，任务记录保存 `parentSessionId`、`childSessionId`、可选 `parentTaskId` 和派发正文。`src/shared/chat/session.ts` 的 `ChatSessionIndex` 没有父子字段，名称前缀不能作为关系依据。用户直接发起、没有调用方生成的派发 `parentSessionId` 为 `null`，按无归属处理。
2. `ChatSidePaneStartPage.vue` 的数据来自前台任务投影。`sub-agent-task-projection.ts` 首次只取工作集和最近 50 条历史，之后由 `loadMore()` 按页补齐。左栏若用它组树，旧子会话会先显示在顶层、加载历史后再移入父会话下，因此归属改由后台提供。
3. 归属存进 `sub_agent_conversations`。这张表每个子会话一行，与 `sessions` 同在 `llm-chat/session-repository.sqlite`。`SubAgentConversation` 增加首次派发确定的 `parentSessionId`、`parentTaskId`、`title`、`defaultName`，在 `accept()` 的同一事务写入，续派不修改。
   - 旧数据启动时一次性回填：每个 `conversationId` 取 `MIN(rowid)` 的任务记录。标题用 `substr(json_extract(body_json,'$.message'),1,N)` 在 SQL 内截取，避免整行解析最长 200,000 字符的 `message`。legacy 记录没有 `message`，标题回退为会话名。
   - `archive.ts` 的 `readConversation()` 只接受现有五个字段，扩展时同步更新备份读写与校验，新字段按可选处理以兼容旧备份。
4. `SessionRepository.list()` 在同一事务中读出导航关系，随 `ChatSessionIndex.subAgent` 返回。派发事务提交后，Bun 通知窗口刷新会话目录，首次派发补入新行，续派更新同一行的最新任务定位。运行数和待审批数继续取前台任务投影：活动任务始终在 `listTasks` 的工作集内，不受历史分页影响。访问检查仍走后台现有逻辑，侧栏归属只用于导航。
5. `useSessionsSidebarLogic.ts` 负责筛选和顶层排序，`sessionNavigation.ts` 组装父子关系并展平成可见行（会话 ID、深度、命中或路径、折叠余量行）。`SessionsSidebar.vue` 保留 `useMeasuredVirtualizer`，输入换成可见行。“定位当前会话”和外部打开子会话时先展开祖先再滚动。

## 实施顺序

1. 后台：扩展 `SubAgentConversation` 与回填、目录返回导航关系、新子会话默认标题、备份校验。
2. 侧栏：树展平与紧凑子行、点击走向、标题规则、排序筛选与计数。
3. 管理：清理空会话排除子会话、批量管理筛选。

主消息卡和右侧标签的视觉调整可独立推进。

## 走查场景

- 一个父会话并发派发三个任务，其中同一 Agent 连跑两次。
- 从搜索命中进入已折叠的子会话：右栏定位正确，退出搜索后展开态恢复。
- 开启“切换会话自动切换智能体”，点子会话后当前 Agent 为根主会话的 Agent。
- 子会话刚受理时执行清理空会话，子会话保留。
- 删除父会话后，子会话的显示与点击。
- 同一父会话下 30 个子会话展开，以及三层嵌套的缩进。
- 在 Agent 管理器改名后，旧子会话标题判定不变。
Windows Electron 已用隔离数据走查：搜索命中三层子会话后右栏定位、清空搜索恢复折叠、展开后显示余量、完整会话只读及返回父会话、批量管理按类型筛选、清理空会话后子会话保留并在父会话删除后提升到顶层。
