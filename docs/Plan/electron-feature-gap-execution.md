# Electron 剩余功能与验收

> 更新：2026-11-29。迁移方向见[总纲](electron-migration-master-plan.md)，命令逐批接线和原始验证留在 Git 历史。当前实现以[平台隔离层](../architecture/platform-bridge-architecture.md)和各工具架构为准。

## 已交付

- Windows 主路径：模型传输及取消、资产与配置事务、插件与 Sidecar、工作区分离、嵌入式子 WebView 和原生工具入口。嵌入式视图的 IPC 隔离、布局、迁移和回收已经实机验证，见[专项第六批](electron-tauri-only-cleanup-20261116.md)。
- 共享聊天、Agent、工具审批和持久任务已经迁入 Bun 后台。窗口通过命令提交并按游标重连；Windows／Linux 主链的收口范围见[后台重构](chat-agent-tool-runtime-backend-rebuild.md#4-本轮交付范围与后续安排)和[渠道后台](llm-channel-backend-runtime-plan.md)。
- Electron 更新已接通检查、下载和安装。Windows 本机及 Windows 10 VM 已验证本地签名跨版本安装升级，应用设置和数据文件保留。见[签名与升级记录](electron-tauri-only-cleanup-20261116.md)。

## 仍需验证的领域场景

| 场景 | 剩余项 |
| --- | --- |
| Knowledge／Recall | Recall 覆盖已有集合的二次确认界面；macOS／Linux 的实际导入、检索及恢复。 |
| Git 工作台 | 真实提交、改写、stash 往返、外部认证及跨平台验收。 |
| 转录与 OCR | 真实 ASR／多模态模型、视频 VLM 路径、混合 DPI 和系统缺少 OCR 组件时的提示。 |
| 文件工作台 | 目录搜索、清理、查重和符号链接移动的跨平台行为；旧 Office 文档转换的其他可用引擎。 |
| 系统脉搏与格式化 | macOS／Linux 指标、可选 GPU 降级，以及系统格式化引擎查找和生命周期。 |
| 网页蒸馏室 | macOS 受管浏览能力、系统代理和凭据服务差异；Linux 按真实问题回归。 |
| 插件与其他原生能力 | 对应系统的正式包和关键插件主路径；发现具体业务遗漏后再补命令。 |

## 后台与正式分发

- **后台生命周期**：真实系统注销／关机、跨平台退出恢复、后台任务完成通知，以及候选包中所有窗口销毁后重新打开观察的体验。支持关闭窗口与退出应用的边界以[后台运行时方案](chat-agent-tool-runtime-backend-rebuild.md#4-本轮交付范围与后续安排)为准。
- **正式更新与数据**：发布签名产物，验证 Electron 更新渠道实际可达；补升级后页面存储 API 读回，以及真实版本的生产数据迁移。Windows 本地签名结果见[专项](electron-tauri-only-cleanup-20261116.md)。
- **本地媒体与原生交互**：在实际打包窗口验证本地音视频通过资产协议分段读取和拖动播放进度，复核跨平台标题栏拖动、外部文件落点和原生文件对话框。
- **安装包**：核对安装后的协议关联，以及 macOS／Linux 对应系统的构建、安装、启动和升级。Windows／Ubuntu 开发构建及窗口启动已通过，细节见[Linux 跟进](electron-linux-compatibility-followup.md)。
