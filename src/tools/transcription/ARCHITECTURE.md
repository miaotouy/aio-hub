# 多模态转写管理 (Transcription): 架构与开发者指南

> 最后更新：2026-11-10

本文档旨在深入解析 `transcription` 工具的内部架构、设计理念和数据流，为后续的开发和维护提供清晰的指引。

## 当前后台交接边界

- **共享配置**：Bun 的 `src/backend/transcription/settings.ts` 持有 `transcription/config.json`。直接 RPC `transcriptionSettings.read/save` 使用预期版本和持久操作身份保存；跨窗口广播 `transcription-settings://changed`，窗口通过 `settings-state.ts` 维护版本化草稿、自动保存、重试与显式重载。
- **兼容与恢复**：旧配置按当前字段补齐默认值，首次保存备份原字节；保留未知扩展字段，重置会清除已移除的可选设置。配置读取、保存和归档恢复共享作用域，恢复完成后通知窗口重新读取。
- **聊天转写**：后台 `ChatTranscriptionTasks` 持有持久任务和接受时配置快照，`ChatTranscriptionRuntime` 执行识别；发送前准备等待资产结果发布后组装上下文。窗口草稿只影响编辑投影；Agent 资产描述读取后台已保存绑定。
- **独立工作台**：下文的 Store、Manager 与页面任务队列仍描述现有工作台路径。页面任务持久化及公开转写命令的进一步交接见[整体施工计划](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md)。

## 1. 核心概念 (Core Concepts)

`transcription` 工具的核心设计旨在弥合多模态资产（图片、音频、视频、PDF）与纯文本模型（或需要文本描述的场景）之间的鸿沟。

### 1.1. 任务驱动架构 (Task-Driven Architecture)

转写过程被抽象为一系列异步执行的**任务 (TranscriptionTask)**。

- **状态流转**: 任务经历 `pending` -> `processing` -> `completed`/`error` 的状态生命周期。
- **持久化**: 任务状态存储在 `transcriptionStore` 中，而最终的转写文本作为资产的“衍生数据 (Derived Data)”持久化在文件系统和数据库中。
- **重试机制**: 支持自动和手动重试，应对网络抖动或模型服务异常。

### 1.2. 插件化引擎 (Pluggable Engines)

系统采用策略模式，通过 `ITranscriptionEngine` 接口支持多种模态的转写实现：

- **ImageEngine**: 处理图片转写。支持**智能切图 (Image Slicer)**，能自动识别超长图并进行切分，避免模型丢失细节。支持 OCR 纯文字提取及分批处理，批次配置由转写设置和任务类型共同决定。
- **AudioEngine**: 处理音频转写。双路径：
  - **多模态 chat 路径（默认）**：直接利用多模态模型的语音识别能力，音频作为 `input_audio` 内容上传。
  - **专用 STT 路径**：当所选模型具备 `capabilities.asr`（如 audio.cpp ASR 模型）时，走 OpenAI 兼容的 `/v1/audio/transcriptions` (Whisper 风格 multipart) 专用端点；非 WAV 输入会先经 ffmpeg (`pcm_s16le`) 转换为 WAV（audio.cpp 仅接受 WAV 上传）。桌面 `useLlmRequest` 将该请求提交给应用后台，使用独立 `transcription` 路由；引擎提交资产文件引用，native 网络策略同样由宿主流式上传。后台持有物理/虚拟主备、Key、取消与诊断，返回正文及可选语言/时长/分段；工作台队列、FFmpeg 调度和衍生数据写入仍由现有 Manager 管理。
- **VideoEngine**: 处理视频转写。集成 **FFmpeg** 管道，支持对大视频进行自动压缩、抽帧或降采样，以平衡转写质量与 Token 消耗。
- **PdfEngine**: 处理文档转写。支持原生 PDF 解析（若模型支持）或自动转换为图片序列进行视觉转写。支持 OCR 纯文字提取及分批处理，批次配置由转写设置和任务类型共同决定；批处理结果汇入统一的 `TranscriptionTask`，不绕过任务状态机。

### 1.3. 统一调度器 (Unified Manager)

`useTranscriptionManager` 是系统的指挥中心，负责：

