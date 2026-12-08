# Aio File Operator: 架构与开发者指南

> 更新日期：2026-11-12；共享后台文件执行、配置保存与安全变更审计已接线，文件任务审计投影已接线，兼容操作／外传入口继续迁移。

本文档描述 `aio-file-operator` 的模块定位、调用链、安全边界和维护要点。该工具面向 Agent 暴露受控的本地文件读写能力，同时提供可视化配置与审计日志。

## 1. 模块定位

`aio-file-operator` 为 Agent 提供受控的本地文件操作。当前生产 Agent 通过共享 Bun 后台执行；工具界面通过后台命令编辑配置、读取和清空审计，后台合并安全变更、文件任务及迁入的历史日志。模块分工如下：

- `src/backend/file-operator/`：后台文件执行、路径车道、暂存发布、删源复核、配置及安全审计所有者
- `src/background-runtime/host/`：保存态策略、真实路径检查与私有回收站请求
- `src/background-runtime/documents/`：共享 Office 转换器、受管进程与快照正文提取
- `src/shared/tools/`：公共方法描述与 Search/Replace Diff 算法
- `src/shared/file-operator/`：文件参数／结果、配置与审计类型、配置命令契约及安全变更摘要
- `src/services/file-operator-settings-client.ts`：窗口配置命令客户端
- 工具目录：配置界面、结果呈现、换行工具，以及仍待交接的兼容动作

它的核心目标是让 LLM Agent 能在用户设定的安全边界内执行真实磁盘操作，并把每次操作的结果以稳定结构返回给工具调用系统。

「查看资产媒体」(`inspect_media`) 按资产 ID 读取当前聊天中的图片、音频和视频，沿用聊天的附件投递和图片转写设置。角色可单独开启此方法。分布式调用使用当前会话授权与已有的文件外传审批。

「查询媒体文件路径」(`get_media_path`) 按当前聊天的媒体资产 ID 返回本机 `localPath` 和应用内 `path`，核对原文件仍存在。角色需单独开启此方法，分布式调用需受信角色回调上下文；后续文件读写和进程执行分别沿用对应权限。媒体生成的 `export_path` 复用本模块的文件策略与发布逻辑，在生成前授权目标，入库后将原文件复制到外部项目目录。

## 2. 目录结构

```
src/tools/aio-file-operator/
├── AioFileOperator.vue                  # 主布局：安全配置面板 + 可折叠审计日志
├── aio-file-operator.registry.ts        # 工具注册、settings schema、Agent 方法暴露
├── actions.ts                           # 非响应式业务动作层：配置、日志、文件操作
├── config.ts                            # 默认配置与默认允许目录
├── ARCHITECTURE.md                      # 本文档
├── components/
│   ├── SecurityConfigPanel.vue          # 路径规则、文件大小、覆盖策略等配置 UI
│   └── AuditLogPanel.vue                # 操作审计日志 UI
├── composables/
│   └── useFileOperator.ts               # UI 状态编排、配置保存、VCP 分布式状态显示
├── utils/
│   ├── agentResult.ts                   # Agent 文本结果与内容块
│   ├── lineEnding.ts                    # apply_diff 的换行符归一化/还原
│   └── security.ts                      # 路径沙箱与安全策略判断
└── __tests__/
    └── aio-file-operator.test.ts        # Agent 方法、策略和 diff 行为单测
```

共享后台的 `runtime.ts` 编排读写、审批与结果，`lanes.ts` 允许重叠路径的只读操作并发，并串行执行与读写冲突的修改操作，`transfer.ts` 负责暂存复制／移动。普通单文件编辑独立执行相邻暂存、元数据应用及发布前版本核对，已有文件通过一次原子替换发布，新文件独占创建；发布后收到取消时保留已保存结果；目录搬运和全量恢复使用持久恢复日志。`file-operator-methods.ts` 保存方法公共描述；`search-replace-diff.ts` 保存纯匹配算法，画布原入口转导出该实现。

**兼容入口的 Rust 能力**：复用 `src-tauri/src/commands/file_operations.rs` 与 `src-tauri/src/commands/document_converter.rs` 中的通用命令。`file_operations/agent_security.rs` 负责文件操作器的目录递归安全预检与目录枚举过滤。

## 3. 架构概览

生产 Agent：`tools.submitAgent → BackendToolRuntime → createFileOperatorTool → Bun fs / 共享解析器`。VCP 普通文件调用经 `vcpTools.submit` 复用同一后台文件服务，保存态分布式暴露检查与路径审批均由后台持有。需要路径审批时，后台任务保留待处理请求；窗口结算后继续执行。删除转发宿主私有 `context.files.recycle`，由 Tauri Rust 或 Electron Main 再次检查并移入系统回收站。

以下图展示仍在迁移的 Registry／actions 兼容链；生产 Agent 使用上述后台链路，原始文件外传见第 3.1 节。

```mermaid
graph TB
    subgraph UI ["Vue 工具界面"]
        Main["AioFileOperator.vue"]
        Config["SecurityConfigPanel"]
        Logs["AuditLogPanel"]
        Comp["useFileOperator()"]
    end

    subgraph Registry ["工具注册层"]
        Reg["AioFileOperatorRegistry"]
        Meta["getMetadata()<br/>agentCallable methods"]
        Policy["checkSecurityPolicy()"]
    end

    subgraph Actions ["动作层"]
        Act["actions.ts"]
        Sec["utils/security.ts"]
        LE["utils/lineEnding.ts"]
        Cfg["后台配置客户端 / 旧操作日志"]
    end

    subgraph Shared ["复用能力"]
        Tauri["Tauri invoke<br/>file operations"]
        Doc["docx / pptx / xlsx / pdf parser"]
        Diff["web-canvas Search/Replace Diff"]
        VCP["vcp-connector distributed store"]
    end

    Main --> Config
    Main --> Logs
    Main --> Comp
    Comp --> Act
    Comp --> VCP
    Reg --> Meta
    Reg --> Policy
    Reg --> Act
    Act --> Sec
    Act --> LE
    Act --> Cfg
    Act --> Tauri
    Act --> Doc
    Act --> Diff
```

