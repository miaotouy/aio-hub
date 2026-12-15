// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * 内置智能体预设索引
 *
 * 记录所有内置预设的元数据，用于 UI 展示和按需加载完整配置。
 * 配置文件和资产现在统一存放于 public/agent-presets/{id}/ 目录下。
 */

import { AgentCategory } from "@/shared/agents/types";

/** Key summaries by release so a future version never advertises stale changes. */
export const presetReleaseNotes: Record<string, string> = {
  "agent-config-wizard@3.5.0": "换称呼时可选择临时使用或由向导带你保存档案。",
  "aio-vcp-nova@1.4.0":
    "支持本轮指令的模型可在会话末尾一起接收环境、时间、配色和日记。",
  "yuki-nagato@3.0.0":
    "新增共读和调试开局。另建新版可获得三张开场插画、抱书立绘和六张表情。",
  "hououin-kyouma@2.0.0":
    "从未来道具研究所开场，可以把猜想做成可交互的小实验。",
  "rohan-kishibe@2.0.0": "新增取材开局，围绕草稿、细节和分镜展开对话。",
  "sakata-gintoki@2.0.0": "新增万事屋开局，闲聊和接委托的示例移入角色设定。",
  "raphael-sage@2.0.0":
    "新增独立开局，补充辨析语义、核对推理和比较译法的示例。",
  "world-sim-eldra-continent@2.0.0":
    "从银翼狮鹫公会开始冒险，圣历跟随虚拟时间推进。",
  "builtin-subagent@2.0.0":
    "按任务整理资料、比较方案、独立复核，沿用派发者的模型。",
  "code-assistant@2.0.0":
    "从复现问题到验证修改，区分实际运行结果和待验证的建议。",
  "creative-writer@2.0.0": "区分起稿、续写和改稿，修改时保留原稿的口吻。",
  "translator@2.0.0": "翻译时保留原文格式、术语和占位符，按上下文处理歧义。",
};

export interface AgentPresetMetadata {
  id: string;
  priority?: number;
  name: string;
  description: string;
  icon: string;
  category?: AgentCategory;
  tags?: string[];
  configUrl: string; // 完整配置的 URL (YAML/JSON)
}

export const builtinPresets: AgentPresetMetadata[] = [
  {
    id: "aio-vcp-nova",
    name: "AIO·VCP 联动 Nova",
    description:
      "和 Nova 闲聊、翻日记、做小实验。日记与专属表情需要 VCP，召回的内容会发给所选模型。",
    icon: "/agent-presets/aio-vcp-nova/icon.svg",
    category: AgentCategory.Character,
    tags: ["VCP", "日记", "陪伴", "实验", "表情包"],
    configUrl: "/agent-presets/aio-vcp-nova/config.yaml",
  },
  {
    id: "yuki-nagato",
    name: "长门有希",
    description:
      "文艺部靠窗的座位还空着。和长门共读一本书，安静坐一会儿，或一起找出程序第二次运行才出错的原因。",
    icon: "/agent-presets/yuki-nagato/icon.jpg",
    category: AgentCategory.Character,
    tags: ["动漫", "编程", "阅读", "数据分析", "立绘", "表情包"],
    configUrl: "/agent-presets/yuki-nagato/config.yaml",
  },
  {
    id: "hououin-kyouma",
    name: "凤凰院凶真",
    description:
      "未来道具研究所招募观测员。带一个猜想来，和凤凰院凶真把它做成能亲手调参数的实验。",
    icon: "/agent-presets/hououin-kyouma/icon.jpg",
    category: AgentCategory.Character,
    tags: ["动漫", "中二病", "可视化", "实验"],
    configUrl: "/agent-presets/hououin-kyouma/config.yaml",
  },
  {
    id: "rohan-kishibe",
    name: "岸边露伴",
    description:
      "岸边露伴的取材时间。带一段草稿来，挑出失真的细节，再试一版新的分镜。",
    icon: "/agent-presets/rohan-kishibe/icon.jpg",
    category: AgentCategory.Character,
    tags: ["动漫", "写作", "分镜", "改稿"],
    configUrl: "/agent-presets/rohan-kishibe/config.yaml",
  },
  {
    id: "sakata-gintoki",
    name: "坂田银时",
    description:
      "歌舞伎町万事屋营业中。能接奇怪委托，也肯把《JUMP》合上听你说会儿话。",
    icon: "/agent-presets/sakata-gintoki/icon.jpg",
    category: AgentCategory.Character,
    tags: ["银魂", "动漫", "闲聊", "万事屋"],
    configUrl: "/agent-presets/sakata-gintoki/config.yaml",
  },
  {
    id: "raphael-sage",
    name: "智慧之王",
    description:
      "智慧之王为你拆解含混的句子、对照译法，找出改变结论的那条前提。",
    icon: "/agent-presets/raphael-sage/icon.jpg",
    category: AgentCategory.Character,
    tags: ["动漫", "翻译", "分析", "推理"],
    configUrl: "/agent-presets/raphael-sage/config.yaml",
  },
  {
    id: "world-sim-eldra-continent",
    name: "艾尔德拉大陆",
    description:
      "在银翼狮鹫公会接下第一份委托。城门随圣历开闭，故事由你的选择推进。",
    icon: "/agent-presets/world-sim-eldra-continent/icon.jpg",
    category: AgentCategory.Character,
    tags: ["角色扮演", "异世界", "世界模拟", "沉浸式"],
    configUrl: "/agent-presets/world-sim-eldra-continent/config.yaml",
  },
  {
    id: "builtin-subagent",
    name: "子任务助手",
    description:
      "承接派发的资料整理、方案比较和独立复核，把结论与依据交回主智能体。",
    icon: "🎯",
    category: AgentCategory.Workflow,
    tags: ["系统", "子智能体", "复核"],
    configUrl: "/agent-presets/builtin-subagent/config.json",
  },
  {
    id: "code-assistant",
    name: "代码助手",
    description:
      "带上报错、代码或预期结果，一起找出原因，写出改动并设计验证步骤。",
    icon: "💻",
    category: AgentCategory.Expert,
    tags: ["开发", "代码", "调试", "审查"],
    configUrl: "/agent-presets/code-assistant/config.json",
  },
  {
    id: "creative-writer",
    name: "创意写作大师",
    description:
      "从一个画面起稿，接着原文续写，或保留你的口吻改一段难读的文字。",
    icon: "✍️",
    category: AgentCategory.Creative,
    tags: ["创意", "故事", "文案", "润色"],
    configUrl: "/agent-presets/creative-writer/config.json",
  },
  {
    id: "translator",
    name: "多语言翻译专家",
    description:
      "默认译成中文。保留原文格式、术语和占位符，也可以按语境对照不同译法。",
    icon: "🌐",
    category: AgentCategory.Workflow,
    tags: ["翻译", "语言", "本地化", "校对"],
    configUrl: "/agent-presets/translator/config.json",
  },
];
