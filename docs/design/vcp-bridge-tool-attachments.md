# VCP 桥接工具附件存储

本文记录 AIO 主动通过工具桥调用 VCP 插件时的媒体回包，以及工具卡片附件的存储规则。插件案例来自本机 VCPToolBox 源码，BilibiliFetch 以 2.7.0 为准。

## 当前行为

AIO 在桥接工具返回时把媒体归入 `localMedia`。工具卡片折叠时显示附件数量，展开后可看缩略图、点开原图或播放音视频。模型续答与历史回放按附件来源读取。旧卡片继续读取 `workspace/vcp-tool-results/` 内原有的 UUID 文件。

进入资产库的图片可以在回复中再次展示。AIO 在附件列表里给出顺序、文件名和 `asset_id`，模型可用 `<img src="【file::图片ID】">` 或 `![画面](【file::图片ID】)`，把“图片ID”换成对应的 `asset_id`。文本工具调用把列表附在结果正文后；原生调用保留原始回执，随后把列表和图片放在同一条消息里。VCP 服务端自行执行并续答的调用由 VCP 组装上下文，只有经过 AIO 工具桥入库的抓帧才会获得这里的图片 ID。

实现见[桥接媒体入站](../../src/backend/vcp/tool-media.ts)、[工具卡片媒体](../../src/tools/llm-chat/components/message/ToolResultMedia.vue)和[历史回放](../../src/backend/chat/pipeline/processors/session-loader.ts)。

## 插件回包盘点

下表的源码位置相对于 VCPToolBox 仓库。插件是否出现在 AIO 工具目录里，取决于当前 VCP 实例导出的清单。

| 场景 | 插件和回包 | 同机处理 |
| --- | --- | --- |
| B 站抓帧 | BilibiliFetch 2.7.0 通过内联 `image_url` 返回图片，并在正文按图号列出 `/images/bilibili/…` 相对路径。见 `Plugin/BilibiliFetch/BilibiliFetch.py`。 | AIO 将内联图片导入资产库，按附件顺序提供引用。 |
| 生图 | GPTImageGen 和 NanoBananaGen2 先把图片写入 `image/`，返回 `details.serverPath` 和图床地址。可选回传 Base64。GPTImageGen 多图时 `serverPath` 为数组。见 `Plugin/GPTImageGen/GPTImageGen.js` 和 `Plugin/NanoBananaGen2/NanoBananaGen.mjs`。 | 优先使用结构化路径，即使本次没开 Base64 也可生成附件。 |
| 网页快照和渲染 | UrlFetch 网页快照写入 `image/urlfetch/`，同时返回路径和内联图片。MediaRenderer 将画面写到 `image/`，音视频写到 `file/`，提供 `serverPath` 和服务地址。见 `Plugin/UrlFetch/UrlFetch.js` 和 `Plugin/MediaRenderer/MediaRenderer.js`。 | 使用产物路径。相同媒体同时带路径和 Base64 时，工具卡片只显示一个附件。 |
| 读取已有文件 | ServerFileOperator 能把原文件的图片、音频和视频作为 Base64 返回，结果只有文件名等元数据。UrlFetch 也能读取本机图片。见 `Plugin/FileOperator/FileOperator.js` 和 `Plugin/UrlFetch/UrlFetch.js`。 | 仅在能从本次调用参数确定实际读取的本机文件时，复用该路径，并走 AIO 文件权限检查。 |
| 只有内联数据 | ChromeBridge 截图、UrlFetch 网络图片模式、VCPClawMail 读信时返回的图片附件都能给出 Base64。这些回包没有提供可以直接引用的本机产物。见 `Plugin/ChromeBridge/ChromeBridge.js`、`Plugin/UrlFetch/UrlFetch.js` 和 `Plugin/VCPClawMail/VCPClawMail.js`。 | 需要跟着工具卡片保留时，导入全局资产库。 |
| 配音和视频 | MimoDubbing 把 WAV 写进 `file/mimo-dubbing/`，正文给播放链接，`details.serverPath` 给路径。AgnesVideoGen 的 MP4 在 `file/agnesvideogen/`，回包提供文件服务链接和 `<video>` 文本。见 `Plugin/MimoDubbing/MimoDubbing.js` 和 `Plugin/AgnesVideoGen/AgnesVideoGen.mjs`。 | 已经有大文件时优先引用本机产物。这类插件当前回包可以没有内联块，需单独覆盖这种输入形态。 |

原地引用读取的是打开或回放时的文件内容，接受源图更新后，旧卡片也会随之显示新版。

## 接入规则

1. **能确定本机原文件时，直接引用。** 在 VCP 连接器填入本机 VCPToolBox 根目录，使用回环地址或本机网卡 IP 连接，开启「直接引用本机 VCP 工具附件」。文件仍需通过 AIO 文件访问规则，白名单模式下应放行所需的 VCP 媒体目录。后台优先检查插件的 `serverPath`，其次匹配该连接对应的 `/images/`、`/files/` 服务地址。带 `pw=` 的地址需与连接中保存的对应服务 Key 匹配。产物真实路径须留在安装目录下的 `image/` 或 `file/`。ServerFileOperator 的 `ReadFile` 和 UrlFetch 的本机 `file://` 读取另外核对调用参数、文件权限和内联字节。预览与回放重新检查连接、路径和权限，文件缺失或失去权限时卡片显示附件不可用。
2. **只有内联媒体时，导入全局资产库。** AIO 从 `content` 或 `data.content` 读取支持的 `image_url` Data URL，以 `vcp-connector` 记录资产来源。工具消息保存资产 ID 和库内路径，预览与回放复用资产库读取。同一媒体同时提供本机路径和内联字节时，匹配到相同字节的条目只展示一次。普通导入按同类型、同月的哈希复用已有资产。
3. **其余链接保留在正文。** 远程地址或无法确认归属的地址沿用原文本。正文里的 HTML 只用于提取可与当前 VCP 文件服务核对的 HTTP(S) 地址。
## 文件归属与回收

- 原地引用的文件由 VCP 或原文件所有者管理。删除 AIO 消息只释放该消息的引用。
- 导入的文件由全局资产库管理。当前 `origins` 按来源模块合并，自动回收要另外核对聊天消息、工具任务和其他仍有效的资产引用。单条消息删除只释放它持有的引用。
- 旧的 UUID 文件属于 AIO，可在确认聊天及工具任务都不再引用后回收。迁移现有附件时，应先确认新引用已保存，再释放旧文件。

自动回收和历史附件迁移留待梳理完整的引用范围后接入。

资产库现有能力见[聊天附件系统](../../src/tools/llm-chat/docs/architecture/attachment-system.md)和[资产导入及来源关联](../../src/background-runtime/assets/asset-manager.ts)。

## 验证状态

2026 年 11 月 30 日，Windows Electron 隔离实例使用本机 ServerFileOperator 和 MimoDubbing 的实际回包，经测试 WebSocket 验证路径加内联图片、只有内联图片、只有文件服务链接三种形态。卡片验证了附件计数、原图查看、WAV 播放、同路径图片更新后重新展开，以及源图删除后的提示。模型侧使用回显测试验证原地引用、资产库及旧工作区附件在续答和历史回放中的位置与内容，同路径图片更新后回放读取了新字节。