## 3.1. 受信任的外部原始文件传输

VCP 的原始文件请求及媒体引用通过共享客户端调用 Bun 的 `FileTransferRuntime`。后台内部方法 `external_file_transfer` 由私有准备命令受理，通用任务持有审批、取消与元数据结果；公开用户／Agent 提交入口拒绝调用该内部方法。

后台持有文件描述符和 115 秒期限，按 192 KiB 顺序读取并返回 Base64 分块；最近一个分块支持重试。每块读取前后复查保存态外传开关、文件安全规则、真实路径和文件版本。单文件大小复用保存的 `maxFileSize`；同一接收端跨窗口统一限制 2 个并发、每分钟 20 次。取消、显式关闭、到期及退出回收资源。

窗口仅展示后台审批、组装协议结果。任务完成表示原始字节已读取给协议适配器；网络发送由 VCP 连接负责。审计保留规范路径、接收端 origin、大小与结果摘要。实现位于 `src/backend/file-operator/transfers.ts`、`src/shared/file-operator/transfer-client.ts`；旧 Rust 外传命令暂留兼容注册，生产协议调用已退出该链路。

### 3.2. 后台执行与文件发布

- 后台从 `ContextFilePolicyReader` 取得保存的模式、目录、细分规则、大小和覆盖策略。每次关键访问复检配置与真实路径；审批后配置变化会结束当前请求，等待调用方重新受理。目录替换普通文件时，待发布子路径可经过当前文件；路径规范化沿 `ENOENT`／`ENOTDIR` 回溯并解析已存在的物理祖先，再逐项检查未来子路径规则，授权完成后才交接旧目标。失效链接和其他系统错误沿原边界拒绝。
- 复制／移动／回收预检完整目录树；复制／移动拒绝递归链接及特殊文件。目录列表和搜索跳过死区、尚未批准的子项与链接。
- 读取支持 UTF-8 文本、CSV、DOCX、PPTX、XLSX、PDF 与本地媒体引用；DOC、PPT、XLS 按保存的文档转换设置提取；行范围保留原始换行。内容版本通过结构化结果及 Agent 文本返回，可用于后续写入的 `expectedContentHash` 参数。后台目录描述按已接通格式发布。
- 写入／追加／Diff 先完成同目录独占暂存文件并同步。新文件独占发布，覆盖前校验原版本；自动改名使用新目标自己的发布条件。Diff 保留策略、置信度、命中范围与警告。
- 复制／移动先暂存并复核完整源树；新目标逐级独占发布。目录发布按项完成，观察者可能看到发布中的目录。发布失败时按本任务快照清理已发布条目；外部新增内容保留。
- 已有目录及文件／目录类型切换按整棵替换处理。后台先记录完整旧目标、复核源与暂存版本，再把旧目标移入同目录独占保护区；新目标验证完成后清理旧内容。发布失败会按所有权快照清理本次条目，并独占恢复旧树；回滚期间忽略请求取消，继续检查原物理父目录和保护区身份。原目标在交接期间的新编辑一并保留，恢复目录保持可移植的时间与 POSIX 权限。
- 保护区或新目标遇到外部修改时保留相关数据，任务以 `FILE_REPLACE_BACKUP_RETAINED` 返回保护区与目标路径。复制／移动遵循保存的覆盖策略；跟随模式采用调用参数，总是覆盖允许替换，从不覆盖保留已有目标并返回冲突。
- 发布后检查目标目录身份与已复制文件版本，确认目标完整后再进入删源。移动发布后逐项复核源文件，只移除匹配条目与空目录。后续变化会保留剩余源内容，任务以 `FILE_MOVE_SOURCE_RETAINED` 返回两处路径供检查。后台路径车道允许读取、列表、元数据查询与搜索共享路径；写入、删除与搬运独占重叠路径，并排在后来的读取之前。外部程序并发通过版本与目录身份复核处理。
- 修改文件的方法使用 completion-bound 租约，调用结果跟随实际写入与补偿收尾。取消回执保留 cancelled 状态，后续补偿异常仍可写入恢复提示和路径；普通迟到结果继续忽略。文件审计等物理调用结束后生成摘要，清空期间记住仍在收尾的任务，恢复结果可在重连和后台重启后读取。
- 通用工具任务保存命令、审批、结果和操作回执，页面观察可随时释放；同一操作身份重放复用原任务。应用退出后由通用工具运行时恢复记录。目录保护区的崩溃自动恢复、原生 ACL／扩展属性与硬链接不可用卷的发布适配继续交接。

## 4. Agent 调用集成

展示由 `aio-file-operator.presentation.ts` 注册；生产方法通过 `BackendServices` 登记到共享后台目录，公开调用沿持久工具任务执行。公共方法描述由 `src/shared/tools/file-operator-methods.ts` 复用，后台补充自身已接通的读取范围和可选版本参数。

旧 `AioFileOperatorRegistry` 与 `actions.ts` 保留兼容调用来源，通过后台取得配置；聊天附件的前端本地媒体适配仍动态导入 `readLocalMediaFile`。普通 Agent、VCP 和文件页已切到后台，后续先交接本地媒体读取再清理旧动作与 Registry。已有目录覆盖和旧版 Office 读取已进入共享后台。

### 4.1. Agent 方法清单

