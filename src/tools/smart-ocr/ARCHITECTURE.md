# Smart OCR: 架构与开发者指南

本文档旨在解析 Smart OCR 工具的内部架构、设计理念、数据流以及插件扩展机制，为后续开发和维护提供清晰的指引。

> 最后更新：2026-11-12

---

## 契约归属

- [`shared/ocr/types.ts`](../../shared/ocr/types.ts) 定义引擎配置、结果、切图与历史数据，[`shared/ocr/platform.ts`](../../shared/ocr/platform.ts) 定义识别输入、取消／进度与插件扩展，云服务配置位于 [`shared/ocr/cloud.ts`](../../shared/ocr/cloud.ts)。
- 图片块以泛型携带宿主资源；页面 [`types.ts`](./types.ts) 将资源特化为 HTML Canvas，并保留上传图片的 File 与 HTMLImageElement。Bun 使用自身图片资源，共享执行契约由双方消费。
- 云服务与 API 请求编辑器共用 [`shared/http/request-template.ts`](../../shared/http/request-template.ts) 中的 HTTP 方法及模板变量定义。插件 SDK 的平台服务聚合入口继续公开既有类型。

## 1. 核心概念

Smart OCR 是一个多引擎、智能化的图片文字识别工具，旨在为用户提供在不同场景下最优的 OCR 解决方案。

### 1.1. 多引擎架构 (Multi-engine Architecture)

为了平衡成本、性能、隐私和准确率，工具集成了五种能力互补的 OCR 引擎：

- **Tesseract.js**: 开源、纯前端运行的引擎，适合完全离线和零成本场景，但对复杂排版和手写体准确率一般。
- **Windows Native OCR**: 调用 Windows 系统原生 API，速度极快、准确率高、完全本地运行且零成本，但仅限 Windows 平台。
- **VLM (视觉语言模型)**: 调用多模态大模型（如 GPT-4o、Claude 3.5 Sonnet 等），准确率极高，尤其擅长处理复杂布局、手写体、表格和公式，但存在网络开销和 API 成本。
- **云端 OCR**: 对接专业的云服务（如阿里云、腾讯云、百度云等），提供高准确率和稳定性的商业级服务。
- **Plugin (插件引擎)**: **[新增]** 接入 AIO Hub 插件系统，允许第三方插件（如本地 PaddleOCR、EasyOCR、或自定义 OCR 服务）作为引擎动态注册并无缝接入。

### Windows 原生 OCR 宿主实现

Tauri 与 Electron 共用 `src-tauri/src/ocr.rs` 的 WinRT 解码与识别实现。Tauri command 使用阻塞任务适配；Electron 经 `electron/image-capture.ts` 和 N-API `ImageCaptureRuntime` 调用同一核心。可用性检查与识别均在工作线程初始化/释放 WinRT apartment，优先使用简体中文引擎，缺少时尝试用户语言配置。

输入支持 PNG/JPEG 等图片 data URL 与原始 base64，编码请求和解码数据分别限制为 44 MiB、32 MiB；分配位图前校验系统 OCR 最大边长。WinRT 操作具有取消和 30 秒总期限。返回 `{ text, confidence }`，其中 `confidence: 0.95` 保留历史契约，属于固定兼容值。

Electron 每窗口/文档串行处理截图与 OCR，全应用最多同时执行 2 个原生操作；单窗口接受至多 2 个未结束请求，全应用至多 8 个。参数接收时快照，刷新、渲染进程退出、关窗和应用退出取消所属任务并丢弃迟到结果。前端主动取消沿用 AbortSignal，当前原生调用返回后由引擎适配器过滤结果。

### 1.2. 智能切图算法 (Intelligent Slicing Algorithm)

针对长截图（如手机聊天记录、网页长图），内置了一套智能切图算法，能在 OCR 前自动将长图分割为多个逻辑块，避免因单张图片过大导致引擎识别模糊或超出大模型 Token 限制。

