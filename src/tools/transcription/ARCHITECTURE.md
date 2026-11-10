# 多模态转写管理 (Transcription): 架构与开发者指南

> 最后更新：2026-11-10

本文档旨在深入解析 `transcription` 工具的内部架构、设计理念和数据流，为后续的开发和维护提供清晰的指引。

## 当前后台交接边界

- **共享配置**：Bun 的 `src/backend/transcription/settings.ts` 持有 `transcription/config.json`。直接 RPC `transcriptionSettings.read/save` 使用预期版本和持久操作身份保存；跨窗口广播 `transcription-settings://changed`，窗口通过 `settings-state.ts` 维护版本化草稿、自动保存、重试与显式重载。
- **兼容与恢复**：旧配置按当前字段补齐默认值，首次保存备份原字节；保留未知扩展字段，重置会清除已移除的可选设置。配置读取、保存和归档恢复共享作用域，恢复完成后通知窗口重新读取。
- **聊天转写**：后台 `ChatTranscriptionTasks` 持有持久任务和接受时配置快照，`ChatTranscriptionRuntime` 执行识别；发送前准备等待资产结果发布后组装上下文。窗口草稿只影响编辑投影；Agent 资产描述读取后台已保存绑定。
- **独立工作台**：与聊天共用 `ChatTranscriptionTasks` 的持久任务所有者。公开命令 `transcription.submit/list/get/cancel/hide` 经宿主白名单进入 Bun；工作台与 FFmpeg 入口提交后等待接受回执，各窗口通过版本化读取投影同步状态。
- **命令与迁移**：每个命令窗口用独立提交箱保存不可变请求，落盘成功后才发 IPC。断线或回执丢失沿用原操作身份重试，后台重启后仍可重放。首次导入旧 `transcription/tasks.json` 前备份原字节，旧活动项转为已中断；清理已结束任务只隐藏历史，保留操作回执。
- **结果编辑**：工作台、任务监控、资产菜单和聊天附件通过 `transcription.result.read/save` 读取版本化草稿并保存。资产后台先准备独立正文，再用一次目录替换提交结果指针及回执；读版本包含路径、元数据、正文字节和编辑代。旧草稿遇到新结果时保留内容并提示重载。
- **保存命令**：`result-state.ts` 为每个窗口维护不可变保存箱，操作身份、预期版本及完整正文先落盘，确认回执后清理。保存箱与任务提交箱使用同目录临时文件替换；回执丢失、清理失败及页面刷新沿用原命令。资产目录私有字段保留最近 128 条编辑回执，重放优先于活动任务检查；新编辑在任务接受队列内执行，已有活动任务时拒绝编辑。
- **后续写入边界**：独立工作台删除结果先请求取消并等待执行／发布排空，再调用资产后台删除和隐藏历史；聊天兼容删除仍待合流。跨窗口新提交与结果删除的原子协调、旧正文和未发布正文回收、任务及编辑回执保留策略继续列入[整体施工计划](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md)。

## 1. 核心概念 (Core Concepts)

`transcription` 工具的核心设计旨在弥合多模态资产（图片、音频、视频、PDF）与纯文本模型（或需要文本描述的场景）之间的鸿沟。

### 1.1. 任务驱动架构 (Task-Driven Architecture)

转写过程被抽象为一系列异步执行的**任务 (TranscriptionTask)**。

- **状态流转**: 任务经历 `pending` -> `processing` -> `completed`/`error` 的状态生命周期。
- **持久化**: Bun 将接受记录、配置快照、重试与发布状态写入 `transcription/tasks.sqlite`。Store 持有窗口读取缓存；结果正文保存为资产衍生数据。
- **重试机制**: 支持自动和手动重试，应对网络抖动或模型服务异常。

### 1.2. 插件化引擎 (Pluggable Engines)

系统采用策略模式，通过 `ITranscriptionEngine` 接口支持多种模态的转写实现：

- **ImageEngine**: 处理图片转写。支持**智能切图 (Image Slicer)**，能自动识别超长图并进行切分，避免模型丢失细节。支持 OCR 纯文字提取及分批处理，批次配置由转写设置和任务类型共同决定。
- **AudioEngine**: 处理音频转写。双路径：
  - **多模态 chat 路径（默认）**：直接利用多模态模型的语音识别能力，音频作为 `input_audio` 内容上传。
  - **专用 STT 路径**：当所选模型具备 `capabilities.asr`（如 audio.cpp ASR 模型）时，走 OpenAI 兼容的 `/v1/audio/transcriptions` (Whisper 风格 multipart) 专用端点；非 WAV 输入会先经 ffmpeg (`pcm_s16le`) 转换为 WAV（audio.cpp 仅接受 WAV 上传）。后台模型作用域使用独立 `transcription` 路由提交请求；引擎提交资产文件引用，native 网络策略同样由宿主流式上传。后台持有物理/虚拟主备、Key、取消与诊断，返回正文及可选语言/时长/分段；工作台队列与聊天共用后台调度、受管 FFmpeg 资源和衍生结果发布。