| 方法                    | 用途                                      | 关键保护                                      |
| ----------------------- | ----------------------------------------- | --------------------------------------------- |
| `get_working_directory` | 获取常驻任务工作目录的绝对路径            | 按需查询路径，后续读写仍校验安全规则          |
| `get_media_path`        | 查询聊天媒体资产的本机原文件路径          | 当前聊天资产范围、原文件存在性、角色方法授权 |
| `read_file`             | 读取文本、Office、PDF、CSV 及本地媒体引用 | 路径沙箱、文件大小上限、文件类型校验          |
| `write_file`            | 写入文本文件                              | 路径沙箱、覆盖策略、父目录自动创建            |
| `append_file`           | 追加文本内容                              | 路径沙箱、审计日志                            |
| `delete_file`           | 删除文件到系统回收站                      | 路径沙箱、非粉碎删除                          |
| `list_directory`        | 列出目录条目与元数据                      | 路径沙箱、逐项元数据容错                      |
| `apply_diff`            | 对文本文件应用 Search/Replace 修改        | 路径沙箱、换行符保持、diff 匹配策略           |
| `create_directory`      | 递归创建目录                              | 路径沙箱                                      |
| `path_exists`           | 检查路径是否存在                          | 路径沙箱                                      |
| `copy_file`             | 复制文件/目录（递归）                     | 双路径沙箱、覆盖策略                          |
| `move_file`             | 移动/重命名文件/目录                      | 双路径沙箱、覆盖策略、跨盘回退                |
| `get_file_info`         | 查询文件/目录元数据                       | 路径沙箱、不读取内容                          |
| `search_files`          | 按通配符/子串递归搜索文件名               | 路径沙箱、扫描时限、结果数上限（≤1000）、取消 |
| `search_content`        | 递归搜索 UTF-8 正文，返回路径、行号和片段 | 路径沙箱、扫描与结果限额、取消                |

### 4.2. Agent 结果输出

动作层与审计日志使用 `FileOperationResult` 的 `success / message / data` 结构。后台文件工具通过 `src/shared/file-operator/agent-result.ts` 添加顶层 `content: [{ type: "text", text }]`，供本地执行器和 VCP 服务端消费：

- 目录结果整理为名称、类型、文件大小与修改时间表格；搜索结果带搜索目录和命中项相对路径。文件名搜索的 `truncated` 仅在确认还有符合权限和搜索条件的匹配项时为真；扫描到限通过 `stopReason` 和 `warnings` 提示结果可能不完整。
- 文本与文档读取在文件说明、内容版本、大小、可选 PDF 总页数与行范围之后附加正文，保留正文的空白、引号、反斜杠与换行符。
- 元数据与任务工作目录使用可读字段；写入、追加与 Diff 返回保存后的内容版本，Diff 还返回修改前的匹配行和警告。复制与移动结果列出源路径、目标路径。
- 媒体结果附带类型与大小说明，`localMedia` 继续由本地发送管道或分布式安全外传入口处理。
- 本地执行器读取文本内容块，并将业务结果的 `success: false` 标为失败；VCP 单次与批量结果统一使用合法内容块。

### 4.3. Agent 搜索

`search_files` 默认遵循搜索起点及子目录中的 `.gitignore`，剪枝 `.git` 和 `node_modules` 子目录；直接将这些目录指定为起点时可以搜索其内容。隐藏项沿原有文件名搜索行为参与匹配。最多扫描 20,000 个目录条目或运行约 10 秒，先到即返回已有命中项，扫描停止原因通过 `stopReason: "entries" | "time"` 和警告传给 Agent。方法另有 15 秒执行预算，等待权限审批时暂停；取消由每个条目的信号检查及时收尾。结果上限仍通过额外一个已授权命中项确认 `truncated`。

`search_content` 在共享后台运行。传入绝对 `directoryPath` 和单行 `query`；默认按不区分大小写的字面文本匹配，每行最多返回一个结果。可选 `extensions`（如 `["ts", "vue"]`）、`caseSensitive`、`includeHidden` 和 `maxResults`（默认 40，上限 100）。结果包含实际搜索根目录 `directoryPath`，每项有 `relativePath`、从 1 开始的 `lineNumber` 和围绕命中的 `snippet`，可据此调用 `read_file` 读取上下文。

扫描沿用文件权限与审批规则，跳过符号链接、未获授权的子项、二进制和非 UTF-8 文件。忽略规则取搜索根目录及其子目录中的 `.gitignore`；默认跳过隐藏项，始终剪枝 `.git` 和 `node_modules` 子目录。单文件最多读 2 MiB，且受保存的单文件上限约束。每次搜索最多扫描 20,000 个目录条目、读取 64 MiB 或运行约 10 秒，先到即停止。提前停止时返回已有结果、`stopReason` 和缩小范围的提示。

## 5. 兼容入口的数据流

以下流程描述保留的 Registry／actions 调用；生产后台执行见第 3.2 节。

### 5.1. Agent 执行流程

```mermaid
sequenceDiagram
    participant LLM as LLM 回复
    participant TC as tool-calling
    participant Reg as AioFileOperatorRegistry
    participant Sec as checkSecurityPolicy
    participant Act as actions.ts
    participant Rust as Tauri 文件命令

    LLM->>TC: TOOL_REQUEST(aio-file-operator, command, args)
    TC->>Reg: 获取方法元数据与工具实例
    TC->>Sec: checkSecurityPolicy(command, args)
    alt block
        Sec-->>TC: block + message
        TC-->>LLM: 工具调用被拒绝
    else approve
        Sec-->>TC: approve + message
        TC->>TC: 进入人工审批流程
    else allow
        Sec-->>TC: allow
        TC->>Reg: 调用对应 agentCallable 方法
        Reg->>Act: 委托业务动作
        Act->>Rust: invoke(...)
        Rust-->>Act: 文件系统结果
        Act-->>Reg: FileOperationResult
        Reg-->>TC: 序列化返回
    end
```

### 5.2. 文件读取流程

```mermaid
flowchart TD
    A["readFile(path)"] --> B["ensureInitialized()<br/>加载配置与日志"]
    B --> C["validatePath(path, config)"]
    C --> D["get_file_metadata"]
    D --> E{"是文件且大小未超限?"}
    E -->|否| X["返回失败 FileOperationResult"]
    E -->|是| F{"扩展名"}
    F -->|doc/ppt/xls| G["convert_legacy_document<br/>转换后递归读取"]
    F -->|docx| H["read_file_binary + parseDocx"]
    F -->|pptx| I["read_file_binary + parsePptx"]
    F -->|xlsx| J["read_file_binary + parseXlsx"]
    F -->|pdf| K["read_file_binary + pdfjs-dist"]
    F -->|图片/音频/视频| O["解析真实路径<br/>记录本地媒体引用"]
    F -->|csv/其他| L["read_text_file_force"]
    G --> M["recordLog"]
    H --> M
    I --> M
    J --> M
    K --> M
    L --> M
    O --> M
    M --> N["返回文本内容或媒体信息 + localMedia"]
```

