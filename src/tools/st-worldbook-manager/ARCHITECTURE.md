# ST 世界书管理器架构

## 所有权

世界书是聊天上下文的共享配置。Bun 后台保存目录、内容、版本和操作回执；窗口持有列表投影与编辑草稿。聊天预览和正式生成通过同一仓储读取保存态，并固定本次作用域的世界书内容。

## 后台仓储

- `src/backend/worldbooks/repository.ts` 使用应用目录下的 `backend/worldbooks.sqlite`，复用 Bun／Node SQLite 适配器。
- 目录元数据、内容和每本书的编辑版本存于同一行；批量改动、目录版本与操作回执在一个事务提交。跨书移动同时更新源书与目标书，批量删除同时校验所有预期版本。
- 新接受的保存使用新版本；操作标识及完整命令指纹约束重试。原操作重放返回原回执，已经被后续保存覆盖的内容保持当前保存态。
- 列表和执行时的多书读取采用一致快照。退出等待已受理操作后关闭连接。

## 协议与窗口投影

`src/shared/runtime/worldbooks.ts` 定义以下 JSON 协议：

| 方法               | 输入与结果                                         |
| ------------------ | -------------------------------------------------- |
| `worldbooks.list`  | 读取目录元数据与每本书的版本                       |
| `worldbooks.read`  | 按标识读取内容、元数据及编辑版本                   |
| `worldbooks.write` | 使用操作标识，原子提交带预期版本的创建、更新或删除 |

Electron 和 Tauri 在保存事务完成后广播 `worldbooks://changed`。各窗口直接读取后台列表，清理过期内容缓存；`worldbookStore.ts` 提供现有组件所需的命令门面，`worldbook-state.ts` 串行发送、处理不确定回执重试及列表刷新。监听由窗口自己的 Pinia 作用域释放。

## 编辑器

`composables/useWorldbookEditor.ts` 为每本打开过的书保存局部草稿和固定版本。外部通知只刷新目录投影，草稿在显式重新加载时更新。

- 自动保存队列绑定具体世界书，初次读取用于显示。
- 切换条目或世界书时，延迟保存保留原目标；保存失败的草稿可在切回时继续编辑。
- 失败显示实际错误，并提供重试和确认后重新加载。显式重新加载会清理对应未确认命令，避免丢弃后的草稿在其他操作中再次提交。
- 移动条目用双书事务提交，成功后更新源草稿与版本；较早的延迟保存读取当前草稿，保持移动后的内容。目标书已有局部改动时先保存目标草稿。
- 重命名和批量删除固定发起交互时的版本，期间发生更新会返回冲突。

## 存量数据

首次读取时，将 `st-worldbook-manager/worldbooks-index.json` 与 `worldbooks/*.json` 导入 SQLite。新索引尚未建立时读取旧 `llm-chat` 索引与文件，并纳入新目录已存在的孤立文件；同标识不同内容会提示处理来源冲突。

迁移先验证源文档，再将原字节保存到 `backend/worldbooks-legacy/` 下对应相对路径，并事务导入。源文件保留，索引和内容中的扩展字段保留；目录中尚未入索引的合法文件会补入。索引引用的缺失内容仍显示在目录，读取时提示恢复或重新导入。格式损坏、备份冲突及迁移期间的源文件变化均会结束迁移并保留来源。

完成导入后以 SQLite 为保存态；用户导入和导出继续使用现有文件格式服务与原生文件选择入口。配置归档的数据库一致快照、恢复及回执保留策略沿整体后台重构方案施工。

## 相关文件

- 展示入口：`st-worldbook-manager.presentation.ts`、`StWorldbookManager.vue`
- 编辑界面：`components/WorldbookFullManager.vue`、`WorldbookDetail.vue`
- 选择与概览：`WorldbookSelector.vue`、`WorldbookOverview.vue`
- 文件格式：`services/worldbookImportService.ts`、`worldbookExportService.ts`
- 执行读取：`src/backend/chat/context-configuration.ts`

其他工具通过世界书组件、Store 或后台仓储使用该领域；世界书模块的存储与同步独立于聊天窗口。
