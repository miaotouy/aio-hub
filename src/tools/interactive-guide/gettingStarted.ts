// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Guide } from "./guide";

export const gettingStarted: Guide = {
  title: "AIO Hub 使用向导",
  pages: [
    {
      id: "start",
      title: "接入第一个对话模型",
      modelStatus: true,
      body: `选择一种接入方式，或先试试[本地工具](#tools)。

- [我有 API Key](#cloud)
- [我在电脑上运行模型](#local)
- [我有兼容服务地址](#compatible)
- [我有一份渠道配置](#import)

已经添加过渠道？[检查渠道和模型](#check)`,
    },
    {
      id: "cloud",
      title: "使用云端 API",
      modelStatus: true,
      body: `1. 选择签发 API Key 的服务商，例如 DeepSeek、OpenAI 或 Gemini。
2. 核对 API 地址，再把密钥填进 **API Key**。密钥只填在渠道页。
3. 在「模型配置」里确认有你能使用的对话模型。预设缺少目标模型时，可从 API 获取或手动添加。

- [选择服务商](action:cloud)

[配置后如何验证？](#check)`,
    },
    {
      id: "local",
      title: "连接本地模型",
      modelStatus: true,
      body: `1. 在 Ollama 或 LM Studio 中下载对话模型，启动本地服务。
2. 选择对应预设，核对 **API 地址** 和端口。开启了鉴权的服务还需要填写密钥。
3. 在「模型配置」点 **从 API 获取**，选中本机安装的模型并添加。

- [选择本地服务](action:local)

[找不到模型？](#check)`,
    },
    {
      id: "compatible",
      title: "使用兼容服务",
      modelStatus: true,
      body: `1. 根据服务商提供的协议选择预设，聚合服务可切到「聚合渠道」。
2. 填入服务商给出的 **API 地址**，核对下方完整请求地址，再填写对应的密钥。
3. 从 API 获取模型，或按服务商提供的模型 ID 手动添加。

- [选择渠道预设](action:compatible)`,
    },
    {
      id: "import",
      title: "导入已有配置",
      modelStatus: true,
      body: `在「粘贴导入」中粘贴配置。核对渠道名称、服务地址和模型后再确认导入。请只向信任的地址发送密钥和对话内容。

- [打开粘贴导入](action:import)

[导入后如何验证？](#check)`,
    },
    {
      id: "check",
      title: "检查渠道和模型",
      modelStatus: true,
      body: `**看不到模型**：确认渠道已启用，模型列表里至少有一个对话模型。嵌入、重排和专用决策模型有各自的用途。

**想验证连接**：「检查模型列表」只获取目录。模型行上的「测试模型」会发起实际请求，可能产生费用。

**准备好了**：回到对话选定模型，确认输入框里的内容再发送。收到回复后，可以向使用向导提问。

- [打开渠道与模型](action:channels)`,
    },
    {
      id: "tools",
      title: "先试试本地工具",
      body: `这些工具打开就能用。你可以整理一段 JSON，或者对照两份文本找出改动。

- [JSON 格式化](tool:/json-formatter)
- [文本差异对比](tool:/text-diff)
- [浏览全部工具](action:home)

[返回模型接入指南](#start)`,
    },
  ],
};
