// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { PreviewEnvironment } from "@/shared/chat/preview-artifacts";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { mergeStyleOptions } from "@/tools/rich-text-renderer/utils/styleUtils";
import { useChatSettings } from "../composables/settings/useChatSettings";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";
import { buildRichTextRendererSettings } from "./richTextRendererSettings";

export type ChatVisualPreviewEnvironment = PreviewEnvironment;

function contentWidth(element: HTMLElement) {
  const style = getComputedStyle(element);
  return (
    element.clientWidth -
    (parseFloat(style.paddingLeft) || 0) -
    (parseFloat(style.paddingRight) || 0)
  );
}

function messageWidth(list?: HTMLElement, column?: HTMLElement) {
  const rows = list?.querySelector<HTMLElement>(".chat-message-rows");
  // Short bubbles shrink to their text. Use the available width for a new work.
  if (rows?.classList.contains("mode-bubble")) {
    const style = getComputedStyle(rows);
    const read = (name: string, fallback: number) =>
      parseFloat(style.getPropertyValue(name)) || fallback;
    const avatar = rows.classList.contains("avatar-outside")
      ? read("--avatar-outside-size", 48) + read("--avatar-outside-gap", 8)
      : 0;
    return (
      Math.min(
        (rows.clientWidth * read("--bubble-max-width-percent", 75)) / 100 -
          avatar,
        read("--bubble-max-width-px", 720)
      ) - 32
    );
  }
  if (column) return contentWidth(column);
  return list ? contentWidth(list) - 32 : 0;
}

/** Call in the originating chat window at submission, before the user can change chats. */
export function getChatVisualPreviewEnvironment(
  agentId?: string | null
): ChatVisualPreviewEnvironment {
  const { uiPreferences: ui } = useChatSettings().settings.value;
  const id = agentId ?? useLlmChatUiState().currentAgentId.value;
  const agent = id ? useAgentStore().getAgentById(id) : undefined;
  const list = Array.from(
    document.querySelectorAll<HTMLElement>(".chat-area-container .message-list")
  ).find((el) => el.clientWidth > 0);
  const column = Array.from(
    list?.querySelectorAll<HTMLElement>(
      ".message-assistant .message-content .original-column"
    ) ?? []
  )
    .reverse()
    .find((el) => el.clientWidth > 0);
  const width = Math.floor(messageWidth(list, column));
  return {
    width: width > 0 ? width : 720,
    dark: document.documentElement.classList.contains("dark"),
    fontFamily: getComputedStyle(column ?? list ?? document.body).fontFamily,
    fontSize:
      (column && parseFloat(getComputedStyle(column).fontSize)) || ui.fontSize,
    lineHeight: ui.lineHeight,
    letterSpacing: ui.letterSpacing,
    renderer: buildRichTextRendererSettings(ui, {
      screenshotMode: true,
      toolDisplay: agent?.toolDisplay,
      defaultToolCallCollapsed: agent?.defaultToolCallCollapsed,
    }),
    styleOptions: mergeStyleOptions(
      ui.markdownStyle,
      agent?.richTextStyleOptions
    ),
    llmThinkRules:
      agent?.llmThinkRules && JSON.parse(JSON.stringify(agent.llmThinkRules)),
  };
}