- **触发条件**: 当图片的长宽比超过预设阈值（如 `aspectRatioThreshold: 2`）时自动触发。
- **算法逻辑**:
  1. 按最多 256 行的原图条带绘制到临时 Canvas，逐段分析后释放像素缓冲。
  2. 逐行扫描像素，按标准灰度公式（`0.299R + 0.587G + 0.114B`）计算每行的灰度方差，方差越小表示该行颜色越单一（越可能是空白行）。
  3. 用 **Otsu 阈值** 在方差分布中自动定位背景（空白行）与内容（文字行）的分界：将方差离散化到 256 级直方图，遍历候选阈值取使类间方差最大的分界，相比固定比例/中位数阈值，不依赖空白行占比，也不会被页面边框或底噪抬高的背景基准干扰。
  4. 在满足 `minBlankHeight` 的空白横带中间（按 `cutLineOffset` 偏移）进行切割，生成 `ImageBlock` 数组。

**Otsu 阈值与灵敏度参数 `blankThreshold` 的关系**：Otsu 得到的是「背景/内容」的客观分界，而 `blankThreshold` 作为该阈值的灵敏度系数对判定进行微调——实际空白判定阈值取 `max(Otsu阈值 × blankThreshold, 背景基准 + 内容基准差 × 1%)`。`blankThreshold` 越小判定越严格（更多行被划为内容、切割更少），越大判定越宽松（更多行被划为空白、切割更密）；下限保障背景基准高于 0（如页面边框）时空白行仍可被识别。`cutLineOffset` 取 `-1`（向上）、`0`（居中）到 `1`（向下）决定切割线落在空白带内的位置。

共享规划模块为 [`utils/imageSlicing.ts`](./utils/imageSlicing.ts)，输出连续覆盖原图的区域列表；[`useImageSlicer`](./composables/useImageSlicer.ts) 将区域适配为 OCR 的 Canvas/Data URL 图片块。Chat 发送长图复用相同规划算法，逐片二进制编码后执行各自的缩放与压缩。Chat 与 OCR 的切图配置分别保存。

- **核心优势**: 显著提高了长截图和非标准布局图片的 OCR 识别准确率，同时支持用户在界面上微调或手动添加/删除切割线。

### 1.3. 批量处理与并发控制 (Batch Processing & Concurrency Control)

支持多图片批量处理，并为不同的引擎设计了相应的并发与调度策略：

- **本地引擎 (Tesseract)**: 利用 `Promise.all` 配合多 Web Worker 进行并行处理，充分利用多核 CPU。
- **原生引擎 (Native OCR)**: 采用串行队列处理，避免高频并发调用 Windows 原生 API 导致系统过载或冲突。
- **VLM 引擎**: 实现了专门的**并发控制器**，允许用户配置并发请求数（`concurrency`）和请求间隔（`delay`），以避免超出大模型 API 的速率限制（Rate Limit）。
- **插件引擎 (Plugin)**: request 模式兼容既有插件；API v3 job 模式将提交确认与任务终态分离，由插件内部排队分片，并通过 `jobId` 关联进度、完成、失败与取消事件。Smart OCR 以无进度超时管理长任务。

---

## 2. 架构设计

历史记录通过 `toolHistory.call` 交给共享后台 `ToolHistoryRepository`，沿用 `smart-ocr/history-index.json` 与 `history/{id}.json`。同一索引队列串行维护多个窗口的写入和删除，已有索引读取失败时停止修改。详情与索引各自原子替换，删除先发布索引，再清理详情；同一图片还有其他 OCR 历史时保留资产来源，最后一条记录删除后再释放。清理失败记录到后台日志，已接受的索引变更继续有效。

Smart OCR 采用"页面工具 + 平台能力层"的混合架构。核心 OCR 能力集中在 [`platform/`](src/tools/smart-ocr/platform/) 目录下，作为对内对外可复用的 OCR 域能力层；UI 和状态管理保留在页面层。重构历史见 [`docs/Plan/`](docs/Plan/)。

