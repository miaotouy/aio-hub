# 图片压缩

> 核对：2026-12-19。生产处理在 Bun 后台执行，原附件继续保留在资产库。

## 配置

Agent 的 [`LlmParameters.imageCompression`](../../../../shared/chat/llm.ts) 控制用户压缩策略，编辑入口为 [ModelParametersEditor.vue](../../../agent-manager/components/parameters/ModelParametersEditor.vue) 的图片压缩面板。

首次使用时创建的向导和新建 Agent 默认开启图片压缩，使用 WebP、质量 85%、长边上限 2048 像素。预设中指定的图片压缩配置优先，已有 Agent 沿用原设置。

| 字段 | 行为 |
| --- | --- |
| `enabled` | 开启用户压缩；模型声明的尺寸限制独立生效。 |
| `maxDimension` | 等比缩小后的最长边上限，缺省为 4096。 |
| `format` | `original` 省略显式编码格式；`jpeg` / `webp` 指定输出格式。 |
| `quality` | 指定 JPEG / WebP 质量，缺省为 0.85；`original` 时省略此参数。 |

## 执行链路

生产实现为后台 [`createAssetResolver`](../../../../backend/chat/pipeline/processors/asset-resolver.ts)，默认优先级 10000。最终保留在上下文中的图片才进入二进制处理：

1. 读取图片尺寸；无效图片进入附件错误处理。
2. 按模型 `capabilities.maxImageDimension` 等比缩小超限图片。
3. 用户压缩开启时，再按 Agent 的最大尺寸、格式和质量处理。
4. 检查内联媒体预算，编码 Base64 后生成 `LlmMessageContent`，交给协议适配层。

选择 WebP 时，后台按文件内容识别 GIF、动态 WebP 和 APNG。整图直接按模型与 Agent 两者中较小的尺寸上限逐帧编码，保留帧时长和循环信息。长图切片和 JPEG 输出仍为静态图片。

图片尺寸读取和编码通过注入端口调用 [`NodeContextImages`](../../../../background-runtime/context/images.ts)，由后台原生编解码服务执行。窗口的 [`core/context-processors/asset-resolver.ts`](../../core/context-processors/asset-resolver.ts) 保留适配与测试入口。取消和依赖失效沿任务作用域传播；普通缩放或用户压缩失败时记录日志并保留最近一次可用的图片缓冲区。

`original` 的含义是让缩放服务选择编码格式。当前后台在需要重采样且未显式指定格式时使用 PNG；无需缩小时可返回原始字节。因此，缩放后的文件格式和字节体积仍应以实际编码结果为准。

## 长图切分

「聊天设置 → 通用设置 → 发送长图时自动切分」使用 `requestSettings.longImageSlicing`，默认关闭。

开启后按原始图片的空白横带规划切点，从上到下生成切片；各切片分别执行模型缩放和 Agent 压缩。默认长宽比阈值为 `height / width > 3`，最小切片高度为 680px。缺少有效切点时沿用原图；切片准备失败时回退原图，任务取消继续向上返回。

切点算法与 OCR 共享，聊天发送配置独立。Token 预算和完整预览按各切片处理后的尺寸累计；被动统计可复用已准备结果，未准备时显示估算。切图可能增加图片数量与 Token 用量。

相关入口：后台 [images.ts](../../../../background-runtime/context/images.ts)、共享[切片规划](../../../../shared/ocr/image-slice-plan.ts)、窗口[切片适配](../../core/context-utils/image-slicing.ts)。

## 相关说明

- [附件系统](./attachment-system.md)：文本、图片、音视频和文档的统一上下文入口。
- [上下文管道](./context-pipeline.md)：统计、预览与正式请求的执行范围。
- [上下文压缩](./context-compression.md)：将历史消息概括为摘要的独立功能。
