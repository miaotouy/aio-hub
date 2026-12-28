# 世界书处理器 (`worldbook-processor`)

源码：[`worldbook-processor.ts`](../../../../../backend/chat/pipeline/processors/worldbook-processor.ts)

## 基本信息

| 字段       | 值                            |
| ---------- | ----------------------------- |
| 处理器 ID  | `primary:worldbook-processor` |
| 显示名称   | 世界书处理器                  |
| 默认优先级 | `300`                         |
| 默认启用   | 是                            |
| 管道位置   | 转写之后，预设注入组装之前    |

## 职责

世界书处理器读取预加载的世界书，根据近期历史、角色信息、递归缓冲区和条目规则扫描并激活条目。已接管世界书来源的预设由注入组装器落位，旧预设沿用扫描后直接插入。

管道按保存的顺序运行。建议先加载会话历史，再扫描世界书，最后执行注入组装。世界书处理器提前运行时只能扫描当时已有的历史，组装器提前运行时世界书锚点会缺少匹配结果。

## 输入

- `context.sharedData.loadedWorldbooks`：由执行器预加载的世界书列表。
- `context.messages`：当前消息列表，主要扫描 `sourceType === "session_history"` 的历史文本。
- `context.agentConfig`：提供角色名、标签、描述和世界书覆盖设置。
- `context.settings.worldbook`：全局世界书设置。
- `context.settings.world_info_max_recursion_steps`：最大递归步数兼容字段。

## 输出

- 将激活条目写入 `context.sharedData.activatedWorldbookEntries`。
- 旧预设按条目位置向 `context.messages` 插入世界书内容。
- 在 `context.logs` 中记录激活条目数量和条目摘要。

## 激活能力

- 关键词匹配：支持普通包含、整词匹配、大小写敏感和 `/pattern/flags` 正则写法。
- 常驻条目：`constant` 直接激活。
- 延迟与冷却：支持 `delay`、`cooldown`、`sticky`。
- 二级关键词：支持 `AND_ANY`、`AND_ALL`、`NOT_ANY`、`NOT_ALL` 逻辑。
- 递归：激活内容可加入递归扫描缓冲区，支持 `preventRecursion` 和延迟递归层级。
- 组竞争：支持 inclusion group、权重和 `groupOverride`。
- 角色过滤：支持按智能体名称或标签包含、排除。
- 角色描述：条目启用 `matchCharacterDescription` 时，扫描「角色描述」锚点的正文，取宏展开前的内容。锚点关闭、删除或本轮条件不满足时跳过这个字段。尚未设置锚点的旧预设取第一条普通 System 消息，跳过已经注册的模板锚点和结构占位符。

## 注入位置映射

显式世界书锚点接收非 Depth、非 Outlet 条目，保留条目角色及排序。Depth 条目由注入组装器在完整工具调用区段的边界上落位。关闭「会话历史」时，跳过 Depth 条目的投递。下表适用于沿用旧位置的预设。

| 世界书位置              | AIO Hub 注入策略                                             |
| ----------------------- | ------------------------------------------------------------ |
| `BeforeChar`            | 插入到第一个 system 预设消息之前，找不到则退到预设或历史锚点 |
| `AfterChar`             | 插入到角色锚点之后                                           |
| `BeforeAN` / `BeforeEM` | 插入到历史消息之前                                           |
| `AfterAN` / `AfterEM`   | 插入到历史第一条之后                                         |
| `Depth`                 | 相对历史末尾按深度倒数插入                                   |
| `Outlet`                | 不直接插入，只保留在共享数据里供后续能力使用                 |

## 工具往返与扫描深度

当前桌面端每次运行处理器都会从[会话加载器](./session-loader.md)交来的 `session_history` 取 [requestBody](../../../../../shared/chat/request-content.ts)，按从新到旧的顺序计数。这里按历史项取窗口，正文为空的项也会占位。工具回执中进入文本的部分可能命中关键词；协议里的独立推理块不属于正文。扫描深度决定「拿哪些历史匹配」，条目的 `Depth` 决定「把结果放在哪里」。

同一用户输入后的工具续答会再次运行扫描。原生工具往返成组回放和展示文本逐条回放占位可能不同，概率和组竞争也会重新求值。参见[回合冻结与信息揭示的候选设计](../../../../../../docs/Plan/worldbook-turn-and-disclosure.md)，当前行为仍按上文执行。

## 维护注意事项

- 该处理器在 `injection-assembler` 之前运行，因此注入结果会参与后续预设组装、知识库替换、变量处理和 Token 限制。
- 世界书默认扫描历史消息文本。条目可额外选择角色描述等字段参与匹配。
- 递归循环有双重限制：配置步数和硬限制 `20`，避免错误世界书导致无限激活。
- 条目唯一键使用 `uid + bookName`，同 uid 来自不同世界书时可并存。

