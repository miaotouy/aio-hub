# 转写任务如何从窗口到达后台

聊天附件、FFmpeg 和独立工作台共用转写队列。提交后可以换到另一个窗口查看进度、取消任务或打开结果。

## 提交和执行

1. 工作台通过 `useTranscriptionManager()` 或 `useTranscriptionStore()` 提交资产和本次配置。聊天发送前的附件准备从后台提交，使用与手动转写相同的配置转换逻辑。
2. `src/backend/chat/transcription-tasks.ts` 中的 `ChatTranscriptionTasks` 把任务、配置快照和操作回执保存到 `transcription/tasks.sqlite`。窗口重试同一次提交时复用操作身份。
3. `ChatTranscriptionRuntime` 调用 `src/backend/transcription/engines/` 下的图像、音频、视频、PDF 或 DOCX 引擎。图像和 PDF 可以选择 OCR。音频按模型能力走多模态对话或专用语音识别。
4. 后台把结果作为资产衍生数据发布。聊天等待所需结果就绪后再组装上下文，工作台通过任务列表和详情跟踪进度。

## 编辑和清理

`transcription.result.read` 返回正文与版本。编辑器保存时携带读取版本。遇到其他窗口先保存的情况，编辑器保留当前草稿，用户可以重新加载最新结果。

隐藏已结束的任务只影响历史列表。删除转写结果走 `transcription.result.delete`，后台先处理同一资产上仍在运行的任务，再清理转写正文和关联索引。

任务调度、恢复和各引擎的实现说明见仓库中的 `src/tools/transcription/ARCHITECTURE.md`。
