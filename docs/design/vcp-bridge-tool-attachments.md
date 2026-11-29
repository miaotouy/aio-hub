# VCP 桥接工具附件存储

本文记录 AIO 主动通过工具桥调用 VCP 插件时的媒体回包，以及工具卡片附件的存储方案。插件案例来自 2026 年 11 月 29 日对本机 VCPToolBox 源码的检查。原地引用和资产库接入是待实施方案。

## 当前行为

AIO 从工具结果的 `content` 或 `data.content` 读取 `image_url` 内容块，按 Data URL 的 MIME 类型识别图片、音频和视频。支持的内联媒体解码后以 `<UUID>.<后缀>` 写入应用数据目录的 `workspace/vcp-tool-results/`。工具消息保留 `localMedia` 引用，展开工具卡片可看缩略图、点开原图或播放音视频，模型回放沿现有附件管道读取。HTTP 媒体地址作为文本保留，`serverPath` 等元数据尚未用于生成附件。该目录属于 AIO 的共享任务工作区，目前没有随消息或工具任务引用回收的入口。

实现见[桥接媒体入站](../../src/backend/vcp/tool-media.ts)、[工具卡片媒体](../../src/tools/llm-chat/components/message/ToolResultMedia.vue)和[历史回放](../../src/backend/chat/pipeline/processors/session-loader.ts)。

## 插件回包盘点

下表的源码位置相对于 VCPToolBox 仓库。插件是否出现在 AIO 工具目录里，取决于当前 VCP 实例导出的清单。

| 场景 | 插件和回包 | 同机处理 |
| --- | --- | --- |
| B 站抓帧 | BilibiliFetch 把抓帧写入 VCP 图床目录，正文给图床链接，另有内联图片块。见 `Plugin/BilibiliFetch/BilibiliFetch.py`。 | 图床地址能确认对应本机文件时，可直接引用。 |
| 生图 | GPTImageGen 和 NanoBananaGen2 先把图片写入 `image/`，返回 `details.serverPath` 和图床地址。可选回传 Base64。GPTImageGen 多图时 `serverPath` 为数组。见 `Plugin/GPTImageGen/GPTImageGen.js` 和 `Plugin/NanoBananaGen2/NanoBananaGen.mjs`。 | 优先使用结构化路径，即使本次没开 Base64 也可生成附件。 |
| 网页快照和渲染 | UrlFetch 网页快照写入 `image/urlfetch/`，同时返回路径和内联图片。MediaRenderer 将画面写到 `image/`，音视频写到 `file/`，提供 `serverPath` 和服务地址。见 `Plugin/UrlFetch/UrlFetch.js` 和 `Plugin/MediaRenderer/MediaRenderer.js`。 | 使用产物路径。相同媒体同时带路径和 Base64 时，工具卡片只显示一个附件。 |
| 读取已有文件 | ServerFileOperator 能把原文件的图片、音频和视频作为 Base64 返回，结果只有文件名等元数据。UrlFetch 也能读取本机图片。见 `Plugin/FileOperator/FileOperator.js` 和 `Plugin/UrlFetch/UrlFetch.js`。 | 仅在能从本次调用参数确定实际读取的本机文件时，复用该路径，并走 AIO 文件权限检查。 |
| 只有内联数据 | ChromeBridge 截图、UrlFetch 网络图片模式、VCPClawMail 读信时返回的图片附件都能给出 Base64。这些回包没有提供可以直接引用的本机产物。见 `Plugin/ChromeBridge/ChromeBridge.js`、`Plugin/UrlFetch/UrlFetch.js` 和 `Plugin/VCPClawMail/VCPClawMail.js`。 | 需要跟着工具卡片保留时，导入全局资产库。 |
| 配音和视频 | MimoDubbing 把 WAV 写进 `file/mimo-dubbing/`，正文给播放链接，`details.serverPath` 给路径。AgnesVideoGen 的 MP4 在 `file/agnesvideogen/`，回包提供文件服务链接和 `<video>` 文本。见 `Plugin/MimoDubbing/MimoDubbing.js` 和 `Plugin/AgnesVideoGen/AgnesVideoGen.mjs`。 | 已经有大文件时优先引用本机产物。这类插件当前回包可以没有内联块，需单独覆盖这种输入形态。 |

本机 BilibiliFetch 的高清帧以 BV 号和整数秒命名，`10.1s` 与 `10.9s` 会写到同一个路径。普通帧以实际匹配到的预览帧时间命名，不同请求时间选中同一预览帧时也会同名。原地引用读取的是打开或回放时的文件内容，接受源图更新后，旧卡片也会随之显示新版。

## 建议的接入规则

1. **能确定本机原文件时，直接引用。** 连接需要明确关联本机 VCP 安装目录。优先读取插件返回的 `serverPath` 等结构化字段，其次识别该连接对应文件服务的 `/images/`、`/files/` 地址。将目标解析为真实路径，确认落在授权目录并通过 AIO 文件权限。像 ServerFileOperator 这样读取用户文件的命令，需要能从实际调用参数确认原路径和本机归属。源文件后来缺失或失去权限时，卡片显示附件不可用。
2. **需要 AIO 保存字节时，导入全局资产库。** 本机引用无法建立且回包含有支持的内联媒体时，直接用收到的字节导入，工具消息保存资产 ID，预览和模型回放复用现有附件读取。Base64 随回包按需解码即可。当前普通导入按同类型、同月的哈希复用已有资产。字节不同的抓帧各自保存，VCP 已落盘的文件仍归 VCP 管理。
3. **只收到其余链接时，保留链接。** 远程 URL 或无法确认归属的地址继续作为正文。工具回包中的任意绝对路径和 HTML 文本不构成 AIO 本机读取授权。

实现时让工具卡片消费统一附件引用。已有 `workspace/vcp-tool-results/` 附件继续按原引用读取。对新结果，原地引用和资产 ID 都可进入同一套卡片展示和模型附件管道。现有交互保留为折叠时显示附件数量，展开后查看缩略图、原图或播放控件。

## 文件归属与回收

- 原地引用的文件由 VCP 或原文件所有者管理。删除 AIO 消息只释放该消息的引用。
- 导入的文件由全局资产库管理。当前 `origins` 按来源模块合并，自动回收要另外核对聊天消息、工具任务和其他仍有效的资产引用。单条消息删除只释放它持有的引用。
- 旧的 UUID 文件属于 AIO，可在确认聊天及工具任务都不再引用后回收。迁移现有附件时，应先确认新引用已保存，再释放旧文件。

资产库现有能力见[聊天附件系统](../../src/tools/llm-chat/docs/architecture/attachment-system.md)和[资产导入及来源关联](../../src/background-runtime/assets/asset-manager.ts)。

## 验证状态

插件盘点来自源码检查。实施后应选有代表性的真实回包验证：本机路径加内联图片、本机路径或服务链接且无 Base64、只有内联媒体。每种都确认展开工具卡片能查看或播放，模型续答能读取受支持的附件。对旧卡片另外确认源文件更新和缺失时的表现。