```
┌──────────────────────────────────────────────────────────────────┐
│                     UI 交互层 (Vue Components)                   │
│  [SmartOcr.vue] [ControlPanel.vue] [PreviewPanel.vue] ...        │
└─────────────────────────────────┬────────────────────────────────┘
                                  │ 触发 Action / 监听状态
┌─────────────────────────────────▼────────────────────────────────┐
│                      状态管理层 (Pinia Store)                    │
│  [useSmartOcrStore] (管理图片、切图线、OCR结果、全局配置)        │
└─────────────────────────────────┬────────────────────────────────┘
                                  │ 调用 / 驱动
┌─────────────────────────────────▼────────────────────────────────┐
│                    业务编排层 (Runner Composable)                │
│ [useSmartOcrRunner] (编排、切图、识别、重试、历史记录、零拷贝)   │
└─────────────────────────────────┬────────────────────────────────┘
                                  │ 调度
┌─────────────────────────────────▼────────────────────────────────┐
│              OCR 平台能力层 (platform/)                          │
│  ┌────────────────────────────────────────────┐                  │
│  │  引擎调度器 [platform/runner.ts]           │                  │
│  │  (根据引擎类型分发到具体实现)              │                  │
│  └──────┬────────────────────┬────────────────┘                  │
│         ▼                    ▼                                   │
│  ┌───────────────┐    ┌──────────────┐                           │
│  │ 内置引擎适配  │    │ 外部引擎接入 │                           │
│  │ built-in-     │    │              │                           │
│  │ engines/      │    │ cloud/       │  (云端 OCR)               │
│  │ (tesseract,   │    │ plugin-      │  (插件引擎适配)           │
│  │  native, vlm) │    │ engine.ts    │                           │
│  └───────────────┘    └──────────────┘                           │
│  ┌──────────────────────────────────────────────────┐            │
│  │ 扩展发现 [extension-registry.ts]                 │            │
│  │ (扫描插件 ocr-engine contribution)               │            │
│  ├──────────────────────────────────────────────────┤            │
│  │ 类型与适配器 [types.ts, adapters/image-input.ts] │            │
│  │ (OcrImageInput 标准输入, path/dataUrl 适配)      │            │
│  └──────────────────────────────────────────────────┘            │
└─────────────────────────────────┬────────────────────────────────┘
                                  │ 跨进程 IPC / executor
                                  ▼
                          ┌────────────────────┐
                          │  AIO Hub 插件 /    │
                          │  Tauri Sidecar     │
                          │ (如 PaddleOCR)     │
                          └────────────────────┘
```

### 2.1. 各层职责说明

#### 1. UI 交互层 (UI Layer)

- [`SmartOcr.vue`](src/tools/smart-ocr/SmartOcr.vue): 工具主入口，负责整体布局和生命周期管理。
- [`ControlPanel.vue`](src/tools/smart-ocr/components/ControlPanel.vue): 引擎选择、参数配置（切图阈值、并发数、提示词等）。
- [`PreviewPanel.vue`](src/tools/smart-ocr/components/PreviewPanel.vue): 图片预览、切图线可视化交互（支持手动拖拽、添加、删除切图线）。
- [`ResultPanel.vue`](src/tools/smart-ocr/components/ResultPanel.vue): 识别结果展示，支持单块编辑、忽略、一键复制、重新识别。

#### 2. 状态管理层 (State Management)

- [`useSmartOcrStore`](src/tools/smart-ocr/stores/smartOcr.store.ts): 基于 Pinia。统一管理所有响应式状态，包括上传的原始图片、计算出的切图线、切图后的图片块、OCR 识别结果、当前引擎配置以及处理状态。

#### 3. 业务编排层 (Business Orchestration)

- [`useSmartOcrRunner`](src/tools/smart-ocr/composables/useSmartOcrRunner.ts): 核心业务流控制器。负责：
  - 载入与持久化本地配置。
  - 调度 [`useImageSlicer`](src/tools/smart-ocr/composables/useImageSlicer.ts) 进行图片切割。
  - 驱动 [`useOcrRunner`](src/tools/smart-ocr/platform/runner.ts) 执行识别。
  - 实现单块重试、失败块批量重试机制。
  - 结合 [`useAssetManager`](src/composables/useAssetManager.ts) 将图片导入为系统资产，并通过 [`useOcrHistory`](src/tools/smart-ocr/composables/useOcrHistory.ts) 保存识别历史。

#### 4. OCR 平台能力层 (Platform Layer)

位于 [`platform/`](src/tools/smart-ocr/platform/) 目录下，是对内对外可复用的核心能力层：