多媒体读取沿用 `read_file(path)`，通过共享 MIME 扩展名映射识别图片、音频和视频；例如 PNG/JPEG/WebP、MP3/WAV/FLAC、MP4/WebM/MOV。读取工具校验沙箱、文件类型和大小后，返回已解析的本地绝对路径和元数据。图片默认带 `localMedia` 引用，音视频须显式传 `includeMedia: true`。

消息节点在 `localMedia` 中保存引用，用户附件列表和资产库保持原有语义。发送管道将引用转换为 `source.kind = "local-file"` 的临时媒体输入，通过 `readLocalMediaFile()` 重新检查当前路径规则、文件状态和读取前后的大小，再读取原路径的最新字节。模型和服务商需支持相应媒体格式。原调用在审批区获得的单文件授权随引用保留；普通路径后来改为审批区时，需重新调用 `read_file` 完成审批。原文件移动、删除或访问被禁止时，模型上下文会收到明确的读取错误；在其他机器重放会话时需重新指定可访问的本地路径。

VCP 分布式调用由节点协议层在本次执行内消费 `localMedia`，通过安全外传服务读取原文件并转换为 VCP `content` 媒体块；混合批次统一在顶层携带媒体。外传开关、审批、沙箱和大小限制沿用安全文件传输约定，详见 [分布式媒体结果](../vcp-connector/ARCHITECTURE.md#242-分布式媒体结果)。

审计日志仅记录路径和媒体元数据，媒体字节仅在请求构建或分布式结果传输期间驻留内存。

文本和文档提取结果支持可选的 `startLine` 与 `endLine`：从 1 开始、包含两端，省略起始行时从第一行读取，省略结束行时读到末尾。返回 `data.lineRange`（实际起止行、总行数、返回行数），越界返回空内容。保留选中行的原换行符；文件末尾换行不额外计作空白行。图片、音频、视频传入行范围时返回参数错误。原始文件仍按单文件大小限制读取与解析。文件操作页的「单次读取正文上限」独立限制返回的 UTF-8 正文，默认 24 KiB，可设 1–120 KiB。超过时返回 `nextOffset`；使用相同行范围并将它传给下一次的 `offset`。偏移以 UTF-16 单元计。分页优先停在字节预算内最后一个换行处；预算内没有完整换行时才从长行中切开，保留完整字符与 CRLF。

### 5.3. 写入与覆盖策略

`writeFile()` 的覆盖行为由 `currentConfig.overwritePolicy` 和 Agent 参数 `allowOverwrite` 共同决定：

| 策略     | 行为                                                              |
| -------- | ----------------------------------------------------------------- |
| `follow` | 仅当 `allowOverwrite === true` 时覆盖，否则自动生成 `name(1).ext` |
| `always` | 文件存在时直接覆盖                                                |
| `never`  | 文件存在时始终自动累加序号                                        |

写入前会先检查目标路径是否存在并确定覆盖或重命名目标，再调用 `write_text_file_force`；原生命令在路径与大小检查通过后创建父目录并写入。

### 5.4. Diff 修改流程

`applyDiff()` 复用 `web-canvas/utils/diff` 的 `applySearchReplaceDiff()`：

1. 读取原始文本：`read_text_file_force`
2. 检测原文件主要换行符：`createLineEndingHelper()`
3. 将原文、search、replace 统一归一化为 LF
4. 调用 Search/Replace Diff 引擎，支持 `startLine` 缩小匹配范围
5. 将结果恢复为原文件换行风格
6. 通过 `write_text_file_force` 写回
7. 返回匹配策略、置信度、命中行范围和警告

这保证 Windows CRLF 文件在局部修改后不会被整体转换成 LF。

## 6. 安全策略

后台策略由 `host/file-security.ts` 与保存态 Reader 执行，权限请求由后台任务产生，源自参数的授权字段无法提升权限。工作目录按当前规则受控，应用数据根和同级目录沿用各自授权。

兼容入口继续使用 `utils/security.ts` 与 Rust 复检；以下路径解析、执行器 hook、VCP 审批及原生命令细节对应这条兼容链。

### 6.1. 沙箱模式

| 模式        | 语义                                                           |
| ----------- | -------------------------------------------------------------- |
| `whitelist` | 仅允许访问 `allowedDirectories` 下的路径，其他路径直接 `block` |
| `blacklist` | 默认允许访问，但继续应用 `blackListRules`                      |

路径先由 Rust 命令 `resolve_path_for_security` 逐段解析，现有路径段先 canonicalize，再处理后续的 `..`；新建目标保留最深已存在祖先后的路径段。不存在的目录后接 `..` 时拒绝解析。前端仅对返回的真实路径作比较归一化：Windows 路径统一分隔符并忽略大小写，Unix 路径保留大小写与文件名中的字面反斜杠。白名单与黑名单均按完整目录边界比较，例如 `C:/Safe-copy` 位于 `C:/Safe` 范围外。相对路径直接拒绝。

新安装默认使用白名单模式，通过系统路径 API 获取桌面、文档和下载目录，支持系统目录重定向。「设置 → 通用 → 数据与存储」可选择常驻任务工作目录，默认使用应用数据根下的 `workspace`。后台读取安全配置时把当前工作目录加入白名单。更换目录后，已有文件保留在原处。显式 `get_working_directory`、`create_directory` 及文件写入按需创建目录，创建意图与逐级身份进入本机文件操作日志；失败和重启恢复按归属清理空目录，外部内容及待确认路径保留。进程／Shell 使用缺省工作目录时，在本机权限审批通过后按同一协议准备目录。安全规则继续作用于工作目录及其子目录，应用数据根目录及其他同级目录按用户配置授权。本地 Agent 上下文提供工作目录路径；`get_working_directory` 供本地和 VCP Agent 按需获取并准备目录。创建失败返回可行动错误和检查路径，具体恢复流程见[工作目录与文件恢复](../../backend/README.md#文件发布与异常退出恢复)。

文件操作器的前端路径预检与 `AgentFileSecurity` 原生复检均只采纳可解析的绝对目录；旧配置中的 `Desktop`、`Documents`、`Downloads` 等相对条目及其他无法解析的白名单目录会被跳过。访问仍须命中有效白名单目录，全部条目无效时拒绝访问。目标路径以及死区、审批区规则的解析失败继续阻断操作。

### 6.2. 细分规则

`blackListRules` 支持两种规则：

- `block`：死区，完全禁止访问，优先级最高。
- `approve`：审批区，返回 `approve`，由工具调用执行器触发人工审批，不被自动审批绕过。

已有规则支持在列表中直接切换禁止或审批类型，沿用规则 ID 与路径，切换后经现有配置保存入口持久化。

`validatePath()` 只在动作层将 `block` 视为异常。`approve` 的前置拦截由本地工具执行器和 VCP 分布式入口调用 `AioFileOperatorRegistry.checkSecurityPolicy()` 完成；因此后续如果新增 Agent 方法，必须确保方法参数中的路径字段能被该策略识别。

`checkSecurityPolicy()` 会检查 `args` 中的 `path`、`sourcePath`、`targetPath`、`directoryPath`、`filePath` 全部路径字段，任一路径被拦截即整体拒绝。先汇总全部路径的判定，死区优先于审批区；安全规则路径解析失败也阻断操作。

目录操作进一步应用以下规则：

- 复制、移动、删除通过 `inspect_file_operation` 预检整棵源目录树。复制/移动同时检查每个映射目标，以及已存在目标目录的内容。子目录出现死区则拒绝整个操作，出现审批区则由执行器要求确认。
- 实际复制、移动、回收命令接收配置快照，在创建目录、删除覆盖目标和执行流转前再次检查。复制/移动遇到符号链接时返回可定位的错误，要求单独处理链接；避免递归读取链接指向的外部内容或形成循环。
- 目录列表和搜索在 Rust 枚举过程中跳过死区、白名单外路径及尚未审批的子目录。直接请求审批目录时，确认后可枚举该范围；嵌套死区继续受保护。
- 自动重命名写入会重新校验最终路径。文件流转按真实路径识别同源别名、自身后代和包含源路径的覆盖目标。

这些约束面向受信任前端中的 Agent 工具执行链。底层通用 IPC 的其他调用方沿用原有契约；该配置也未提供 OS 级沙箱。外部进程同时替换文件或符号链接时，逐次路径检查与实际文件操作之间仍有竞态窗口。

### 6.2.1. VCP 分布式审批

分布式入口在检查方法暴露权限后执行工具安全策略：`block` 直接返回错误，`approve` 通过本机审批 Store 等待人工处理，并跳过 AI 仲裁。审批标识包含服务器、请求和批次子项，避免相互替换。审批超时上限为 115 秒，取消、断线和超时后停止后续调用；批准后再次检查当前规则。媒体原始字节外传沿用独立审批服务。

### 6.2.2. 错误回显截断

模型参数错位时可能把整篇正文塞进 `path` 等参数，无截断回显会直接污染 LLM 上下文。`utils/security.ts` 提供统一收口：

- `formatPathForError(rawPath, maxLength=120)`：压缩换行与连续空白、非字符串/空值返回 `<空路径>`、超长截断并标注原始长度，所有拦截报错中的路径回显均经过该函数。
- `sanitizeParamsForError(params)`：审计日志与错误上下文中的参数预览，`*path*` 字段走 `formatPathForError`，其余长字符串截断到 200 字符。
- `clampErrorMessage(message, maxLength=500)`：`buildErrorResult()` 的最终兜底，防止 Rust 命令或第三方异常的 message 内嵌超长内容。

### 6.3. 文件大小限制

单文件默认上限为 10 MiB。文本修改按 UTF-8 字节计量，前端提前检查，Rust 使用配置快照复检：

- 读取：检查磁盘元数据，并以“上限 + 1 字节”的有界读取复检实际长度；文本、Office/PDF 解析和媒体按需读取均传入安全配置。
- 写入：检查新内容大小；追加检查已有字节数与追加字节数之和。
- Diff：原文件和修改后内容均检查，超限时保留原文件。
- 复制：操作前递归检查每个源文件，超限时保留目标；限制按单文件计量。
- 移动、删除、目录枚举和元数据查询保持各自的路径权限检查。

`read_text_file_force/read_file_binary`、`write_text_file_force` 和 `append_file_force` 接收可选安全配置；普通调用方沿用原有扩展名与读写契约，Agent 文本写入/追加通过路径策略授权。保留原文件写入采用排他创建，防止目标在存在性检查后被抢占覆盖。

### 6.4. 文件修改队列

`utils/fileOperationQueue.ts` 为写入、追加、Diff、复制、移动、删除和创建目录统一预留真实路径。相同文件（含别名）和祖先/后代路径互斥，独立文件可并发。双路径操作一次预留源与目标，等待已有冲突任务完成，避免交叉加锁死锁。写入自动重命名时先选候选目标，再释放旧预留并一次取得原路径与候选目标；取得预留后复查存在性，名称被占用时重新选择并预留，保证并发创建保留各自内容。失败时释放预留；排队取消后停止磁盘修改。取得预留后按当前规则复检，复制、移动、删除包含递归预检。强制安全审批的实际批准结果由本地执行器或 VCP 入口通过 `ToolContext.securityApprovalGranted` 传入动作层与原生命令；自动放行的请求保持未审批状态。排队期间新增审批要求时，原请求停止并提示重新发起；复检期间安全配置变化时同样停止。该队列覆盖同一前端运行态的调用，外部进程并发修改仍遵循前述竞态边界。

## 7. 配置与审计日志

后台 `FileOperatorSettingsRepository` 持有扁平 `aio-file-operator/config.json`。文件页通过 `fileOperatorSettingsClient` 读取、保存、获取系统默认目录及清空安全日志；兼容 `actions.configManager` 也委托同一客户端。Tauri 原生命令和共享策略读取器沿用原文件结构。

- 配置保存要求版本与操作身份；进程内队列与跨实例锁串行发布，过期版本保留原文件并回传冲突。内部最多保存 128 个操作回执与 100 条安全变更记录，配置、回执和安全日志原子落盘。
- 首次写入旧配置前保存原文备份，未知字段保留。读取及保存限制为 1 MiB，损坏文件和应用路径重定向均报错。
- 已提交的规则、白名单、沙箱模式、大小和覆盖策略变更由后台生成审计；审计开关关闭时跳过记录。布局修改及重复保存保持已有日志。
- 页面保存取不可变草稿快照并依次使用自身回执版本。审计刷新保留草稿对应的配置版本；保存失败保留草稿，用户可重新加载。安全日志每 5 秒刷新，页面释放时停止。
- 兼容动作每次初始化重新读取后台保存态，后续后台策略修改立即约束旧入口。旧 `logManager` 随剩余兼容动作保留；文件页已移除对该单例的加载、订阅与清空调用。
- 首次 `readAudit` 在配置锁内流式导入旧 `audit-logs.json`，保留原文件，并在 `backups/audit-<sha256>.json` 保存逐字节备份。解析按单条日志投影并只保留最近 100 条摘要，内存随单条记录和摘要集增长。完成标记与摘要原子写入配置内部元数据，配置草稿版本保持原值。解析、路径或发布失败保留原文，后续读取可重试；既有备份内容冲突时停止导入。
- 文件页通过 `readAudit` 读取后台文件终态任务、安全日志与已导入历史摘要的合并投影，最多展示 100 条。历史正文、完整连接地址与任意错误详情保留在原文和备份，投影仅含路径、计数、来源 origin 及结果状态。任务受理时固化审计开关和有界参数摘要；旧任务按结果中的路径／大小字段兼容投影。正文、媒体和完整结果留在通用任务仓储。
- `clearAudit` 校验观察版本，并原子清空安全日志、历史摘要与任务投影位置，同时保留历史导入标记和字节备份。旧文件后续变化保持已迁入的快照，清空后跨重启持续隐藏。已结束旧任务隐藏，仍在审批／执行的任务结束后可见，新任务持续显示。通用任务及回执保留，重复请求复用原清空回执。
- 日志刷新保持配置草稿和版本；刷新／清空失败保留当前展示并提供重试。后台先选择投影再复制摘要，窗口按字段呈现参数，省去与请求相同的实际路径。

## 8. UI 结构

`AioFileOperator.vue` 是工具主容器：

- 左侧 `SecurityConfigPanel`：配置沙箱模式、白名单目录、死区/审批区规则、单文件大小上限、覆盖策略和审计日志开关。
- 右侧 `AuditLogPanel`：展示最近调用记录，可清空、可折叠。日志面板的拖拽宽度复用 `useResizable`，宽度限制为 250～600px，拖拽结束后才写回 `config.logPanelWidth` 并保存配置，避免高频拖拽过程产生持久化写入。
- 顶部状态徽章读取 `useVcpDistributedStore()`，显示工具是否已通过 `vcp-connector` 的分布式节点暴露。

`useFileOperator()` 负责连接 UI 状态与后台配置／审计客户端，并处理路径选择、拖放、规则新增删除、日志刷新等交互。

## 9. 共享解析器与兼容宿主能力

后台通过 `docx-core.ts` 的 Buffer 适配与 `zipDocumentParser.ts` 解析现代 Office，直接使用共享 Diff。普通文件操作由 Bun 执行；回收站复用宿主私有能力。以下命令表保留兼容动作所需的 Tauri 能力。

### 9.1. Tauri 命令

| 命令                      | 用途                                     |
| ------------------------- | ---------------------------------------- |
| `get_file_metadata`       | 获取大小、文件/目录类型、创建/修改时间   |
| `read_text_file_force`    | 读取文本文件                             |
| `read_file_binary`        | 读取二进制文件供文档解析和本地媒体引用   |
| `write_text_file_force`   | 写入文本文件                             |
| `append_file_force`       | 追加字节内容                             |
| `delete_file_to_trash`    | 移入系统回收站                           |
| `list_directory`          | 列出目录直接子项                         |
| `create_dir_force`        | 创建目录                                 |
| `path_exists`             | 判断路径是否存在，Agent 文本直接给出结论 |
| `copy_path_force`         | 复制文件/递归复制目录                    |
| `move_path_force`         | 移动/重命名，跨盘自动回退复制+删除       |
| `search_files`            | 按通配符/子串递归搜索文件名              |
| `convert_legacy_document` | 将旧版 Office 文档转换为现代格式后读取   |

### 9.2. 前端解析器和共享逻辑

| 依赖                        | 用途                     |
| --------------------------- | ------------------------ |
| `@/utils/docxParser`        | DOCX 文本提取            |
| `@/utils/zipDocumentParser` | PPTX / XLSX 文本提取     |
| `pdfjs-dist`                | PDF 逐页文本提取         |
| `../web-canvas/utils/diff`  | Search/Replace Diff 引擎 |
| `@/utils/configManager`     | 配置和日志持久化         |
| `@/utils/errorHandler`      | 模块级错误处理           |

## 10. 类型系统

| 类型                        | 用途                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| `FileOperationResult`       | Agent 方法保留 `success`、`message`、可选 `data` 与 `localMedia`，并提供可读文本 `content` |
| `FileEntry`                 | `list_directory` 返回的文件/目录条目                                                       |
| `OperationLogEntry`         | 审计日志条目                                                                               |
| `SecurityRule`              | 死区/审批区规则                                                                            |
| `AioFileOperatorConfig`     | 工具配置和 UI 状态                                                                         |
| `ReadFileParams` 等参数类型 | 记录 Agent 方法的输入契约                                                                  |

## 11. 测试策略

后台行为在 `src/backend/file-operator/runtime.test.ts` 使用隔离磁盘 fixture 验证，覆盖保存态策略、审批与取消、内容版本、暂存发布、外部目标竞争、源树变化、现代 Office 提取与媒体引用。生产 Worker 用例保护进程重启后同一追加操作的回执与写入次数；Electron 私有宿主用例复检嵌套规则。真实 Tauri／Electron 验证宿主回收站及页面刷新后的审批继续执行。

`src/backend/file-operator/agent-executor.test.ts` 用已保存的测试 Agent 经后台任务验证白名单、死区、审批拒绝，以及文本和媒体引用回传。

`__tests__/aio-file-operator.test.ts` 通过 mock Tauri `invoke` 保留兼容动作行为：

- 写入覆盖策略与自动重命名
- 文本读取、元数据校验和大文件保护
- 图片/音频/视频附件的本地引用、按需安全读取、读取期间大小变化、沙箱拦截与审计元数据
- 删除、追加、目录列表、创建目录、路径存在检查
- Search/Replace Diff 匹配、换行符保持，以及精确替换后邻接行与行内前后缀的完整性
- 复制/移动（`copy_file` / `move_file`）与双路径沙箱拦截
- 元数据查询（`get_file_info`）与递归搜索（`search_files`）
- 超长恶意路径（10KB 正文塞入 path）的错误回显截断
- 白名单、死区、审批区、目录前缀碰撞和符号链接逃逸等安全策略
- `getMetadata()` 暴露的 Agent 方法清单

Rust 的 `security_path_tests` 与 `agent_security::tests` 覆盖符号链接后接父路径、递归规则和操作前的磁盘边界。Ubuntu 真实 Agent 执行器与磁盘验证见[文件操作器专项记录](../../../docs/Plan/ubuntu-file-operator-investigation-20261030.md)。前端单测验证工具层契约。

## 12. 扩展指南

新增方法时先维护共享描述，再实现后台执行入口。访问文件前校验保存态策略，涉及多个路径或递归目录时预检全部作用范围。后台任务负责审批、取消和结果，界面通过同一客户端提交／观察。按具体磁盘行为与权限回归补充验证；兼容调用的迁移同步清理旧所有者。

## 13. 已知边界与未来展望

- **读取类型扩展**：可补充 Markdown 表格、HTML、RTF 等格式的专用提取器。
- **更强的审计能力**：可增加按方法/路径过滤、导出日志、展示审批记录等能力。
- **卷与元数据适配**：支持稳定硬链接发布的卷沿原身份发布；Linux CIFS／SMB2 与硬链接不可用卷使用独占句柄复制及正文校验。权限与扩展属性通过随包原生元数据适配器捕获、应用和回读核对，失败保留原文件与恢复现场。Windows 本机 SMB／NTFS 已核对文件与目录往返及网络别名冲突；FAT／exFAT、远端网络服务器及 macOS 的真实环境仍需分别验收。
- **迁移断点**：已有目标目录覆盖事务、受信任外传、旧操作日志和 VCP 兼容动作继续交接。当前后台调用由通用工具任务保存，文件页合并后台安全／任务审计与兼容操作日志。

## 14. 共享 PDF 文本读取

`BackgroundContextServices.extractPdfText` 复用共享 `NodeContextPdf` 所有者，以字节快照和取消信号调用部署的 PDF 子进程。图片渲染与文本提取共用并发和生命周期，PDF 重活在业务事件循环之外执行。宿主退出或调用取消后，所有者等待子进程退出。

文本模式返回全文和 `pageCount`，保留 `\n--- 分页 ---\n` 分隔符，再由文件工具应用行范围。默认最多 10,000 页及 16 MiB 正文；超过上限返回拆分建议。图片预览沿用原有 50 页范围和页面几何限制。构建继续通过 `preparePdfRuntime` 为两端部署同一运行库。

## 15. 共享旧版 Office 读取

生产文件工具通过 **LegacyDocumentText** 串行持有旧格式转换。输入来自已授权字节快照，暂存于应用根下的独占工作目录；保存的资产管理器文档转换配置决定启用状态、转换器、路径、隔离 profile 与超时。DOC／PPT／XLS 转换为 DOCX／PPTX／XLSX 后，按内部路径、普通文件、大小和实际容器类型校验，再复用与现代 Office 相同的正文解析。

输入和转换产物上限取保存的文件大小限制与 32 MiB 的较小值；正文最多 16 MiB。原文件内容哈希与提取后的行范围保持既有结果契约。取消及退出会停止探测和转换进程，排空队列并清理本次私有目录；COM 清理只处理 PID 与创建时间匹配的自有实例。

Electron 原导入／预览模块以兼容门面复用共享转换核心，原有警告、去重与 WPS 支持继续保留。Tauri 原转换命令继续供兼容动作使用，生产文件任务由共享后台执行。

## Electron 后台上下文策略读取（2026-11-05）

Main 的 `ContextFilePolicyReader` 按需读取现有 `aio-file-operator/config.json`，向 Worker 提供当前沙箱、目录、规则和大小限制。默认文件大小由 `security-defaults.ts` 与 Renderer 共用。应用设置中的当前工作目录随文件访问规则一起读取。文件安全配置的读取限制为 1 MiB，配置损坏或应用路径重定向时保留文件并返回错误。

Worker 上下文在每次访问本地附件时重新读取当前持久策略，已缓存字节同样复检路径、审批与新的大小限制。该策略入口复用现有扁平文件，包含保存的覆盖策略。生产文件任务、路径审批、配置写入与安全变更审计已进入共享后台；文件任务只读投影已接线，旧普通操作与外传日志继续交接。

## 17. 原生权限与扩展属性保留

共享文件发布器通过 `aiohub-file-metadata` 和双宿主共用的 Node-API 运行库处理元数据。元数据快照只在单次操作内存作用域存在，应用后或失败退出时显式释放；单个成员最多 8 MiB。

- Windows 捕获可读安全描述符、EA、备用数据流、属性和创建时间；正文、硬链接身份与对象身份由文件事务独立管理。复制和移动沿源快照，覆盖编辑沿旧目标快照；写入备用数据流后恢复目标正文原有时间，新建正文保持新的修改时间。加密、离线及召回文件继续通过 `FILE_METADATA_UNSUPPORTED` 提示使用系统文件工具并保留来源。
- Windows 普通文件与目录保留权限、时间及普通备用流。压缩、稀疏、加密、离线／召回、完整性及 NoScrubData 等专用存储属性在捕获与应用前安全拒绝：捕获返回 `FILE_METADATA_UNSUPPORTED`，应用沿元数据保留失败处理；命名备用流按相同边界检查。专用存储搬运沿独立任务安排，当前范围见主计划 §4／§202。
- Windows 按已持有文件句柄查询卷的持久 ACL 能力。确认无持久 ACL 的来源跳过系统合成安全描述符，转入 NTFS 时保留目标目录继承权限，回读核对来源实际持有的元数据；持有真实 ACL 的来源遇到无 ACL 目标卷时停止发布。卷能力查询不可用时维持完整安全描述符保留和既有身份校验。已确认缺少按文件 ID 打开能力的目标卷，在受管发布前返回 `FILE_METADATA_UNSUPPORTED`；检查既有目标或最近存在的目标祖先，位于替换日志、父目录及暂存创建前，来源与旧目标维持原路径。目标目录尚未创建时，以未来目标核对授权，以已记录并复检身份的现有物理祖先查询卷能力；白名单根目录首次创建延续同一边界。FAT32／exFAT 的导入 NTFS 及目标卷发布保护见主计划 §185。
- Windows 当前身份持有 `SeSecurityPrivilege` 时，在打开元数据句柄的短作用域中复制线程身份、启用该副本的审计权限并申请 `ACCESS_SYSTEM_SECURITY`，随后恢复原线程身份。备份流包含 SACL，覆盖编辑、文件和目录跨卷发布均按同一快照回读。备份描述符带有 SACL 存在或保护标志时，捕获与应用均先核对句柄的完整审计访问权；缺少访问权返回专用权限错误，窗口提示使用具备 Windows 审计权限的身份，源与旧目标保持。该检查覆盖受保护、未受保护及继承规则。系统可能把不可读规则返回为空 ACL，因此具有空 SACL 的条目沿同一权限要求处理；SACL 缺席的普通可读描述符继续沿既有路径。账户特权和进程令牌保持原设置。普通身份的特权授权搬运转入后续专项；当前权限边界见主计划 §4／§192。
- Windows 应用元数据时沿当前线程或进程身份复制临时线程令牌，按现有授权启用 `SeRestorePrivilege`，供系统备份接口还原外部所有者 SID。作用域覆盖元数据应用，退出后恢复原线程身份；进程令牌保持原设置。缺少该特权时继续由已有访问权决定应用结果，外部所有者设置失败沿文件事务保留源与旧目标。修复及独立宿主专项见主计划 §190。
- Unix 捕获权限位、uid／gid 与全部可读扩展属性；Linux 的 POSIX access／default ACL 随扩展属性保留，macOS 扩展 ACL 走描述符 ACL API。应用时保留完整快照，无法设置或回读不一致时停止发布。
- 复制／移动在建立文件日志和暂存前，除规范路径包含关系外，按精确文件系统身份核对源、目标及相关祖先。硬链接、共享和挂载别名指向同一条目或包含目录时返回 `FILE_PATH_CONFLICT`，保留两侧身份与内容；文件页审计提供选择独立位置的建议。
- 文件复制暂存在记录元数据版本前重新打开并同步；生成内容的专用暂存只写入一次，分块期间响应取消和短写，部分写入失败按打开句柄的身份清理；策略与路径检查位于打开、元数据应用和发布边界。独占复制先关闭写句柄，再应用权限／扩展属性，并在完成属性写入后重新打开进行正文摘要与路径版本校验。重新打开核对身份、大小、权限位及 uid／gid，最终校验句柄使用只读访问。Linux 按文件系统类型识别 CIFS／SMB2 并直接走既有独占复制发布路径，避开硬链接别名创建时的租约时间戳刷新；元数据、正文、路径版本及恢复检查继续生效。双宿主默认延迟关闭下的完整结果见主计划 §194—§195。
- 目录在子项创建后恢复元数据；Unix 的私有暂存目录捕获快照后开放自身清理权限，发布目标恢复原权限。硬链接发布沿既有身份，独占复制发布重新应用快照。已有写入、复制、恢复及配置文件发布共用此边界。应用前后复查路径身份和正文版本，拒绝接纳期间被其他程序替换的目标。
- 目录／文件搬运及全量恢复的旧目标保护区、发布检查点和回滚继续由既有文件日志持有，元数据数据体保持在文件自身，归档与恢复日志只记录文件身份。普通权限、审计访问、路径别名、SMB／CIFS 与失败恢复的已有验证继续保留。专用存储扩展已撤回，当前能力以主计划 §4／§202 为准。

原生契约测试入口：`bun run test:file-metadata`；持有审计特权的环境追加运行 `bun run test:file-metadata -- -- audit_tests --ignored`，核对完整 SACL、缺少审计访问权时的受保护策略停止、SACL 缺席的普通元数据成功及嵌套线程身份恢复，覆盖受保护、未受保护和继承审计规则。非 ACL 卷专项先将隔离 FAT32／exFAT 目录以平台路径分隔符写入 `AIO_FILE_METADATA_NON_ACL_ROOTS`，再运行 `bun run test:file-metadata -- -- imports_non_acl_files_and_directories_with_destination_security --ignored`。后台文件测试使用同一随包 ABI，覆盖正式发布、非硬链接回退和失败保留。

外部所有者专项入口：在持有 `SeRestorePrivilege` 的 Windows 身份下运行 `bun run test:file-metadata:foreign-owner`。运行器重建并隔离加载当前 Node-API 产物，通过系统 API 准备外部 SID 的文件／目录，调用正式文件工具，再独立回读所有者、组、DACL、正文和二进制备用流；同时核对来源身份及进程特权。结果和样例保存在 `.tmp/file-metadata-foreign-owner/`。该专项使用独立 Bun 宿主，测试宿主权限差异见 §190。
