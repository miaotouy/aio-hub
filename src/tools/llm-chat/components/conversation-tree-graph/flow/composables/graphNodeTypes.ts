// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Asset } from "@/types/asset-management";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { GraphNodeGroup } from "./graphPresentation";
import type { MessageAction } from "@/shared/content-transform";

export interface GraphNodeData {
  name: string;
  avatar: string;
  contentPreview: string;
  actions?: MessageAction[];
  isActiveLeaf: boolean;
  isEnabled: boolean;
  timestamp: string;
  role: ChatMessageNode["role"];
  status: ChatMessageNode["status"];
  errorMessage?: string;
  subtitleInfo: {
    profileName: string;
    profileIcon: string | undefined;
    modelName: string;
    modelIcon: string | undefined;
  } | null;
  colors: { background: string; border: string };
  tokens?: { total: number; prompt?: number; completion?: number } | null;
  attachments?: Asset[];
  hasThinking?: boolean;
  thinkingPreview?: string | null;
  isCompressionNode?: boolean;
  isExpanded?: boolean;
  originalMessageCount?: number;
  originalTokenCount?: number;
  modelId?: string;
  profileId?: string;
  /** 按正文长度估算的基准宽度，短消息紧凑、长内容更宽。 */
  nodeWidth?: number;
  group?: GraphNodeGroup;
  memberData?: { message: ChatMessageNode; data: GraphNodeData }[];
  selectedMemberId?: string;
}
