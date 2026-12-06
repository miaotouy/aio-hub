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

import type { ChatMessageNode } from "../../../../../../shared/chat/types/message";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";
import { resolveProfileAvatarPath } from "@/tools/user-profile-manager/utils/profileAssetUtils";

/**
 * 截断文本用于显示
 */
export function truncateText(text: string, maxLength: number = 150): string {
  if (text.length <= maxLength) return text;
  return text.substring(0, maxLength) + "...";
}

/**
 * 获取角色的头像和显示名称
 */
export function getRoleDisplay(
  node: ChatMessageNode,
  userProfileStore: any,
  agentStore: any
): { icon: string; name: string } {
  if (node.role === "user") {
    const userProfileId = node.metadata?.userProfileId;
    const currentProfile = userProfileStore.getEffectiveProfile(userProfileId);

    const name =
      node.metadata?.userProfileName ||
      currentProfile?.displayName ||
      currentProfile?.name ||
      "你";

    let target;
    if (node.metadata?.userProfileIcon && node.metadata?.userProfileId) {
      target = {
        id: node.metadata.userProfileId,
        icon: node.metadata.userProfileIcon,
      };
    } else {
      target = userProfileStore.getEffectiveProfile(userProfileId);
    }

    const icon = resolveProfileAvatarPath(target) || "👤";

    return { icon, name };
  } else if (node.role === "assistant") {
    const agentId = node.metadata?.agentId;
    const currentAgent = agentId ? agentStore.getAgentById(agentId) : null;

    const name =
      node.metadata?.agentName ||
      currentAgent?.displayName ||
      currentAgent?.name ||
      "助手";

    let target;
    if (node.metadata?.agentIcon && node.metadata?.agentId) {
      target = {
        id: node.metadata.agentId,
        icon: node.metadata.agentIcon,
      };
    } else {
      const agentId = node.metadata?.agentId;
      target = agentId ? agentStore.getAgentById(agentId) : null;
    }

    const icon = resolveAgentAvatarPath(target) || "🤖";

    return { icon, name };
  } else if (node.role === "tool") {
    const toolName =
      node.metadata?.toolCalls?.[0]?.toolName ||
      node.metadata?.toolCall?.toolName ||
      "工具";
    return { icon: "🔧", name: toolName };
  } else {
    return { icon: "⚙️", name: "系统" };
  }
}

/**
 * 获取副标题信息（模型、渠道）
 */
export function getSubtitleInfo(
  node: ChatMessageNode,
  agentStore: any,
  getProfileById: (id: string) => any,
  getModelIcon: (model: any) => string | undefined | null,
  getDisplayIconPath: (iconPath: string) => string
) {
  const metadata = node.metadata;
  if (!metadata || node.role !== "assistant") return null;

  const agent = metadata.agentId
    ? agentStore.getAgentById(metadata.agentId)
    : null;

  const profileId = metadata.profileId || agent?.profileId;
  const modelId = metadata.modelId || agent?.modelId;

  if (!profileId || !modelId) return null;

  const profile = getProfileById(profileId);
  if (!profile) return null;

  const model = profile.models.find((m: any) => m.id === modelId);
  if (!model) return null;

  const modelIcon =
    getModelIcon(model) ||
    (metadata.modelIcon ? getDisplayIconPath(metadata.modelIcon) : null);
  const profileIcon = profile.icon || profile.logoUrl;
  const displayModelName = metadata.modelName || model.name || model.id;

  return {
    profileName: profile.name,
    profileIcon: profileIcon,
    modelName: displayModelName,
    modelIcon: modelIcon || undefined,
  };
}
