# Asset Manager: 架构与开发者指南

本文档旨在解析 Asset Manager 工具的内部架构、设计理念和数据流，为后续开发提供清晰的指引。

## 1. 核心概念

Asset Manager 是应用的**中央资产管理中心**，提供统一的资产存储、索引、查询和去重功能。

### 1.1. 统一资产管理 (Unified Asset Management)

资产查询与管理操作通过共享后台服务统一受理，`useAssetManager` 提供窗口内的列表投影和交互状态，各工具复用同一资产目录。

- **统一存储**: 所有工具的资产都保存到统一的资产根目录。存储根按以下规则解析（见 `get_asset_base_path`，[`src-tauri/src/commands/asset_manager.rs`](../../../src-tauri/src/commands/asset_manager.rs)）：
  1. 优先读取应用设置（`$APPDATA/app-settings/settings.json`）中的 `customAssetPath`；该字段存在且非空时，直接以其作为资产根，目录不存在会自动创建。
  2. 未配置或字段为空时，回退到应用数据根下的 `$APPDATA/assets/` 目录。
  - 资产根目录切换后，索引与文件都跟随新的根目录，旧根目录中的既有资产不会自动迁移。
  - 前端可在「设置 → 通用 → 资产存储」中修改该路径（见 [`src/views/Settings/general/AssetSettings.vue`](../../views/Settings/general/AssetSettings.vue)）。
- **索引相对位置**: 中央索引固定位于资产根下的 `.catalog/assets.jsonl`（即 `$ASSET_ROOT/.catalog/assets.jsonl`），随资产根一同切换。
- **自动去重**: 基于文件哈希值进行重复文件检测，相同文件只存储一次。
- **来源追踪**: 记录每个资产的来源模块（如 `llm-chat`）和来源类型（如 `local`, `clipboard`, `generated`）。
- **多媒体元数据提取**:
  - **视频缩略图**: 自动截取视频文件的第一帧作为预览图。
  - **音频封面**: 利用 `lofty` 库从音频文件（如 MP3, FLAC）中提取内嵌的专辑封面。
  - **音频波形采样**: 利用前端 Web Audio API (OfflineAudioContext) 在浏览器端离线解码音频文件，提取低分辨率波形采样数据（100 个 0-255 的整数点），持久化到资产元数据中。详见 [`src/utils/audioSampler.ts`](../../utils/audioSampler.ts)。

### 1.2. 存储根与索引布局 (Storage Root & Index Layout)

资产管理器通过后台查询 `get_asset_base_path` 统一取得宿主解析的资产根目录，前端不自行拼接固定的 `$APPDATA/assets/` 路径：

- 如果应用设置中的 `customAssetPath` 存在且非空，则优先使用该路径作为资产根，并在需要时创建目录。
- 如果未配置有效的 `customAssetPath`，则使用应用数据根下的 `assets` 目录作为默认资产根。
- 索引文件相对资产根的位置固定为 `.catalog/assets.jsonl`，即 `$ASSET_ROOT/.catalog/assets.jsonl`。导入、查询、去重和重建索引均基于当前解析出的资产根；更改自定义路径不会自动迁移旧根目录中的文件和索引。

### 1.3. 后台索引所有权

窗口通过 `backend-assets-client.ts` 调用共享后台。Electron 的目录、JSONL／月度索引、导入及筛选排序由 `src/background-runtime/assets/` 中的 Bun 所有者执行；Main 通过 `AssetRuntimeClient` 访问同一目录，保留媒体检查与系统回收站能力。Tauri 暂由 `src-tauri/src/commands/asset_manager.rs` 持有目录，通过私有宿主端口接入共享管理服务。两端沿用同一组前端命令和存储格式。

- **核心优势**:
  - **高性能**: 通过读取资产根下 `.catalog/assets.jsonl` 索引文件到内存中进行快速筛选和排序。
  - **准确性**: 直接操作文件系统元数据，保证数据一致性。
