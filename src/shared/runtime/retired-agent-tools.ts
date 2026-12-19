// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ChatAgent } from "../agents/types";
import { mergedFileMethods } from "../file-operator/migration";
import {
  LEGACY_MEDIA_AGENT_TOOL_ID,
  LEGACY_GENERATION_METHODS,
  MEDIA_GENERATE,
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
  if (config) {
    for (const [name, previous] of Object.entries(mergedFileMethods)) {
      const key = `aio-file-operator_${name}`;
      const oldKeys = previous.map((method) => `aio-file-operator_${method}`);
      let changed = false;
      let review = false;
      // File methods default to enabled; per-method automatic approval defaults to off.
      for (const [flags, fallback] of [
        [config.methodToggles, true],
        [config.autoApproveMethods, false],
      ] as const) {
        if (!flags || !oldKeys.some((old) => old in flags)) continue;
        const values = oldKeys.map((old) => flags[old] ?? fallback);
        flags[key] ??= values.every(Boolean);
        review ||= values.some(Boolean) && !values.every(Boolean);
        for (const old of oldKeys) delete flags[old];
        changed = true;
      }
      const overrides = config.overrides;
      if (overrides) {
        const notes: string[] = [];
        for (const method of previous) {
          const old = `aio-file-operator:${method}`;
          const override = overrides[old];
          if (!override) continue;
          const text = [
            override.displayName,
            override.description,
            override.example,
          ]
            .filter(Boolean)
            .join("\n");
          if (text) notes.push(`${method}：${text}`);
          delete overrides[old];
          changed = true;
        }
        // Old examples have a different signature; keep them available for editing only.
        if (notes.length) {
          overrides[`aio-file-operator:${name}`] ??= {
            enabled: false,
            description: notes.join("\n"),
          };
          review = true;
        }
      }
      if (changed)
        removed.push(
          review
            ? `文件方法已合并，请检查 ${name} 的权限与自定义说明`
            : `已合并文件方法 ${name} 的设置`
        );
    }
    const key = `${MEDIA_AGENT_TOOL_ID}_${MEDIA_GENERATE}`;
    const oldKeys = LEGACY_GENERATION_METHODS.map(
      (method) => `${MEDIA_AGENT_TOOL_ID}_${method}`
    );
    // Each former method required explicit opt-in. A partial grant cannot cover all media.
    let migrated = false;
    let review = false;
    for (const flags of [config.methodToggles, config.autoApproveMethods]) {
      if (!flags || !oldKeys.some((old) => old in flags)) continue;
      if (flags[key] === undefined) {
        flags[key] = oldKeys.every((old) => flags[old] === true);
        review ||= !flags[key] && oldKeys.some((old) => flags[old] === true);
      }
      for (const old of oldKeys) delete flags[old];
      migrated = true;
    }
    if (migrated)
      removed.push(
        review
          ? "媒体生成已合并，请在工具调用中确认「生成媒体」的启用和免审批设置"
          : "已合并媒体生成方法设置"
      );
  }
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