- **并发控制**: 限制同时进行的转写任务数，防止资源耗尽。
- **速率限制 (Rate Limiting)**: 遵循模型提供商的频率限制，支持执行延迟配置。
- **临时文件管理**: 自动清理转写过程中产生的中间文件（如压缩后的视频）。

## 2. 核心组件与数据流

### 2.1. 逻辑分层

- **Presentation (展示层)**: `transcription.presentation.ts` 登记工作台、导航和资产菜单；聊天执行通过后台转写服务接入。
- **Store (状态层)**: `transcriptionStore.ts` 维护工作台任务队列，并消费共享配置编辑投影。
- **Manager (调度层)**: `useTranscriptionManager.ts` 执行任务队列的调度逻辑。
- **Engines (执行层)**: 各模态引擎负责具体的 LLM 请求构建和数据转换。

各引擎的 LLM 回复统一通过 `utils/text.ts` 的 `cleanLlmOutput` 清理思考链，并检查开头前三行：同时命中“以下／下面是／为”起手式与“转写／转录”关键词的说明行会被剔除。图片与 PDF 分批处理在每批回复合并前执行清理，正文从原始第四行起保持原样。

### 2.2. 视频处理管道 (Video Processing Pipeline)

视频转写是复杂度最高的部分，涉及前后端协同：

1.  **前端检测**: `VideoTranscriptionEngine` 检查视频大小。
2.  **后端压缩**: 若超过阈值，调用 Rust 命令 `compress_video`。
3.  **FFmpeg 执行**: 后端调用系统 FFmpeg 执行压缩（支持 `auto_size` 预设，自动计算比特率）。
4.  **结果回传**: 前端获取压缩后的临时文件进行 Base64 编码并发送给 LLM。

### 2.3. 资产衍生数据系统 (Derived Data System)

转写结果不直接存储在任务对象中，而是集成到资产管理系统：

- **存储路径**: `derived/{type}/{date}/{assetId}/transcription.md`
- **元数据同步**: 通过 Rust 命令 `update_asset_derived_data` 将转写路径和模型信息记录到数据库。
- **快速复用**: 再次请求同一资产的转写时，系统会优先尝试从衍生数据中读取，实现“秒开”。

## 3. 跨模块交互

### 3.1. 与 LLM Chat 的协作

转写工具作为 `llm-chat` 上下文管道中的一个重要插件：

1. 后台发送前准备读取已保存转写配置，查询或提交持久转写任务。
2. 转写任务发布衍生数据及资产元数据，失败状态与重试决定由后台持有。
3. 上下文管道读取已发布的正文与缓存，纳入模型请求。

## 4. 关键类型定义

- **`TranscriptionTask`**: 描述一个转写任务，包含资产引用、状态、重试次数和结果路径。
- **`TranscriptionConfig`**: 全局配置，包括并发数、FFmpeg 路径、各模态的默认模型和 Prompt。
- **`EngineResult`**: 引擎执行的标准化输出，包含文本内容和空值警告。

## 5. OCR 批处理与作业协议集成

图片和 PDF 引擎通过批处理适配层执行 OCR 纯文字提取，每批结果汇入统一的 `TranscriptionTask`，由同一任务状态机负责取消、失败和重试。

Smart OCR 通过结构化作业协议和稳定 contribution point 提供插件能力；`transcription` 的图片/PDF 引擎只通过适配层消费该能力，插件诊断和配置迁移不得散落在具体 UI 组件中。

新增 OCR 引擎时，应同时验证批次失败、取消、重试以及结构化作业结果到衍生数据的映射，避免只验证单次请求成功路径。

## 6. 开发者指南

### 6.1. 添加新引擎

1.  在 `engines/` 下创建新的实现类，继承 `ITranscriptionEngine`。
2.  在 `useTranscriptionManager.ts` 的 `engines` 数组中注册该实例。
3.  在 `types.ts` 的 `TranscriptionConfig` 中添加对应的配置项。

### 6.2. 调试转写任务

- 使用 `TranscriptionWorkbench` 组件可以直观地查看任务队列和错误日志。
- 开启 `logger` 的 `debug` 级别，可以观察任务调度的详细过程和 LLM 的原始响应。
