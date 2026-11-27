// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ChatAgent } from "../agents/types";
import {
  LEGACY_MEDIA_AGENT_TOOL_ID,
  MEDIA_AGENT_TOOL_ID,
} from "./media-generation";

import {
  LEGACY_WIZARD_WORKFLOW,
  WIZARD_WORKFLOW,
} from "../agents/config-wizard-workflow";

const legacyAgentManagement = "llm-chat-agent-mgmt";
const workflowChange = "配置向导已改为生成可导入的 YAML";
const retired = new Map<string, string>([
  [legacyAgentManagement, "智能体配置编辑（旧版）"],
  [LEGACY_MEDIA_AGENT_TOOL_ID, "媒体生成（旧模型方法）"],
  ["directory-tree", "目录树"],
  ["dir-search", "目录搜索"],
  ["git-analyzer", "Git 分析"],
  ["ffmpeg-tools", "FFmpeg 工作台"],
  ["content-deduplicator", "文件内容查重"],
  ["directory-janitor", "目录清理"],
  ["regex-applier", "正则处理"],
  ["json-formatter", "JSON 格式化"],
  ["data-filter", "数据筛选"],
  ["text-diff", "文本差异对比"],
]);

export function retiredAgentToolName(id: string): string | undefined {
  return retired.get(id);
}

/** Remove only built-in retirements; a missing catalog entry may be temporary. */
export function pruneRetiredAgentBindings(agent: ChatAgent): string[] {
  const config = agent.toolCallConfig;
  const removed: string[] = [];
  for (const [id, name] of retired) {
    let changed = false;
    const remove = (
      record: Record<string, unknown> | undefined,
      key: string
    ) => {
      if (record && Object.prototype.hasOwnProperty.call(record, key)) {
        delete record[key];
        changed = true;
      }
    };
    for (const record of [
      config?.toolToggles,
      config?.autoApproveTools,
      config?.toolSettings,
      agent.extensionConfig?.extensionToggles,
    ])
      remove(record, id);
    for (const record of [config?.methodToggles, config?.autoApproveMethods]) {
      for (const key of Object.keys(record ?? {})) {
        if (key.startsWith(`${id}_`)) remove(record, key);
      }
    }
    for (const key of Object.keys(config?.overrides ?? {})) {
      // The replacement media tool shares the legacy override prefix.
      if (
        key === MEDIA_AGENT_TOOL_ID ||
        key.startsWith(`${MEDIA_AGENT_TOOL_ID}:`)
      )
        continue;
      if (key === id || key.startsWith(`${id}:`))
        remove(config?.overrides, key);
    }
    if (changed) removed.push(`已移除旧绑定：${name}`);
    if (id === legacyAgentManagement) {
      for (const node of agent.presetMessages ?? []) {
        if (
          node.role !== "system" ||
          (node.id !== "wizard-tools" && node.name !== "工具定义注入")
        )
          continue;
        const part = node.content?.length === 1 ? node.content[0] : undefined;
        if (part?.type !== "text" || part.text !== LEGACY_WIZARD_WORKFLOW)
          continue;
        part.text = WIZARD_WORKFLOW;
        if (node.name === "工具定义注入") node.name = "配置编辑指引";
        if (!removed.includes(workflowChange)) removed.push(workflowChange);
      }
    }
  }
  return removed;
}
