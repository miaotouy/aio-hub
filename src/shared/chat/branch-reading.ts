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
import {
  filterSessionExportReasoning,
  getBranchExportPath,
} from "./export-content";
import { projectReadingSteps } from "./reading-steps";
import { messageAssetPattern } from "../agents/asset-bindings";
import { portableSessionPart } from "./content";
import { cloneVirtualAttachments } from "./virtual-attachments";
import { materializePresetMessage } from "./preset-content";
import { filterExportMessages, filterSessionExportRoles } from "./export-roles";
import type { ChatSessionDetail, ChatSessionIndex } from "./session";
import type { ChatMessageNode } from "./types/message";
import type { Asset } from "../../types/asset-management";
import type { ProcessableMessage } from "./context";
import type {
  SessionReadingOptions,
  SessionReadingPorts,
} from "./session-reading";
export interface BranchReadingOptions extends SessionReadingOptions {
  signal?: AbortSignal;
  mergePresetIntoMessages?: boolean;
  range?: [number, number];
  useContextPipeline?: boolean;
  processedMessages?: any[];
}
export interface BranchReadingPorts extends SessionReadingPorts {
  getUserById(id: string): { name: string; displayName?: string } | undefined;
  getAgentById(id: string): { name: string; displayName?: string } | undefined;
  readAttachmentText(
    assets: Asset[],
    modelId?: string,
    profileId?: string,
    signal?: AbortSignal
  ): Promise<{ assetId: string; content: string }[]>;
}
function boundedLines(initial: string[], maxBytes?: number) {
  const lines: string[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  const push = (...parts: string[]) => {
    for (const part of parts) {
      bytes += encoder.encode(part).length + (lines.length ? 1 : 0);
      if (maxBytes !== undefined && bytes > maxBytes)
        throw Error("分支导出超过 64 MiB，请缩小范围");
      lines.push(part);
    }
  };
  push(...initial);
  return { push, join: (separator: string) => lines.join(separator) };
}
const isEmoji = (str: string) =>
  !!str && str.length <= 4 && !/[\\/.]/.test(str);
const getOriginAgentName = (node: ChatMessageNode): string | null => {
  const origin = node.metadata?.origin;
  return origin?.kind === "agent"
    ? origin.actorDisplayName || origin.actorName || origin.actorId || null
    : null;
};
/** Read-only branch serialization. All identities and attachment text are supplied by the owner. */
export function createBranchReader(ports: BranchReadingPorts) {
  const { formatDateTime, getProfileById, readAttachmentText } = ports;
  const userProfileStore = { getProfileById: ports.getUserById };
  const agentStore = { getAgentById: ports.getAgentById };
  const formatProcessedContent = (content: string | any[]): string => {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return String(content);

    return content
      .map((part) => {
        if (part.type === "text") return part.text || "";
        if (part.type === "reasoning")
          return `\n\n**思考**\n\n${part.text || ""}\n\n**正文**\n\n`;
        if (part.type === "image_url") {
          return "\n> [图片占位符]\n";
        }
        if (part.type === "file") {
          return `\n> [文件: ${part.file_name || "未命名附件"}]\n`;
        }
        return "";
      })
      .filter(Boolean)
      .join("");
  };
  const processedContent = (
    msg: Pick<ProcessableMessage, "content" | "reasoningContent">,
    includeReasoning = true
  ) => {
    const content =
      Array.isArray(msg.content) && !includeReasoning
        ? msg.content.filter((part) => part.type !== "reasoning")
        : msg.content;
    const hasReasoningParts =
      Array.isArray(content) &&
      content.some((part) => part.type === "reasoning");
    return {
      content,
      ...(includeReasoning && !hasReasoningParts && msg.reasoningContent
        ? { reasoningContent: msg.reasoningContent }
        : {}),
    };
  };

  function resolveProcessedAssets(
    text: string,
    msg: ProcessableMessage,
    detail: ChatSessionDetail
  ) {
    const resolve = ports.resolveAssets;
    if (!resolve || !text.includes("agent-asset://")) return text;
    const metadata = (part: ProcessableMessage) =>
      part.sourceType === "session_history" && typeof part.sourceId === "string"
        ? detail.nodes[part.sourceId]?.metadata
        : undefined;
    if (!msg._mergedSources?.length) return resolve(text, metadata(msg));
    // Consecutive replies can share one payload and repeat the exact same self ref.
    // Use the original speakers only if all occurrences still line up after rewriting.
    const originals: Array<{ ref: string; source: ProcessableMessage }> = [];
    function visit(part: ProcessableMessage): void {
      if (part._mergedSources?.length)
        return part._mergedSources.forEach(visit);
      for (const ref of formatProcessedContent(part.content).match(
        messageAssetPattern
      ) ?? [])
        originals.push({ ref, source: part });
    }
    visit(msg);
    const refs = text.match(messageAssetPattern) ?? [];
    if (
      refs.length !== originals.length ||
      refs.some((ref, i) => ref !== originals[i].ref)
    )
      return text;
    let i = 0;
    return text.replace(messageAssetPattern, (ref) =>
      resolve(ref, metadata(originals[i++].source))
    );
  }

  const exportBranchAsMarkdown = async (
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    nodeId: string,
    includePreset: boolean = false,
    presetMessages: ChatMessageNode[] = [],
    options: BranchReadingOptions = {}
  ): Promise<string> => {
    const text = options.readingFormat === "text";
    const heading = (value: string, level = 2) =>
      text ? value : `${"#".repeat(level)} ${value}`;
    const emphasis = (value: string, marker = "*") =>
      text ? value : `${marker}${value}${marker}`;
    const separator = text ? "" : "---";
    // 设置默认值
    const {
      mergePresetIntoMessages = true,
      includeUserProfile = true,
      includeAgentInfo = true,
      includeModelInfo = true,
      includeTokenUsage = true,
      includeAttachments = true,
      includeErrors = true,
      useContextPipeline = false,
      processedMessages: unfilteredProcessedMessages = [],
    } = options;

    const processedMessages = filterExportMessages(
      unfilteredProcessedMessages,
      options.roles
    );

    // 管道结果为空或被筛空时仍导出管道结果。
    if (useContextPipeline && !options.bodyOnly) {
      const lines = boundedLines(
        [
          heading(
            `对话记录 (${options.convertHtmlToMarkdown ? "处理后内容的阅读版" : "真实 Payload"}): ${index.name}`,
            1
          ),
          "",
          `导出时间：${formatDateTime(ports.now(), "yyyy-MM-dd HH:mm:ss")}`,
          `消息统计：共 ${processedMessages.length} 条处理后消息`,
          "",
          options.convertHtmlToMarkdown
            ? `${text ? "" : "> "}此阅读版来自上下文管道处理结果，已将 HTML 转为可读内容。`
            : "> **提示**: 此导出包含经过上下文管道（宏解析、世界书注入、Token 裁剪等）处理后的真实请求内容。",
          "",
          separator,
          "",
        ],
        ports.maxBytes
      );

      processedMessages.forEach((msg) => {
        const roleMap: Record<string, string> = {
          system: "⚙️ 系统提示 (System)",
          user: "👤 用户 (User)",
          assistant: "🤖 助手 (Assistant)",
          tool: "🛠️ 工具调用 (Tool)",
        };

        lines.push(heading(roleMap[msg.role] || msg.role));
        lines.push("");
        const exported = processedContent(msg, options.includeReasoning);
        const parts: ChatMessageNode["content"] =
          typeof exported.content === "string"
            ? [{ id: "payload", type: "text" as const, text: exported.content }]
            : (Array.isArray(exported.content) ? exported.content : []).map(
                (part, i) => ({
                  id: `payload-${i}`,
                  type:
                    part.type === "reasoning"
                      ? ("reasoning" as const)
                      : ("text" as const),
                  text:
                    part.type === "reasoning"
                      ? part.text || ""
                      : formatProcessedContent([part]),
                })
              );
        if (exported.reasoningContent)
          parts.unshift({
            id: "payload-reasoning",
            type: "reasoning",
            text: exported.reasoningContent,
          });
        lines.push(
          resolveProcessedAssets(
            readingMessageContent({ content: parts }, options),
            msg,
            detail
          )
        );
        lines.push("");
        lines.push(separator);
        lines.push("");
      });

      return lines.join("\n");
    }

    let messagePath = getBranchExportPath(detail, nodeId);

    // 应用导出范围过滤
    if (options.range) {
      const [start, end] = options.range;
      messagePath = messagePath.slice(start - 1, end);
    }
    const { visible, groups } = projectReadingSteps(
      messagePath,
      options,
      options.signal
    );
    messagePath = visible;
    if (options.bodyOnly) {
      const lines = boundedLines([], ports.maxBytes);
      let first = true;
      for (const node of messagePath) {
        options.signal?.throwIfAborted();
        const body = dialogueMessage(node, options, ports.resolveAssets);
        if (!body) continue;
        if (!first) lines.push("");
        lines.push(body);
        first = false;
      }
      return lines.join("\n");
    }
    const groupCount = groups.size;
    if (includePreset) {
      const presets = projectReadingSteps(
        presetMessages.map(materializePresetMessage),
        options,
        options.signal
      );
      presetMessages = presets.visible;
      for (const [head, group] of presets.groups) groups.set(head, group);
    }
    const lines = boundedLines(
      [
        heading(`对话记录: ${index.name}`, 1),
        "",
        `导出时间：${formatDateTime(ports.now(), "yyyy-MM-dd HH:mm:ss")}`,
        groupCount
          ? `导出条目：共 ${messagePath.length} 条（含 ${groupCount} 组步骤）`
          : `消息统计：共 ${messagePath.length} 条消息`,
      ],
      ports.maxBytes
    );

    // 在顶部添加参与者信息
    const participants: string[] = [];

    // 收集所有参与的用户和智能体
    if (includeUserProfile) {
      const uniqueUsers = new Set<string>();
      messagePath.forEach((node) => {
        if (node.role === "user" && node.metadata?.userProfileName) {
          uniqueUsers.add(node.metadata.userProfileName);
        }
      });

      if (uniqueUsers.size > 0) {
        participants.push(`用户: ${Array.from(uniqueUsers).join(", ")}`);
      }
    }

    if (includeAgentInfo) {
      const uniqueAgents = new Set<string>();
      messagePath.forEach((node) => {
        if (node.role === "assistant" && node.metadata?.agentName) {
          uniqueAgents.add(node.metadata.agentName);
        }
      });

      if (uniqueAgents.size > 0) {
        participants.push(`智能体: ${Array.from(uniqueAgents).join(", ")}`);
      }
    }

    if (participants.length > 0) {
      lines.push(`对话参与者：${participants.join(" | ")}`);
    }

    lines.push("");
    lines.push(separator);
    lines.push("");

    // Only open the selected group here; a summary never serializes parameters or results.
    function* expand(messages: ChatMessageNode[]) {
      for (const head of messages) {
        const group = groups.get(head);
        if (!group) {
          yield head;
          continue;
        }
        lines.push(group.label, "");
        if (group.details) {
          yield* group.details;
          lines.push("</details>", "");
        }
        lines.push(separator, "");
      }
    }
    let allMessages = messagePath;
    if (includePreset && presetMessages.length) {
      if (mergePresetIntoMessages)
        allMessages = [...presetMessages, ...messagePath];
      else {
        lines.push(heading("📋 智能体预设消息"), "");
        for (const node of expand(presetMessages)) {
          const nameStr = node.name ? ` - ${node.name}` : "";
          const role = {
            system: "系统提示",
            user: "用户",
            tool: "工具",
            assistant: "助手",
          }[node.role];
          lines.push(
            heading(`${role}${nameStr}`, 3),
            "",
            readingMessageContent(node, options, ports.resolveAssets) +
              readingVirtualAttachments(node.virtualAttachments, options),
            ""
          );
        }
        lines.push(separator, "", heading("💬 会话消息"), "");
      }
    }
    // 添加消息
    for (const node of expand(allMessages)) {
      options.signal?.throwIfAborted();
      const time = node.timestamp
        ? ` (${formatDateTime(node.timestamp, "HH:mm:ss")})`
        : "";
      const enabledStatus = node.isEnabled === false ? " [已禁用]" : "";

      if (node.role === "user") {
        // 委派指令沿用 user role，展示时以发起 Agent 的身份为准。
        let userName = getOriginAgentName(node) || "用户";
        if (includeUserProfile && !getOriginAgentName(node)) {
          if (
            node.metadata?.origin?.actorDisplayName ||
            node.metadata?.userProfileDisplayName ||
            node.metadata?.userProfileName
          ) {
            userName =
              node.metadata.origin?.actorDisplayName ||
              node.metadata.userProfileDisplayName ||
              node.metadata.userProfileName ||
              userName;
          } else if (node.metadata?.userProfileId) {
            // 尝试从 Store 获取最新信息作为回退
            const profile = userProfileStore.getProfileById(
              node.metadata.userProfileId
            );
            if (profile) {
              userName = profile.displayName || profile.name;
            }
          }
        }

        const userIcon =
          includeUserProfile &&
          !getOriginAgentName(node) &&
          node.metadata?.userProfileIcon &&
          isEmoji(node.metadata.userProfileIcon)
            ? node.metadata.userProfileIcon
            : "";

        const userLabel = userIcon ? `${userIcon} ${userName}` : userName;
        lines.push(heading(`${userLabel}${time}${enabledStatus}`));
        lines.push("");
      } else if (node.role === "assistant") {
        // 助手消息
        let agentName = getOriginAgentName(node) || "助手";
        if (includeAgentInfo && !getOriginAgentName(node)) {
          if (node.metadata?.agentName) {
            agentName = node.metadata.agentName;
          } else if (node.metadata?.agentId) {
            // 尝试从 Store 获取最新信息作为回退
            const agent = agentStore.getAgentById(node.metadata.agentId);
            if (agent) {
              agentName = agent.displayName || agent.name;
            }
          }
        }

        const agentIcon =
          includeAgentInfo &&
          node.metadata?.agentIcon &&
          isEmoji(node.metadata.agentIcon)
            ? node.metadata.agentIcon
            : "";

        const agentLabel = agentIcon ? `${agentIcon} ${agentName}` : agentName;
        lines.push(heading(`${agentLabel}${time}${enabledStatus}`));
        lines.push("");

        // 添加模型信息
        const metadata = node.metadata;
        if (metadata && includeModelInfo) {
          if (metadata.profileId && metadata.modelId) {
            const profile = getProfileById(metadata.profileId);
            if (profile) {
              const model = profile.models.find(
                (m) => m.id === metadata.modelId
              );
              if (model) {
                const modelName = metadata.modelName || model.name || model.id;
                lines.push(emphasis(`模型: ${modelName} (${profile.name})`));
                lines.push("");
              }
            }
          } else if (metadata.modelName) {
            lines.push(emphasis(`模型: ${metadata.modelName}`));
            lines.push("");
          }
        }
      } else if (node.role === "tool") {
        lines.push(heading(`🛠️ 工具${time}${enabledStatus}`));
        lines.push("");
      } else {
        // 系统消息
        lines.push(heading(`⚙️ 系统${time}${enabledStatus}`));
        lines.push("");
      }

      // 消息内容
      let messageContent =
        readingMessageContent(node, options, ports.resolveAssets) +
        readingVirtualAttachments(node.virtualAttachments, options);
      // 解析附件并替换占位符/追加内容
      if (
        includeAttachments &&
        node.attachments &&
        node.attachments.length > 0
      ) {
        const resolved = await readAttachmentText(
          node.attachments,
          node.metadata?.modelId || "",
          node.metadata?.profileId || "",
          options.signal
        );

        options.signal?.throwIfAborted();
        const textAttachmentsMap = new Map<string, string>();
        const claimedAssetIds = new Set<string>();

        resolved.forEach((r) => {
          if (r.content) {
            textAttachmentsMap.set(r.assetId, r.content);
          }
        });

        // 1. 替换占位符 【file::assetId】
        const placeholderRegex = /【file::([a-zA-Z0-9_-]+)】/g;
        messageContent = messageContent.replace(
          placeholderRegex,
          (match, assetId) => {
            const textContent = textAttachmentsMap.get(assetId);
            if (textContent) {
              claimedAssetIds.add(assetId);
              return textContent;
            }
            return match;
          }
        );

        // 2. 追加未被占位符认领的转写内容
        const unclaimedTexts: string[] = [];
        resolved.forEach((r) => {
          if (r.content && !claimedAssetIds.has(r.assetId)) {
            unclaimedTexts.push(r.content);
          }
        });

        if (unclaimedTexts.length > 0) {
          messageContent += "\n" + unclaimedTexts.join("\n");
        }
      }

      lines.push(messageContent);
      lines.push("");

      // 添加附件信息
      if (
        includeAttachments &&
        node.attachments &&
        node.attachments.length > 0
      ) {
        lines.push(emphasis("附件", "**") + ":");
        node.attachments.forEach((attachment) => {
          lines.push(`- ${attachment.name} (${attachment.type})`);
        });
        lines.push("");
      }

      // 添加 Token 使用信息
      if (includeTokenUsage && node.metadata?.usage) {
        const usage = node.metadata.usage;
        lines.push(
          emphasis(
            `Token 使用: ${usage.totalTokens} (输入: ${usage.promptTokens}, 输出: ${usage.completionTokens})`
          )
        );
        lines.push("");
      }

      // 添加错误信息
      if (includeErrors && node.metadata?.error) {
        lines.push(`${emphasis("错误", "**")}: ${node.metadata.error}`);
        lines.push("");
      }

      // 添加分隔线（在消息之间）
      lines.push(separator);
      lines.push("");
    }

    return lines.join("\n");
  };

  /**
   * 导出分支为 JSON（从指定节点开始的路径）
   * @param index 会话索引
   * @param detail 会话详情
   * @param nodeId 目标节点 ID
   * @param includePreset 是否包含预设消息
   * @param presetMessages 预设消息列表（如果需要包含）
   * @param options 细粒度导出选项
   */
  const exportBranchAsJson = async (
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    nodeId: string,
    includePreset: boolean = false,
    presetMessages: ChatMessageNode[] = [],
    options: BranchReadingOptions = {}
  ): Promise<any> => {
    presetMessages = filterExportMessages(
      presetMessages.map(materializePresetMessage),
      options.roles
    );
    // 设置默认值
    const {
      mergePresetIntoMessages = true,
      includeUserProfile = true,
      includeAgentInfo = true,
      includeModelInfo = true,
      includeTokenUsage = true,
      includeAttachments = true,
      includeErrors = true,
      useContextPipeline = false,
      processedMessages: unfilteredProcessedMessages = [],
    } = options;

    const processedMessages = filterExportMessages(
      unfilteredProcessedMessages,
      options.roles
    );

    // 管道结果为空或被筛空时仍导出管道结果。
    if (useContextPipeline) {
      return {
        session: {
          name: index.name,
          createdAt: index.createdAt,
          updatedAt: index.updatedAt,
        },
        exportType: "real_payload",
        exportTime: ports.now().toISOString(),
        messageCount: processedMessages.length,
        messages: processedMessages.map((msg) => ({
          role: msg.role,
          ...processedContent(msg, options.includeReasoning),
          sourceType: msg.sourceType,
          sourceId: msg.sourceId,
          ...(msg.sourceType === "session_history" &&
          typeof msg.sourceId === "string" &&
          detail.nodes[msg.sourceId]?.metadata?.assetBindings
            ? {
                assetBindings:
                  detail.nodes[msg.sourceId].metadata?.assetBindings,
              }
            : {}),
        })),
      };
    }

    let messagePath = getBranchExportPath(detail, nodeId);

    // 应用导出范围过滤
    if (options.range) {
      const [start, end] = options.range;
      messagePath = messagePath.slice(start - 1, end);
    }
    messagePath = filterExportMessages(messagePath, options.roles);

    interface ExportMessage {
      role: string;
      name?: string;
      content: ChatMessageNode["content"];
      timestamp: number;
      isEnabled?: boolean;
      user?: { name: string; icon?: string };
      agent?: { name: string; icon?: string };
      model?: { name: string; id?: string; provider?: string };
      attachments?: { name: string; type: string; id: string }[];
      virtualAttachments?: import("./types/virtual-attachment").VirtualTextAttachment[];
      tokenUsage?: { total: number; prompt: number; completion: number };
      error?: string;
    }

    interface ExportResult {
      session: {
        name: string;
        createdAt: string;
        updatedAt: string;
      };
      exportTime: string;
      messageCount: number;
      messages: ExportMessage[];
      presetMessages?: any[]; // 预设消息结构可能较复杂，暂用 any 或根据实际情况定义
    }

    const result: ExportResult = {
      session: {
        name: index.name,
        createdAt: index.createdAt,
        updatedAt: index.updatedAt,
      },
      exportTime: ports.now().toISOString(),
      messageCount: messagePath.length,
      messages: [] as ExportMessage[],
    };

    // 准备要导出的消息列表
    let allMessages: ChatMessageNode[] = [];

    if (includePreset && presetMessages.length > 0) {
      if (mergePresetIntoMessages) {
        // 合并模式：将预设消息和会话消息合并到一起
        allMessages = [...presetMessages, ...messagePath];
      } else {
        // 分离模式：预设消息单独存放
        result.presetMessages = presetMessages.map((node) => {
          const msg: any = {
            role: node.role,
            name: node.name,
            content:
              options.includeReasoning === false
                ? node.content.filter((part) => part.type !== "reasoning")
                : node.content,
            timestamp: node.timestamp,
          };
          return msg;
        });
        allMessages = messagePath;
      }
    } else {
      // 不包含预设，只添加会话消息
      allMessages = messagePath;
    }

    // 添加消息
    allMessages.forEach((node) => {
      const msg: any = {
        role: node.role,
        name: node.name,
        content:
          options.includeReasoning === false
            ? node.content.filter((part) => part.type !== "reasoning")
            : node.content,
        timestamp: node.timestamp,
        isEnabled: node.isEnabled,
        ...(node.metadata?.toolCallsRequested?.length
          ? {
              toolCallsRequested: node.metadata.toolCallsRequested.map(
                ({ requestId, toolName, args }) => ({
                  requestId,
                  toolName,
                  args,
                })
              ),
            }
          : {}),
        ...(node.metadata?.assetBindings
          ? { assetBindings: node.metadata.assetBindings }
          : {}),
      };

      // 用户信息
      if (
        node.role === "user" &&
        includeUserProfile &&
        node.metadata?.userProfileName
      ) {
        msg.user = {
          name: node.metadata.userProfileName,
          icon: node.metadata.userProfileIcon,
        };
      }

      // 智能体信息
      if (node.role === "assistant" && node.metadata) {
        if (includeAgentInfo && node.metadata.agentName) {
          msg.agent = {
            name: node.metadata.agentName,
            icon: node.metadata.agentIcon,
          };
        }

        // 模型信息
        if (includeModelInfo) {
          if (node.metadata.profileId && node.metadata.modelId) {
            const profile = getProfileById(node.metadata.profileId);
            if (profile) {
              const model = profile.models.find(
                (m) => m.id === node.metadata!.modelId
              );
              if (model) {
                msg.model = {
                  name: node.metadata.modelName || model.name || model.id,
                  id: model.id,
                  provider: profile.name,
                };
              }
            }
          } else if (node.metadata.modelName) {
            msg.model = {
              name: node.metadata.modelName,
            };
          }
        }
      }

      if (node.virtualAttachments?.length)
        msg.virtualAttachments = cloneVirtualAttachments(
          node.virtualAttachments
        );

      // 附件信息
      if (
        includeAttachments &&
        node.attachments &&
        node.attachments.length > 0
      ) {
        msg.attachments = node.attachments.map((att) => ({
          name: att.name,
          type: att.type,
          id: att.id,
        }));
      }

      // Token 使用信息
      if (includeTokenUsage && node.metadata?.usage) {
        msg.tokenUsage = {
          total: node.metadata.usage.totalTokens,
          prompt: node.metadata.usage.promptTokens,
          completion: node.metadata.usage.completionTokens,
        };
      }

      // 错误信息
      if (includeErrors && node.metadata?.error) {
        msg.error = node.metadata.error;
      }

      result.messages.push(msg);
    });

    return result;
  };

  /**
   * 导出分支为 Raw JSON（包含原始节点数据）
   */
  const exportBranchAsRaw = (
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    nodeId: string,
    options: BranchReadingOptions = {}
  ): string => {
    const branchNodes: Record<string, ChatMessageNode> = {};
    let currentId: string | null = nodeId;
    const sessionNodes = detail.nodes;

    while (currentId !== null && sessionNodes) {
      const node: ChatMessageNode | undefined = sessionNodes[currentId];
      if (node) {
        branchNodes[currentId] = node;
      }
      currentId = node ? node.parentId : null;
    }

    // 处理 Raw 格式的范围过滤
    let finalNodes = branchNodes;
    if (options.range) {
      const [start, end] = options.range;
      // 将节点按回溯顺序排列（从根到叶子的顺序）
      const nodeIds: string[] = [];
      let cid: string | null = nodeId;
      while (cid && detail.nodes[cid]) {
        nodeIds.unshift(cid);
        const node: ChatMessageNode = detail.nodes[cid];
        cid = node.parentId;
      }

      // 排除根节点
      const messageNodeIds = nodeIds.filter((id) => id !== detail.rootNodeId);
      const slicedIds = new Set(messageNodeIds.slice(start - 1, end));

      finalNodes = {};
      Object.entries(branchNodes).forEach(([id, node]) => {
        if (slicedIds.has(id)) {
          finalNodes[id] = node;
        }
      });
    }

    const rawBranchData = {
      index: portableSessionPart(index),
      detail: portableSessionPart(
        filterSessionExportReasoning(
          filterSessionExportRoles(
            detail,
            options.roles,
            new Set(Object.keys(finalNodes))
          ),
          options.includeReasoning
        )
      ),
    };

    return JSON.stringify(rawBranchData, null, 2);
  };

  return { exportBranchAsMarkdown, exportBranchAsJson, exportBranchAsRaw };
}
