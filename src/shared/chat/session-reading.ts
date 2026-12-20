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
import {
  dialogueMessage,
  readingMessageContent,
  readingVirtualAttachments,
} from "./reading-content";
import { projectReadingSteps } from "./reading-steps";
import type { ChatSessionIndex, ChatSessionDetail } from "./session";
import type { ChatMessageNode } from "./types/message";
import { getEffectiveMessageCount } from "./session-message-count";
import { filterSessionExportRoles, type StepMode } from "./export-roles";
export interface SessionReadingOptions {
  readingFormat?: "markdown" | "text";
  convertHtmlToMarkdown?: boolean;
  roles?: ChatMessageNode["role"][];
  includeUserProfile?: boolean;
  includeAgentInfo?: boolean;
  includeModelInfo?: boolean;
  includeTokenUsage?: boolean;
  includeAttachments?: boolean;
  includeErrors?: boolean;
  includeReasoning?: boolean;
  bodyOnly?: boolean;
  includeSpeaker?: boolean;
  stepMode?: StepMode;
}
export interface ExportProfile {
  id: string;
  name: string;
  models: { id: string; name?: string }[];
}
export interface SessionReadingPorts {
  resolveAssets?: (
    text: string,
    metadata: ChatMessageNode["metadata"]
  ) => string;
  formatDateTime(value: string | Date, pattern: string): string;
  getProfileById(id: string): ExportProfile | undefined;
  now(): Date;
  signal?: AbortSignal;
  maxBytes?: number;
}
const isEmoji = (str: string) =>
  !!str && str.length <= 4 && !/[\\/.]/.test(str);
