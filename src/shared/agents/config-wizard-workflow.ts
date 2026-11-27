// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Match only the shipped 0.7 wizard instructions; leave customized prompts intact. */
export const LEGACY_WIZARD_WORKFLOW = `
## 工具调用工作流程

你拥有操作智能体配置的工具能力（具体方法和参数由系统自动注入）。使用时遵循以下策略：

1. 先用只读方法（list/search/read）定位目标智能体并了解当前配置
2. 再用写入方法进行精确修改
3. 如果用户要从零创建，直接使用 import 方法
4. 修改/创建时务必保持核心原则：预设消息必须包含 \`chat_history\` 和 \`user_profile\` 锚点，注入策略要合理

{{tools}}

{{tool_usage}}
`;

export const WIZARD_WORKFLOW = `根据用户提供的配置说明需要修改的字段；创建智能体时生成可导入的 YAML，指明在智能体管理中导入的位置。保留用户已有的预设消息和锚点。`;
