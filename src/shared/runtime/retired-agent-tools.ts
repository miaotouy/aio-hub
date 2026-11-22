// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ChatAgent } from "../agents/types";
import {
  LEGACY_MEDIA_AGENT_TOOL_ID,
  MEDIA_AGENT_TOOL_ID,
} from "./media-generation";

const retired = new Map<string, string>([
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
    if (changed) removed.push(name);
  }
  return removed;
}