- **查询接口**: 列表、单条、分页、统计、重复文件扫描与根目录使用 `tools.query`，结果保持临时投影。
- **管理任务**: 导入、来源关联、删除、缩略图、波形、附属数据和索引重建使用 `tools.submit` 与持久回执；按哈希查找可附带来源写入，也按管理任务受理。观察者断开后已接受的任务继续执行，相同操作身份返回原回执。原始字节、缩略图和附属正文关闭任务请求摘要。
- **执行边界**: `src/backend/assets/management.ts` 负责受理与写任务串行化。Electron 的管理、旧内容命令、后台生成与转写发布直接进入同一 Bun 目录队列；转写发布在一次目录持有内核对当前资产及衍生路径。Tauri 继续通过限定命令的 `context.assets.manage` 使用现有 Rust 目录，待原生消费者交接后再切换。
- **取消与退出**: 排队写任务在开始时复检取消，已开始的目录操作持有队列直到实际完成。Electron Main 等待备份客户端回执，Bun 先排空本地备份编排再关闭资产服务，最后 Main 关闭 Native Recall；退出期间继续承接媒体、回收站与备份包／数据库叶子操作及其回执。Tauri 写任务返回前确认 Catalog 落盘，退出时等待已接受的原生资产操作。
- **备份编排**: Electron 使用 `src/background-runtime/recall/backup.ts`，在 Bun 进程内直接持有整段目录队列。导出、已有资产关联及恢复使用固定根快照，普通读写与根切换排队等待；显式失败后还原索引和来源，只清理本次创建的文件。Main 的 `RecallBackupClient` 只保存退出等待位；私有备份控制有独立并发预算，目录读者排满时仍能按发起窗口取消批量导出。
- **备份中断**: 数据库提交由 Native 完成。活跃 Bun 收到提交连接中断时保留已恢复资产，并提示核对恢复结果；Worker 崩溃也保留已写目录数据。Main 等待旧代际已接受的原生工作完成后清理备份会话及暂存文件，清理成功后才启动下一代 Worker；清理失败要求重启。显式失败回滚已覆盖，数据库／文件的崩溃原子恢复仍待统一事务日志。
- **内容交付**: 二进制、Base64 和资产协议 URL 沿用专用内容端口；文档预览继续复用共享文档服务。导入进度沿用领域事件，任务页提供可重连的状态和结果。

### 1.4. 多维度分组与筛选 (Multi-dimensional Grouping & Filtering)

支持灵活的数据组织方式，便于用户快速定位资产。

- **分组维度**: 支持按 **月份**、**类型**、**来源** 和 **来源模块** 对资产进行分组。
- **筛选条件**: 可按文件类型、来源模块、搜索关键词等进行精确筛选。

## 2. 架构概览

- **State (`useAssetManager`)**: 窗口列表、统计信息和交互投影；文件管理调用经共享后台客户端提交。
- **View (`AssetManager.vue`)**: 负责 UI 渲染，包括网格/列表视图、筛选器和分组器。
- **Backend (`src/backend/assets/management.ts`)**: 管理查询与持久任务，执行前检查服务状态及取消，管理后台写队列。
- **Catalog**: Electron 的文件、索引、查询、去重与备份目录事务由 Bun 持有；Tauri 仍使用 Rust 目录。两端原有数据格式与存储根规则沿用原样。
- **DocumentViewer (`src/components/common/DocumentViewer.vue`)**: 负责资产管理器中的文档预览；资产管理器提供资产文件路径、文件名和 MIME 类型提示，不重复实现文档解析与渲染。
- **DocumentConversionSettingsDialog**: 负责承接文档转换设置，并将配置持久化到资产管理器配置；转换程序选择、路径、超时和隔离配置由共享文档查看/转换流程使用。

### 2.1. 文档预览与转换边界

`AssetManager.vue` 通过共享组件 `DocumentViewer` 在预览弹窗中处理文档资产，并通过 `DocumentConversionSettingsDialog` 管理文档转换设置。资产管理器的职责是提供资产上下文和配置入口，文档格式识别、解析、渲染及需要时的本机转换由共享文档查看器与转换服务负责。

当前支持的文档范围包括 Markdown、HTML、PDF、DOCX、WPS、OpenDocument 文本文档（ODT、OTT、FODT）和代码。WPS 按内容识别：可直接复用 DOCX 渲染的 OOXML 内容直接预览，二进制或 RTF 兼容格式通过配置的本机转换程序生成 DOCX 预览；原始资产保持只读，转换副本不替代原文件。OpenDocument 文本文档由共享查看器解析正文、样式、列表、表格和内嵌图片；复杂分页与排版以办公软件中的显示为准，加密或损坏文件显示错误。

## 3. 数据流：导入一个新资产