const getOriginAgentName = (node: ChatMessageNode): string | null => {
  const origin = node.metadata?.origin;
  return origin?.kind === "agent"
    ? origin.actorDisplayName || origin.actorName || origin.actorId || null
    : null;
};
export async function renderSessionMarkdownTree(
  index: ChatSessionIndex,
  detail: ChatSessionDetail,
  options: SessionReadingOptions = {},
  ports: SessionReadingPorts
): Promise<string> {
  const { formatDateTime, getProfileById } = ports;
  // 设置默认值
  const {
    includeUserProfile = true,
    includeAgentInfo = true,
    includeModelInfo = true,
    includeTokenUsage = true,
    includeAttachments = true,
    includeErrors = true,
  } = options;

  const lines: string[] = [];
  const text = options.readingFormat === "text";
  const emphasis = (value: string, marker = "*") =>
    text ? value : `${marker}${value}${marker}`;
  const separator = text ? "" : "---";
  let bytes = 0;
  const encoder = new TextEncoder();
  const appendRaw = (...parts: string[]) => {
    for (const part of parts) {
      bytes += encoder.encode(part).length + (lines.length ? 1 : 0);
      if (ports.maxBytes !== undefined && bytes > ports.maxBytes)
        throw Error("导出内容超过 64 MiB，请使用分支导出");
      lines.push(part);
    }
  };
  // 收集全树中所有被压缩隐藏的节点 ID
  const allHiddenNodeIds = new Set<string>();
  Object.values(detail.nodes || {}).forEach((node) => {
    if (
      node.metadata?.isCompressionNode &&
      node.metadata.compressedNodeIds &&
      node.isEnabled !== false
    ) {
      node.metadata.compressedNodeIds.forEach((id) => allHiddenNodeIds.add(id));
    }
  });

  function* orderedNodes() {
    const pending = [detail.rootNodeId];
    while (pending.length) {
      const node = detail.nodes[pending.pop()!];
      if (!node) continue;
      if (node.id !== detail.rootNodeId) yield node;
      for (let i = node.childrenIds.length - 1; i >= 0; i--)
        pending.push(node.childrenIds[i]);
    }
  }
  const { visible, groups, grouped } = projectReadingSteps(
    orderedNodes(),
    options,
    ports.signal,
    allHiddenNodeIds
  );
  const bodies = new Map<string, string>();
  const retained = new Set<string>();
  for (const node of visible) {
    if (options.bodyOnly) {
      ports.signal?.throwIfAborted();
      const body = dialogueMessage(node, options, ports.resolveAssets);
      if (!body) continue;
      bodies.set(node.id, body);
    }
    retained.add(node.id);
  }
  const source = detail;
  detail = filterSessionExportRoles(detail, undefined, retained);
  if (options.bodyOnly) {
    const pending = [{ id: detail.rootNodeId, path: "", fork: false }];
    while (pending.length) {
      const { id, path, fork } = pending.pop()!;
      const body = bodies.get(id);
      if (body) {
        if (lines.length) appendRaw("");
        if (fork) appendRaw(emphasis(`分支 ${path}`, "**"), "");
        appendRaw(body);
      }
      const children = detail.nodes[id].childrenIds;
      for (let i = children.length - 1; i >= 0; i--) {
        const fork = children.length > 1;
        pending.push({
          id: children[i],
          fork,
          path: fork ? `${path ? path + "." : ""}${i + 1}` : path,
        });
      }
    }
    return lines.join("\n");
  }

  const append = appendRaw;
  append(
    `${text ? "" : "# "}完整对话记录: ${index.name}`,
    "",
    `导出时间：${formatDateTime(ports.now(), "yyyy-MM-dd HH:mm:ss")}`,
    `会话创建：${formatDateTime(index.createdAt, "yyyy-MM-dd HH:mm:ss")}`,
    `最后更新：${formatDateTime(index.updatedAt, "yyyy-MM-dd HH:mm:ss")}`,
    "",
    separator,
    ""
  );

  // 统计有效消息数量（排除根节点和未固化开场白）
  const totalNodes = getEffectiveMessageCount(detail.nodes, detail.rootNodeId);
  append(
    `${emphasis(groups.size ? "导出条目" : "总消息数", "**")}: ${totalNodes} 条${groups.size ? `（含 ${groups.size} 组步骤）` : ""}`
  );
  append("");
  append(separator);
  append("");

  function appendMessage(node: ChatMessageNode, indent: string) {
    // 格式化时间和状态
    const time = node.timestamp
      ? ` (${formatDateTime(node.timestamp, "HH:mm:ss")})`
      : "";
    const enabledStatus = node.isEnabled === false ? " [已禁用]" : "";

    // 根据角色确定图标和名称
    let roleIcon = "";
    let roleName = "";
    const nameStr = node.name ? ` [${node.name}]` : "";

    if (node.role === "user") {
      const userName =
        getOriginAgentName(node) ||
        (includeUserProfile
          ? node.metadata?.origin?.actorDisplayName ||
            node.metadata?.userProfileDisplayName ||
            node.metadata?.userProfileName ||
            "用户"
          : "用户");
      const userIcon =
        includeUserProfile &&
        !getOriginAgentName(node) &&
        node.metadata?.userProfileIcon &&
        isEmoji(node.metadata.userProfileIcon)
          ? node.metadata.userProfileIcon
          : "";
      roleIcon = userIcon;
      roleName = userName;
    } else if (node.role === "assistant") {
      const agentName =
        getOriginAgentName(node) ||
        (includeAgentInfo && node.metadata?.agentName
          ? node.metadata.agentName
          : "助手");
      const agentIcon =
        includeAgentInfo &&
        node.metadata?.agentIcon &&
        isEmoji(node.metadata.agentIcon)
          ? node.metadata.agentIcon
          : "";
      roleIcon = agentIcon;
      roleName = agentName;
    } else if (node.role === "tool") {
      roleIcon = "🛠️";
      roleName = "工具";
    } else {
      roleIcon = "⚙️";
      roleName = "系统";
    }

    // 添加消息标题（使用列表项）
    const roleLabel = roleIcon ? `${roleIcon} ${roleName}` : roleName;
    append(
      `${indent}- ${emphasis(roleLabel + nameStr, "**")}${time}${enabledStatus}`
    );

    // 添加元数据（缩进）
    const metaIndent = indent + "  ";

    if (node.role === "assistant" && node.metadata) {
      if (includeModelInfo) {
        if (node.metadata.profileId && node.metadata.modelId) {
          const profile = getProfileById(node.metadata.profileId);
          if (profile) {
            const model = profile.models.find(
              (m) => m.id === node.metadata!.modelId
            );
            if (model) {
              const modelName =
                node.metadata.modelName || model.name || model.id;
              append(
                metaIndent +
                  emphasis(`模型: ${modelName} | 渠道: ${profile.name}`)
              );
            }
          }
        } else if (node.metadata.modelName) {
          append(metaIndent + emphasis(`模型: ${node.metadata.modelName}`));
        }
      }
    }

    // 添加消息内容（需要适当缩进和换行处理）
    const messageContent =
      readingMessageContent(node, options, ports.resolveAssets) +
      readingVirtualAttachments(node.virtualAttachments, options);
    for (const line of messageContent.split("\n"))
      append(line.trim() ? metaIndent + line : "");
    // 添加附件信息
    if (includeAttachments && node.attachments && node.attachments.length > 0) {
      append(
        metaIndent +
          emphasis(`附件: ${node.attachments.map((a) => a.name).join(", ")}`)
      );
    }

    // 添加 Token 使用信息
    if (includeTokenUsage && node.metadata?.usage) {
      const usage = node.metadata.usage;
      append(
        metaIndent +
          emphasis(
            `Token: ${usage.totalTokens} (输入: ${usage.promptTokens}, 输出: ${usage.completionTokens})`
          )
      );
    }

    // 添加错误信息
    if (includeErrors && node.metadata?.error) {
      append(metaIndent + emphasis(`错误: ${node.metadata.error}`));
    }

    append(""); // 消息之间添加空行
  }

  // 按原树顺序迭代遍历，深层会话保持相同排版。
  const stack: { id: string; depth: number; marker?: string }[] = [
    { id: detail.rootNodeId, depth: 0 },
  ];
  while (stack.length) {
    ports.signal?.throwIfAborted();
    const { id: nodeId, depth, marker } = stack.pop()!;
    if (marker !== undefined) {
      append(marker, "");
      continue;
    }
    const node = detail.nodes?.[nodeId];
    if (!node) continue;

    const indent = "  ".repeat(depth);
    const group = groups.get(source.nodes[nodeId]);
    if (group) {
      append(`${indent}- ${group.label}`, "");
      if (group.details) {
        for (const member of group.details) {
          ports.signal?.throwIfAborted();
          appendMessage(member, indent + "  ");
        }
        append(indent + "  </details>", "");
      }
    } else if (nodeId !== detail.rootNodeId) appendMessage(node, indent);
    // A path stays at the same reading width until it actually forks.
    const childDepth =
      nodeId === detail.rootNodeId || (grouped && node.childrenIds.length === 1)
        ? depth
        : depth + 1;
    if (node.childrenIds && node.childrenIds.length > 0) {
      // 如果有多个子节点，说明有分支
      if (node.childrenIds.length > 1) {
        append(
          indent +
            "  " +
            emphasis(`[此处产生了 ${node.childrenIds.length} 条不同的对话路径]`)
        );
        append("");
      }

      for (let index = node.childrenIds.length - 1; index >= 0; index--) {
        stack.push({ id: node.childrenIds[index], depth: childDepth });
        if (node.childrenIds.length > 1)
          stack.push({
            id: "",
            depth: 0,
            marker: indent + "  " + emphasis("路径 " + (index + 1) + ":", "**"),
          });
      }
    }
  }

  return lines.join("\n");
}
