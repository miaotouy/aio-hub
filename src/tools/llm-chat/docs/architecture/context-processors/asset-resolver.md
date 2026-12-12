# Base64 资源解析器 (`asset-resolver`)

源码：[`asset-resolver.ts`](../../../../../backend/chat/pipeline/processors/asset-resolver.ts)

## 基本信息

| 字段       | 值                                      |
| ---------- | --------------------------------------- |
| 处理器 ID  | `asset-resolver`                        |
| 显示名称   | Base64 资源解析器                       |
| 默认优先级 | `10000`                                 |
| 默认启用   | 是                                      |
| 管道位置   | 文本格式化和 Token 裁剪之后，VCP 记忆处理之前 |

## 职责

资源解析器把消息中残留的二进制附件引用转换为最终发送给 LLM 的结构化多模态内容。它是管道中唯一应批量读取附件二进制并转 Base64 的内置处理器。

## 输入

- `context.messages[*]._attachments`：仍未被转写处理器消费的附件。
- `assetManagerEngine.getAssetBinary()`：读取资产二进制。
- `context.capabilities`：模型能力，例如视觉、文档、最大图片尺寸和文档格式。
- `context.agentConfig.parameters.imageCompression`：用户图片压缩策略。

## 输出

- 将消息 `content` 改为 `LlmMessageContent[]`。
- 保留原文本内容为 `{ type: "text", text }`。
- 追加图片、文档、音频、视频结构化内容。
- 在 `context.logs` 中记录解析成功和失败数量。
- 无正文媒体请求兼容：当 `requestSettings.imageOnlyMessagePlaceholder` 开启时，为最终内容仅含图片、音频、视频、文档与空白文本的 `user` 消息在最前面补一条文本，按最终类型使用 `[图片]`、`[音频]`、`[视频]`、`[文档]`。混合附件按出现顺序合并标签，同类标签去重。沿用原配置键及用户已有选择，兼容拒绝空文本的 API。占位只写入管道消息，会话记录保持原样；已有正文或转写文本时保持原样，附件全部解析失败时跳过补写。

## 类型处理

### 图片

处理顺序：

1. 读取模型的 `maxImageDimension` 和用户的 `imageCompression` 配置。
2. 启用 WebP 压缩时，按两者中较小的尺寸上限从原图直接编码，保留动画。其他格式先按模型上限缩放，再应用用户压缩策略。
3. 转为 `{ type: "image", imageBase64 }`。

### PDF / 文档

- 如果附件是 PDF，模型不支持原生文档但支持视觉，则现场调用 `convertPdfToImages()` 转为图片序列。
- 否则转为：

```typescript
{
  type: "document",
  source: {
    type: "base64",
    media_type: asset.mimeType,
    data: docBase64,
  },
}
```

`documentFormat: "openai_file"` 目前会记录警告并回退到 base64。

### 音频 / 视频

转为：

```typescript
{
  type: "audio" | "video",
  source: {
    type: "base64",
    media_type: asset.mimeType,
    data: base64,
  },
}
```

## 维护注意事项

- 资源解析应排在文本处理和 Token 裁剪之后，避免 Base64 大字符串影响正则、知识库、变量和 Token 裁剪。
- 单个附件解析失败只记录错误并继续处理同消息其他附件。
- 文本附件理论上应已由 `transcription-processor` 消费；这里只处理 `image`、`document`、`audio`、`video`。
- 媒体占位补写在附件解析之后，基于最终结构化内容判断；附件全部解析失败时跳过补写，PDF 转图片后使用 `[图片]` 标签。
- 不要使用 `fetch(dataUrl)` 读取 data URL，Tauri CSP 可能拦截 `data:`；当前实现通过 ArrayBuffer 与 Base64 工具函数处理。