- **VideoEngine**: 处理视频转写。集成 **FFmpeg** 管道，支持对大视频进行自动压缩、抽帧或降采样，以平衡转写质量与 Token 消耗。
- **PdfEngine**: 处理文档转写。支持原生 PDF 解析（若模型支持）或自动转换为图片序列进行视觉转写。支持 OCR 纯文字提取及分批处理，批次配置由转写设置和任务类型共同决定；批处理结果汇入统一的 `TranscriptionTask`，不绕过任务状态机。

### 1.3. 统一调度器 (Unified Manager)

`ChatTranscriptionTasks` 统一负责调度，`ChatTranscriptionRuntime` 持有执行资源。`useTranscriptionManager` 提供命令和结果读取门面。后台负责：

- **并发控制**: 限制同时进行的转写任务数，防止资源耗尽。
- **速率限制 (Rate Limiting)**: 遵循模型提供商的频率限制，支持执行延迟配置。
- **临时文件管理**: 自动清理转写过程中产生的中间文件（如压缩后的视频）。

## 2. 核心组件与数据流

### 2.1. 逻辑分层

- **Presentation (展示层)**: `transcription.presentation.ts` 登记工作台、导航和资产菜单；聊天执行通过后台转写服务接入。
- **Store (状态层)**: `transcriptionStore.ts` 消费任务读取投影与共享配置编辑投影，保存窗口提交箱。
- **任务所有者**: `src/backend/chat/transcription-tasks.ts` 负责持久接受、调度、取消排空、重试和发布恢复。
- **Engines (执行层)**: 各模态引擎负责具体的 LLM 请求构建和数据转换。

各引擎的 LLM 回复统一通过 `utils/text.ts` 的 `cleanLlmOutput` 清理思考链，并检查开头前三行：同时命中“以下／下面是／为”起手式与“转写／转录”关键词的说明行会被剔除。图片与 PDF 分批处理在每批回复合并前执行清理，正文从原始第四行起保持原样。

### 2.2. 视频处理管道 (Video Processing Pipeline)

视频转写是复杂度最高的部分，涉及前后端协同：

1. 后台视频引擎检查资产及已接受配置，生成 FFmpeg 执行计划。
2. 受管媒体作用域持有子进程、输出文件和取消清理，执行抽帧、压缩或降采样。
3. 模型作用域发送文件引用或多模态输入，返回结果后先持久记录发布意图。
4. 资产后台确认正文及元数据写入，任务再进入完成态；关闭观察窗口沿用该生命周期。

### 2.3. 资产衍生数据系统 (Derived Data System)

转写结果不直接存储在任务对象中，而是集成到资产管理系统：

- **存储路径**: 任务发布使用 `derived/{type}/{date}/{assetId}/transcription.md`；手动编辑使用同目录的 `transcription-edit-{UUID}.md`，目录指针决定当前正文。读取兼容原编码及 BOM，保存写入 UTF-8，正文上限 32 MiB。
- **元数据同步**: 通过资产后台发布正文及转写路径、模型信息。任务持有发布意图，发布失败按原身份重试。
- **原子编辑**: `src/background-runtime/assets/transcription-results.ts` 使用资产所有者的串行目录事务提交正文指针、编辑代及操作回执。目录提交失败时保留旧指针与旧正文；通知失败沿用已提交回执。私有回执字段随资产目录持久化，公开资产对象只包含展示元数据。旧版本正文暂时保留，回收策略见施工计划。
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

1. 在 `core/` 中实现引擎并消费显式 ports，遵循 `ITranscriptionEngine`。
2. 在 `src/backend/chat/transcription-runtime.ts` 接入模态，资源纳入受管执行作用域。
3. 在 `types.ts` 的 `TranscriptionConfig` 中添加对应的配置项。

### 6.2. 调试转写任务

- 使用 `TranscriptionWorkbench` 组件可以直观地查看任务队列和错误日志。
- 开启 `logger` 的 `debug` 级别，可以观察任务调度的详细过程和 LLM 的原始响应。
