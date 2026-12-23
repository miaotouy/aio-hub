# 树状会话结构与分支操作

> 核对：2026-12-01。会话内容由 Bun 仓储保存，阅读分支按窗口维护。

## 1. 数据与阅读状态

[`ChatMessageNode`](../../../../shared/chat/types/message.ts) 通过 `id`、`parentId` 和有序 `childrenIds` 建立树形关系，正文为有序 `MessagePart[]`。角色、状态、附件、启用状态与生成元数据跟随节点保存。

[`ChatSessionDetail`](../../../../shared/chat/session.ts) 用 `nodes` 字典保存节点，`rootNodeId` 标记根。窗口读取时叠加自己的 `activeLeafId` 和各父节点的 `lastSelectedChildId`，从当前叶节点向上回溯得到阅读路径。后台保存共享内容时剥离窗口阅读链接；不同窗口可同时浏览不同分支。

```text
Root
 └── User
      ├── Assistant A
      │    └── User A
      │         └── Assistant A2
      └── Assistant B
           └── User B
                └── Assistant B2
```

重新生成可得到同一父节点下的另一条助手回复；原回复及其后代继续留在树中。显示分组由消息列表派生，持久化与编辑仍定位到原始节点。

## 2. 内容命令与执行位置

窗口 [`useGraphActions`](../../composables/visualization/useGraphActions.ts) 将编辑、删除、启用切换、复制分支、移动和嫁接交给会话命令适配器。已保存会话通过 `sessions.mutateTree` 携带目标、操作身份和预期版本提交；[`SessionRepository`](../../../../backend/chat/repository.ts) 在后台执行共享[树变换](../../../../shared/chat/treeMutations.ts)，检查完整性并事务提交内容、索引、历史与回执。

消息列表和树图详情共用普通编辑表单。直接保存和保存到分支均在收到本次提交的确认后关闭。等待期间编辑控件进入只读状态，暂时停用取消。版本冲突或保存失败后恢复编辑并保留草稿。新建的本地会话草稿使用相同纯函数，首次发送时提升为正式会话。具体接受与历史边界见[数据持久化](./data-persistence.md)和[撤销／重做](./undo-redo-system.md)。

[`useNodeManager`](../../composables/session/useNodeManager.ts) 保留本地树操作与共享算法适配；[`useBranchManager`](../../composables/session/useBranchManager.ts) 专门维护窗口阅读导航。

## 3. 操作语义

| 操作 | 对消息树的影响 |
| --- | --- |
| 重新生成 | 后台根据选中节点确定上下文末点并创建新助手回复；从助手重试通常形成兄弟分支。 |
| 续写 | 保留原回复，创建带原内容前缀的新分支；续写方式由请求适配决定，见[续写与补全](./continue-feature.md)。 |
| 编辑后直接保存 | 更新原节点正文及提交的附件等字段，进入会话编辑历史。 |
| 保存到分支 | 创建与源节点同角色的新兄弟节点，写入编辑内容并清理执行标记；源节点与子树保留。保存本身只创建编辑分支。 |
| 复制分支 | 在源节点的父级下复制节点，作为独立兄弟版本；具体元数据处理由共享树变换负责。 |
| 切换分支 | 修改本窗口阅读叶和选择记忆，沿用后台内容版本与编辑历史。 |
| 禁用／启用 | 改变 `isEnabled`，请求上下文据此筛选；节点继续保留在树中。 |
| 删除 | 按命令移除节点并维护父子关系，编辑历史记录完整变化；压缩节点另有历史归还规则。 |
| 单点移动 | 移动当前节点，其子节点接回原父节点。 |
| 子树嫁接 | 当前节点及后代整体挂到新父节点下。根、自身与后代循环等非法关系由共享变换和仓储校验拒绝。 |

生成由 [`sessionGenerationManager`](../../stores/session/sessionGenerationManager.ts) 提交后台。后台负责受理、分支排队、节点建立、模型请求和流式检查点；窗口通过 [`backendGenerationManager`](../../stores/session/backendGenerationManager.ts) 观察结果。工具请求、回执和后续回复沿实际父子链保存。详细操作行为见[分支操作](./branch-operations.md)。

## 4. 分支导航与记忆

[`BranchNavigator`](../../utils/BranchNavigator.ts) 提供兄弟列表、兄弟切换和分支叶定位：

1. 切换到目标兄弟节点。
2. 沿有效的 `lastSelectedChildId` 向下寻找叶节点；缺少记忆时采用首个有效子节点。
3. 更新窗口 `activeLeafId`，再从叶向根记录选择记忆。
4. [`sessionViews`](../../composables/storage/sessionViews.ts) 保存本窗口的阅读位置，内容投影更新后恢复可用位置。

列表和树图共用阅读状态。精确消息跳转、连续紧凑分组和导航刻度分别派生自己的展示信息，见 [ChatArea UI](./chat-area-ui.md)。

树图的节点操作栏由画布级 `GraphNodeToolbar` 共享。首次悬停或键盘聚焦时创建，后续切换节点复用同一个操作栏；离开节点和操作栏 160ms 后隐藏。画布统一监听指针与焦点事件，操作栏根据 Vue Flow 的节点位置、尺寸和视口缩放定位，在独立浮层覆盖节点。菜单、确认框和编辑／模型选择弹窗打开期间锁定卡片与组内消息，关闭后恢复跟随；切换会话时清理目标。只读模式共用定位与交互逻辑，提供“查看详情”。

## 5. 压缩与历史

上下文压缩插入摘要节点，并用元数据记录被覆盖的消息。原始节点继续存在，后续请求通过有效历史投影读取摘要；窗口可沿摘要查看历史。主动交接、自动压缩与手动压缩的执行边界见[上下文压缩](./context-compression.md)。

撤销／重做使用快照与增量混合历史。树编辑、翻译和历史回放由后台接受；生成更新与窗口阅读切换分别遵循自己的边界。历史数量、裁剪和恢复算法统一见[撤销／重做](./undo-redo-system.md)，避免在本页重复维护阈值和类型副本。
