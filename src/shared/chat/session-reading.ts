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
import { readingMessageContent } from "./reading-content";
import { transformContent } from "../content-transform";
import type { ChatSessionIndex, ChatSessionDetail } from "./session";
import type { ChatMessageNode } from "./types/message";
import { formatVirtualAttachments } from "./virtual-attachments";
import { getEffectiveMessageCount } from "./session-message-count";
import { filterExportMessages } from "./export-roles";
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
}
export interface ExportProfile {
  id: string;
  name: string;
  models: { id: string; name?: string }[];
}
export interface SessionReadingPorts {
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
  const append = (...parts: string[]) =>
    appendRaw(
      ...parts.map((part) => {
        if (options.readingFormat !== "text") return part;
        const indent = part.match(/^[ \t]*/)?.[0] ?? "";
        return (
          indent +
          transformContent(part.trimStart(), {
            format: "text",
            purpose: "reading",
          })
        );
      })
    );
  append(
    `# 完整对话记录: ${index.name}`,
    "",
    `导出时间：${formatDateTime(ports.now(), "yyyy-MM-dd HH:mm:ss")}`,
    `会话创建：${formatDateTime(index.createdAt, "yyyy-MM-dd HH:mm:ss")}`,
    `最后更新：${formatDateTime(index.updatedAt, "yyyy-MM-dd HH:mm:ss")}`,
    "",
    "---",
    ""
  );

  // 统计有效消息数量（排除根节点和未固化开场白）
  const totalNodes = getEffectiveMessageCount(
    Object.fromEntries(
      filterExportMessages(Object.values(detail.nodes), options.roles).map(
        (node) => [node.id, node]
      )
    ),
    detail.rootNodeId
  );
  append(`**总消息数**: ${totalNodes} 条`);
  append("");
  append("---");
  append("");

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

    const isHidden = allHiddenNodeIds.has(nodeId);

    // 跳过系统根节点（不显示）
    if (node.id === detail.rootNodeId) {
      // 直接遍历根节点的子节点
      for (const id of [...node.childrenIds].reverse())
        stack.push({ id, depth });
      continue;
    }

    // 如果节点被隐藏，我们不渲染它，但需要继续遍历它的子节点
    if (isHidden || (options.roles && !options.roles.includes(node.role))) {
      if (node.childrenIds && node.childrenIds.length > 0) {
        for (const id of [...node.childrenIds].reverse())
          stack.push({ id, depth });
      }
      continue;
    }

    // 生成缩进（每层 2 个空格）
    const indent = "  ".repeat(depth);

    // 格式化时间和状态
    const time = node.timestamp
      ? formatDateTime(node.timestamp, "HH:mm:ss")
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
    append(`${indent}- **${roleLabel}${nameStr}** (${time})${enabledStatus}`);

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
                `${metaIndent}*模型: ${modelName} | 渠道: ${profile.name}*`
              );
            }
          }
        } else if (node.metadata.modelName) {
          append(`${metaIndent}*模型: ${node.metadata.modelName}*`);
        }
      }
    }

    // 添加消息内容（需要适当缩进和换行处理）
    let messageContent =
      readingMessageContent(node, options) +
      formatVirtualAttachments(node.virtualAttachments);
    if (options.readingFormat === "text")
      messageContent = transformContent(messageContent, {
        format: "text",
        purpose: "reading",
      });
    const contentLines = messageContent.split("\n");
    contentLines.forEach((line, index) => {
      if (index === 0 && line.trim()) {
        appendRaw(`${metaIndent}${line}`);
      } else if (line.trim()) {
        appendRaw(`${metaIndent}${line}`);
      } else {
        append("");
      }
    });

    // 添加附件信息
    if (includeAttachments && node.attachments && node.attachments.length > 0) {
      append(
        `${metaIndent}*附件: ${node.attachments.map((a) => a.name).join(", ")}*`
      );
    }

    // 添加 Token 使用信息
    if (includeTokenUsage && node.metadata?.usage) {
      const usage = node.metadata.usage;
      append(
        `${metaIndent}*Token: ${usage.totalTokens} (输入: ${usage.promptTokens}, 输出: ${usage.completionTokens})*`
      );
    }

    // 添加错误信息
    if (includeErrors && node.metadata?.error) {
      append(`${metaIndent}*错误: ${node.metadata.error}*`);
    }

    append(""); // 消息之间添加空行

    // 递归遍历子节点
    if (node.childrenIds && node.childrenIds.length > 0) {
      // 如果有多个子节点，说明有分支
      if (node.childrenIds.length > 1) {
        append(
          `${indent}  *[此处产生了 ${node.childrenIds.length} 条不同的对话路径]*`
        );
        append("");
      }

      for (let index = node.childrenIds.length - 1; index >= 0; index--) {
        stack.push({ id: node.childrenIds[index], depth: depth + 1 });
        if (node.childrenIds.length > 1)
          stack.push({
            id: "",
            depth: 0,
            marker: indent + "  **路径 " + (index + 1) + ":**",
          });
      }
    }
  }

  return lines.join("\n");
}