```mermaid
sequenceDiagram
    participant Tool as 其他工具
    participant UI as 窗口资产客户端
    participant Backend as 共享后台任务
    participant Catalog as 资产目录所有者
    participant FS as 文件系统
    Tool->>UI: importAssetFromBytes(buffer, options)
    UI->>Backend: 提交管理任务与操作身份
    Backend-->>UI: 持久任务回执
    Backend->>Catalog: 私有管理端口执行导入
    Catalog->>FS: 校验、哈希查重、保存文件与索引
    FS-->>Catalog: 写入完成
    Catalog-->>Backend: 完整资产结果
    Backend-->>UI: 可重连的完成状态与结果
    UI-->>Tool: 返回 asset 对象
```

## 4. 核心逻辑

- **无限滚动**: 使用共享 `useScrollPagination` 处理分页。首屏加载一页，页面激活且用户向下滚动接近底部时追加；请求期间去重，数据耗尽后停止追加。
- **重复文件扫描**: 通过 `find_duplicate_files` 命令扫描所有文件的哈希值，找出重复项并计算可节省的空间。
- **配置持久化**: 用户的视图偏好（如视图模式、分组方式、排序规则）会自动保存，并在下次启动时恢复。

## 5. 未来展望

- **性能优化**: 当前索引机制（读取 `.catalog/assets.jsonl` 到内存）在资产超过10万个时可能遇到瓶颈。未来应考虑将索引迁移到 SQLite 数据库，以提升大规模数据集下的查询性能。
- **视频处理**: 改进视频缩略图的生成速度和效率。

## 6. Electron / Bun 实现补充（2026-11-08）

- Recall 包格式、快照、冲突核对、暂存与数据库提交会话统一到 `src-tauri/src/recall/backup_sessions.rs`，由 Native Addon 与 Tauri 适配。私有 `context.recall.backup` 限定命令及字段，生命周期重置仅供宿主使用。Tauri 已接会话端口与读模型替换，公开备份和资产目录将在原生消费者共同交接时切换。

- Bun Worker 统一按目录队列处理管理任务、Native 内容访问、生成资产、转写和 Recall 备份。JSONL 使用原子替换并在调用返回前保存；自定义根变化时切换索引，备份期间固定原根。`electron/asset-manager.ts`、`asset-store.ts` 与 `asset-mime.ts` 仅保留共享实现的导出。
- 兼容旧版 sourceModule/originType 字段并迁移为 origins。当前月去重同时识别 sha256 和 originalSha256，来源按 sourceModule 去重。
- 图像尺寸和方形缩略图由 nativeImage 提取；音频时长、封面由已有音乐元数据解析器处理；波形继续由前端采样后写回。
- 查询覆盖登记资产及其来源，list_all_assets 可发现标准存储目录中的缺失条目；重建保留已登记的自定义子目录和元数据。
- 路径检查覆盖相对穿越与真实祖先链接。移入回收站失败时保留条目用于重试；衍生数据清理保护原始资产和内部索引。
- Electron 名称排序按 asc/desc 的字段语义执行；旧 Rust 比较器在名称字段上的方向差异已记录，后续统一跨宿主排序表现。
- 文档转换由 `src/background-runtime/documents/document-converter.ts` 承接检测、配置读取、路径导入预处理与旧文档预览；支持 LibreOffice、Microsoft Office COM、AbiWord 和 macOS textutil。DOC/PPT/XLS 分别转为 DOCX/PPTX/XLSX，PPT/XLS 由 LibreOffice 或 Microsoft Office 处理。
- WPS 按容器识别 OOXML、未加密 Word CFB 或 RTF；转换副本使用真实格式扩展名，源文件保持原样。其他或加密结构按原格式保存并提示另存为 DOCX；现代 WPS 预览直接复制为 DOCX。CFB 判别复用 `cfb` 库。
- 转换前用原始 SHA-256 去重，转换后分别保存 `sha256` 与 `originalSha256`，进度事件携带转换后文件名。原格式资产在启用转换器后再次导入会补做转换，同时保留原资产；之后优先复用已完成转换的条目，避免反复启动转换器。此处补齐旧 Rust 原格式去重可能阻断重新转换的恢复路径。
- 转换使用独立工作目录；进程无 shell 插值、有超时与输出上限，失败时清理输出及临时资源。LibreOffice 使用独立配置目录并将宏安全级别设为最高；Office COM 禁用宏，按本次拥有的进程 PID 与创建时间清理，遇到已打开的 PowerPoint 窗口时提示关闭后重试。
- 缺少或禁用转换器时保留原格式并返回可行动提示；已启动转换器但生成失败时中止导入。预览返回应用工作目录中的独立文件，供后续读取。实施验证与各平台范围见[Electron 缺口补齐待办](../../../docs/Plan/electron-feature-gap-execution.md)。
