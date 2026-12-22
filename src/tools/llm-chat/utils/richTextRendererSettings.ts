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

import type { ChatSettings } from "../../../shared/chat/types/settings";
import {
  toolDisplayPreferences,
  resolveToolDisplay,
} from "@/shared/chat/tool-display";
import type { AgentBaseConfig } from "@/shared/agents/types";

/**
 * 将聊天全局渲染偏好与 Agent 文字动效覆盖映射为 RichTextRenderer props。
 *
 * 所有聊天渲染入口都应复用此函数，避免普通消息、压缩消息、工具预览等
 * 场景各自维护一份不完整的设置透传列表。
 */
export function buildRichTextRendererSettings(
  uiPreferences: ChatSettings["uiPreferences"],
  overrides: Pick<
    AgentBaseConfig,
    "streamEffect" | "defaultToolCallCollapsed" | "toolDisplay"
  > & {
    screenshotMode?: boolean;
  } = {}
) {
  const toolDisplay = {
    global: toolDisplayPreferences(uiPreferences),
    agent: toolDisplayPreferences(overrides),
  };
  return {
    version: uiPreferences.rendererVersion,
    imageMaxWidth: uiPreferences.messageImageMaxWidth,
    defaultRenderHtml: uiPreferences.defaultRenderHtml,
    seamlessMode: uiPreferences.seamlessMode,
    defaultCodeBlockExpanded: uiPreferences.defaultCodeBlockExpanded,
    toolDisplay,
    defaultToolCallCollapsed: resolveToolDisplay(toolDisplay, { kind: "tool" })
      .collapsed,
    enableCdnLocalizer: uiPreferences.enableCdnLocalizer,
    allowExternalScripts: uiPreferences.allowExternalScripts,
    allowDangerousHtml: uiPreferences.allowDangerousHtml,
    throttleMs: uiPreferences.rendererThrottleMs,
    smoothingEnabled: uiPreferences.smoothingEnabled,
    throttleEnabled: uiPreferences.throttleEnabled,
    safetyGuardEnabled: uiPreferences.safetyGuardEnabled,
    vcpFuzzyModeEnabled: uiPreferences.vcpFuzzyModeEnabled,
    enableEnterAnimation: uiPreferences.enableEnterAnimation,
    streamEffect: overrides.screenshotMode
      ? "none"
      : overrides.streamEffect && overrides.streamEffect !== "inherit"
        ? overrides.streamEffect
        : (uiPreferences.streamEffect ?? "none"),
    showTokenCount: uiPreferences.showTokenCountForBlocks,
  };
}

/**
 * 解析聊天消息渲染器的节点进入动画总开关。
 *
 * 流式生成状态不应在这里禁用动画：具体节点是否适合播放动画由
 * AstNodeRenderer 的节点类型规则决定，流式结束后的防重播由
 * RichTextRenderer 自身负责。截图模式则必须关闭动画以保证输出稳定。
 */
export function resolveMessageEnterAnimationEnabled(
  enabled: boolean,
  screenshotMode: boolean
): boolean {
  return enabled && !screenshotMode;
}
