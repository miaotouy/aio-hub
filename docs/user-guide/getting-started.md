# 快速开始

在主页打开 **LLM 对话** 就能跟着向导接入模型。只想使用本地工具，可以直接搜索工具名称。

---

## 1. 下载并安装

从 GitHub Releases 页面下载安装包，双击安装即可。

[![下载正式版](https://img.shields.io/github/v/release/miaotouy/aio-hub?style=for-the-badge&logo=github&label=下载正式版)](https://github.com/miaotouy/aio-hub/releases/latest)
[![下载预览版](https://img.shields.io/github/v/release/miaotouy/aio-hub?include_prereleases&style=for-the-badge&logo=github&label=下载预览版&color=yellow)](https://github.com/miaotouy/aio-hub/releases)

> 🚀 推荐下载 **预览版** (Pre-release)，更新更快，Bug 修得更勤。

| 平台        | 格式        | 怎么装             |
| :---------- | :---------- | :----------------- |
| **Windows** | `.exe`      | 双击，一路下一步   |
| **macOS**   | `.dmg`      | 拖进应用程序文件夹 |
| **Linux**   | `.AppImage` | 赋予执行权限后双击 |

安装遇到问题？看 [安装指南](./installation.md) 里的详细说明。

---

## 2. 添加 AI 服务

打开 **LLM 对话**，第一次进入时按手头的服务选择接入方式。也可以从主页打开[交互指南](./tools/interactive-guide.md)随时查阅。

- **有 API Key**：选择服务商，核对 API 地址，再到渠道页填写密钥。
- **有本地模型**：先启动 Ollama 或 LM Studio，选择对应预设，确认地址，在「模型配置」点「从 API 获取」。
- **有兼容服务或现成配置**：按服务商提供的协议和地址添加渠道，或选择「粘贴导入」并核对内容。

也可以从 **渠道与模型 → 模型渠道 → 添加 → 普通渠道** 开始。确保渠道已启用，且至少添加了一个对话模型。详见[模型渠道](./settings/llm-service.md)。

## 3. 开始对话

从聊天区进入配置时，点击 **返回对话并选择模型**，选好模型后会看到「AIO Hub 使用向导」。先配好模型的用户，直接打开 **LLM 对话** 即可。

检查输入框里的草稿，试着发一句「怎么在这里比较两份文本？」。点击发送，或按 `Ctrl + Enter`（macOS 为 `Cmd + Enter`）。收到回复后，可以继续提问，或到左侧「智能体」添加自己的角色。

> 💡 **输入快捷键**：默认 `Enter` 换行，`Ctrl + Enter`（macOS 为 `Cmd + Enter`）发送。可在聊天设置的 **快捷键 → 发送消息** 中改为 `Enter` 发送，此时使用 `Shift + Enter` 换行。

---

## 接下来？

搞定第一次对话后，你可以按需探索：

- **[工作区基础](./workspace-basics.md)** — 了解界面布局、多标签页、窗口分离等操作
- **[工具总览](./tools/index.md)** — 浏览所有 30+ 内置工具，看看哪些对你有用
- **[项目概览](./project-overview.md)** — 想深入了解 AIO Hub 能做什么
- **[故障排除](./troubleshooting.md)** — 遇到问题来这里找答案