- **引擎调度器** — [`platform/runner.ts`](src/tools/smart-ocr/platform/runner.ts): 引擎实例跨调用复用的调度器。根据传入的 `OcrEngineConfig` 类型，将图片块分发给对应的具体引擎实现，并统一输出标准化的 `OcrResult` 格式。`runOcr()` 首先等待 `ensureReady()` 完成就绪检查，再开始识别分发（见 [2.2 初始化与就绪契约](#22-初始化与就绪契约-initialization--readiness-contract)）。
- **内置引擎适配** — [`platform/built-in-engines/`](src/tools/smart-ocr/platform/built-in-engines/): 包含：
  - [`tesseract.ts`](src/tools/smart-ocr/platform/built-in-engines/tesseract.ts): 封装 Tesseract.js 的 Worker 创建、语言包加载和识别逻辑。
  - 桌面端的 Tesseract 语言清单由后台从 `ocr-runtime/languages/` 读取；Tauri 安装包的页面 Worker 和附件转写共用这份语言数据。浏览器开发仍从 Vite 公共资源读取。实时字幕沿用页面 Worker 池；附件转写使用随包的 Node WASM 运行时，保留 SIMD 和通用路径。
  - [`native.ts`](src/tools/smart-ocr/platform/built-in-engines/native.ts): 通过 Tauri IPC 调用 Rust 后端的 Windows 原生 OCR 能力。
  - [`vlm.ts`](src/tools/smart-ocr/platform/built-in-engines/vlm.ts): 封装多模态大模型请求，支持自定义 Prompt 和并发控制。
- **云端 OCR** — [`platform/cloud/`](src/tools/smart-ocr/platform/cloud/): 对接系统全局的云端 OCR 服务配置，包含 `profiles.ts`、`providers.ts`、`runner.ts`，配置契约位于共享 OCR 模块。
- **插件引擎适配** — [`platform/plugin-engine.ts`](src/tools/smart-ocr/platform/plugin-engine.ts): 只按 `pluginId + contributionId` 解析当前贡献点，不持久化方法名。request 模式可由宿主分片；job 模式负责提交确认、事件终态、真实取消、无进度超时和必要的 Sidecar 重启。
- **扩展发现** — [`platform/extension-registry.ts`](src/tools/smart-ocr/platform/extension-registry.ts): 动态扫描并解析已安装插件的 `ocr-engine` 贡献点（contributions），提取支持的模型、语言等元数据，供 UI 渲染选择。
- **标准类型与适配器** — [`shared/ocr/platform.ts`](../../shared/ocr/platform.ts) 和 [`shared/ocr/image-input.ts`](../../shared/ocr/image-input.ts): 定义 `OcrImageInput` 通用标准输入及与 `ImageBlock` 的转换规则，支持 `path`/`dataUrl` 双通道。

### 2.2. 初始化与就绪契约 (Initialization & Readiness Contract)

任何调用方（Smart OCR 页面、实时字幕识别等复用该能力层的工具）在正式识别前都应通过 [`platform/runner.ts`](src/tools/smart-ocr/platform/runner.ts) 的 `ensureReady(config: OcrEngineConfig)` 完成就绪检查。`runOcr()` 内部已首先 `await ensureReady(config)`，识别分发必然发生在就绪之后；也可以单独调用 `ensureReady` 做后台预热，典型用法是工具挂载时预热、正式启动前再次等待。

四种引擎的就绪检查内容与失败行为：

| 引擎类型              | 就绪检查内容                                                                                                              | 失败行为                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Native (Windows)**  | 通过 Tauri 可用性命令（`check_native_ocr_availability`）提前初始化 WinRT OCR 引擎，避免首次识别时冷启动握手阻塞识别队列。 | 检查失败抛出异常，本次识别直接中止，不进入识别分发。                                                                   |
| **Tesseract**         | 复用已初始化的 Worker 池，按所选 `language` 和 `concurrency`（默认 4）确保 Worker 就绪与语言包加载。                      | 语言包加载失败等异常向上抛出，识别中止。                                                                               |
| **Cloud (云端 OCR)**  | 等待云端 Profile 配置加载（`useOcrProfiles`，含去重与缓存），并校验 `activeProfileId` 对应的 Profile 存在且已启用。       | Profile 不存在时抛出"请先添加云端 OCR 渠道"；Profile 未启用时抛出"云端 OCR 服务 \"<名称>\" 未启用"，识别中止。 |
| **Plugin (插件引擎)** | 解析当前 manifest 的 `ocr-engine` 贡献点，执行插件声明的 `startupMethod`（如 `healthCheck`）完成协议握手和所选模型检查。  | 校验或握手失败抛出异常，识别中止；不按方法名回退。                                                                     |

- **VLM 引擎** 无需本地就绪步骤（无状态 HTTP 调用），`ensureReady` 对其直接跳过。
- 所有引擎的就绪状态随引擎实例跨调用复用：重复调用 `ensureReady` 不会重建 Worker 池或重复握手，因此高频调用方（如实时字幕逐帧识别）只需等待就绪而无需关心初始化成本。
- 就绪检查抛出的异常由调用方决定后续行为（提示用户配置、降级引擎或放弃本次任务）；就绪失败时不会产生任何部分识别结果。

---

## 3. 数据流

### 3.1. 标准 OCR 任务生命周期

```mermaid
sequenceDiagram
    participant User as 用户
    participant UI as UI 交互层
    participant Store as Pinia Store
    participant Runner as useSmartOcrRunner
    participant Slicer as useImageSlicer
    participant Dispatcher as useOcrRunner
    participant Engine as OCR 引擎

    User->>UI: 上传图片并点击“开始识别”
    UI->>Store: setProcessing(true)
    UI->>Runner: runFullOcrProcess()

    rect rgb(240, 248, 255)
        note right of Runner: 步骤 1: 智能切图
        Runner->>Store: 获取图片列表
        loop 对每张图片
            Runner->>Slicer: sliceImage(image)
            Slicer-->>Runner: 返回 ImageBlock[] 和 CutLine[]
            Runner->>Store: updateImageBlocks() & updateCutLines()
        end
    end

    rect rgb(255, 245, 238)
        note right of Runner: 步骤 2: 引擎就绪检查、调度与识别
        Runner->>Dispatcher: runOcr(allBlocks, engineConfig)
        Dispatcher->>Dispatcher: ensureReady(engineConfig) (等待引擎就绪，失败则中止)
        loop 识别进度更新
            Dispatcher->>Engine: 识别图片块
            Engine-->>Dispatcher: 返回单块结果
            Dispatcher->>Store: updateOcrResults() (实时更新 UI)
        end
        Dispatcher-->>Runner: 返回最终 OcrResult[]
    end

    rect rgb(240, 255, 240)
        note right of Runner: 步骤 3: 归档与历史记录
        Runner->>Runner: 导入图片至 AssetManager
        Runner->>Runner: 保存历史记录 (useOcrHistory)
    end

    Runner->>Store: setProcessing(false)
    Store-->>UI: 状态更新，呈现最终结果
```

### 3.2. 插件引擎调用机制

```mermaid
sequenceDiagram
    participant Dispatcher as useOcrRunner
    participant Adapter as usePluginOcrEngine
    participant PM as pluginManager (系统服务)
    participant Executor as executor (系统服务)
    participant Plugin as 外部插件进程 (如 Python/Node)

    Dispatcher->>Adapter: runPluginEngine(blocks, config)
    Adapter->>PM: assertPluginReady(pluginId, contributionId)
    note over PM: 校验插件是否安装、启用、未损坏
    PM-->>Adapter: 校验通过 (返回 resolvedPluginId)

    alt executionMode = job
        Adapter->>Plugin: 订阅 progress/completion/failure/cancelled
        Adapter->>Executor: submit(完整 images + jobId)
        Executor->>Plugin: 返回 accepted + jobId
        loop 插件内部有界分片
            Plugin-->>Adapter: progressEvent(jobId, partial results)
            Adapter->>Adapter: 增量合并 OcrResult
        end
        Plugin-->>Adapter: completion/failure/cancelled(jobId)
    else executionMode = request
        loop 宿主按 maxBatchSize 顺序调用
            Adapter->>Executor: execute(当前 images 批次)
            Executor->>Plugin: 跨进程 IPC 调用
            Plugin-->>Executor: 返回当前批次结果
        end
    end
    Adapter-->>Dispatcher: 返回结果
```

---

## 4. 插件引擎接入规范 (Plugin Integration Specification)

任何第三方插件只要在 `manifest.json` 中声明 `ocr-engine` 贡献点，并实现对应的 RPC 方法，即可无缝接入 Smart OCR 工具。

### 4.1. 插件清单声明 (`manifest.json`)

插件需要在 `contributions` 中声明其提供的 OCR 引擎能力：

```json
{
  "name": "paddle-ocr-plugin",
  "contributions": [
    {
      "type": "ocr-engine",
      "id": "paddle-ocr-default",
      "name": "PaddleOCR 本地引擎",
      "description": "基于 PaddleOCR 的本地轻量级 OCR 引擎",
      "method": "submitOcrJob",
      "modelProfiles": [
        { "id": "server", "name": "服务器版 (准确率高)" },
        { "id": "mobile", "name": "移动版 (速度快)" }
      ],
      "defaultModelProfile": "mobile",
      "languages": [
        { "id": "ch", "name": "中英文" },
        { "id": "en", "name": "英文" }
      ],
      "defaultLanguage": "ch",
      "capabilities": {
        "batch": true,
        "batchMode": "plugin",
        "executionMode": "job",
        "maxBatchSize": 4,
        "streamingResults": true,
        "progressEvent": "ocrJobProgress",
        "completionEvent": "ocrJobCompleted",
        "failureEvent": "ocrJobFailed",
        "cancelledEvent": "ocrJobCancelled",
        "cancelMethod": "cancelOcrJob",
        "idleTimeoutMs": 300000
      }
    }
  ]
}
```

### 4.2. 接口契约 (Interface Contract)

#### 1. 输入参数 (`params`)

job 模式下 Smart OCR 一次传入完整任务，由插件按自身能力排队分片：

```typescript
interface PluginOcrJobParams {
  jobId: string;
  images: Array<{
    blockId: string; // 图片块唯一 ID
    imageId: string; // 所属原始图片 ID
    path?: string; // 本地临时路径（零拷贝优先，存在时 dataUrl 为空）
    dataUrl?: string; // 图片的 Base64 DataURL (image/png)，path 不存在时回退
    width: number; // 宽度 (px)
    height: number; // 高度 (px)
    metadata?: Record<string, unknown>; // 扩展元数据
  }>;
  options: {
    modelProfile?: string; // 对应 manifest 中的 modelProfiles.id
    language?: string; // 对应 manifest 中的 languages.id
  };
}
```

#### 2. 作业确认与结果

提交方法立即返回 `{ accepted: true, jobId }`。完成事件的 `results` 使用以下结构：

```typescript
interface PluginOcrBatchResult {
  results: Array<{
    // 向后兼容字段（三选一即可）
    id?: string;
    groupId?: string;
    blockId?: string;
    imageId?: string;
    text: string; // 识别出的文本内容
    confidence?: number; // 置信度 (0 - 1)
    boxes?: Array<{
      // 文字框坐标（可选）
      text?: string;
      confidence?: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }>;
    status: "success" | "error";
    error?: string; // 若 status 为 error，需提供错误信息
  }>;
}
```

#### 3. 增量结果事件

job 模式在每个内部批次完成后推送 `progressEvent`，最终必须发送完成、失败或取消事件之一。取消时插件在不再读取任务临时文件后发送取消终态。

```typescript
interface PluginOcrProgressEvent {
  jobId: string;
  batchIndex: number;
  batchCount: number;
  offset: number;
  completed: number;
  total: number;
  results: PluginOcrBatchResult["results"];
}
```

### 4.3. 配置持久化与旧配置迁移

OCR 配置只持久化稳定事实，方法名与能力不落盘：

```typescript
interface PluginOcrEngineConfig {
  pluginId: string;
  contributionId: string;
  modelProfile?: string;
  language?: string;
}
```

- `name`、`method` 和 capabilities 每次从当前 manifest 解析；找不到显式 `contributionId` 时直接失败，不按方法名回退。
- 旧配置仅在已知映射、唯一匹配方法的 contribution 或唯一 OCR contribution 时自动迁移（见 `platform/config-migration.ts`）；有歧义时要求用户重新选择。
- Smart OCR、实时字幕和窗口自动化共用该迁移器。

---

## 5. 未来展望（AI写的）

- **原生引擎多语言支持**: 当前 Rust 后端的原生 OCR 实现（`windows_ocr`）将识别语言硬编码为 `"zh-Hans"`。后续需要将其参数化，允许前端根据用户选择传递语言代码，以支持多语言识别。
- **版面分析与表格还原**: 引入更先进的版面分析（Layout Analysis）算法，支持将识别出的表格直接导出为 Excel，或保留段落排版导出为 Word。
- **自动倾斜校正**: 在 OCR 预处理阶段增加自动倾斜校正（Deskew）功能，提高拍摄角度偏斜时的识别准确率。
