// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { nextTick, shallowRef, watch, type Ref } from "vue";
import {
  registerChatView,
  type WakeTargetGetter,
} from "@/services/agent-control/message-shot";
import { redactText, sensitiveSelector } from "@/services/agent-control/redact";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { captureMessagesAndStitch } from "../../utils/screenshotCapture";
import {
  SCREENSHOT_BG_CONFIG_DEFAULT,
  SCREENSHOT_PADDING_DEFAULT,
} from "./screenshotTypes";
import type ScreenshotRenderer from "./ScreenshotRenderer.vue";

export function useControlShot(
  session: () => string | undefined,
  rows: Ref<ChatMessageNode[]>,
  target: WakeTargetGetter
) {
  const chatRoot = shallowRef<HTMLElement>();
  const controlRenderer = shallowRef<InstanceType<typeof ScreenshotRenderer>>();
  const shot = shallowRef<{
    messages: ChatMessageNode[];
    width: number;
    session: string;
  }>();
  watch(chatRoot, (root, _, cleanup) => {
    if (!root) return;
    cleanup(
      registerChatView(root, {
        session,
        target,
        rows: () => rows.value,
        async render(ids, width, scale) {
          const messages = rows.value.filter((m) => ids.includes(m.id));
          shot.value = { messages, width, session: session()! };
          try {
            await nextTick();
            await document.fonts.ready;
            await new Promise((resolve) => setTimeout(resolve, 200));
            const elements = controlRenderer.value?.getMessageElements() ?? [];
            const check = () => {
              if (
                !elements.length ||
                !elements.every((el) => el.isConnected) ||
                session() !== shot.value?.session
              )
                throw Object.assign(Error(), { code: "CHAT_REQUIRED" });
              for (const el of elements) {
                const text = el.innerText;
                if (
                  el.querySelector(sensitiveSelector) ||
                  redactText(text) !== text
                )
                  throw Object.assign(Error(), { code: "SHOT_PRIVATE" });
              }
            };
            check();
            if (
              elements.reduce((n, e) => n + e.offsetHeight + 16, 32) * scale >
              32000
            )
              throw Object.assign(Error(), { code: "SHOT_SIZE" });
            const gap = parseFloat(
              getComputedStyle(elements[0].parentElement!).rowGap
            );
            const background = elements[0].querySelector(
              ".message-background-container"
            );
            const { canvas } = await captureMessagesAndStitch(elements, {
              width,
              scale,
              padding: SCREENSHOT_PADDING_DEFAULT,
              bgConfig: SCREENSHOT_BG_CONFIG_DEFAULT,
              gap: Number.isFinite(gap) ? gap : 8,
              enableDecoration: true,
              messageBorderRadius: background
                ? parseFloat(getComputedStyle(background).borderRadius) || 8
                : 8,
            });
            check();
            return canvas;
          } finally {
            shot.value = undefined;
          }
        },
      })
    );
  });
  return {
    chatRoot,
    controlRenderer,
    shot,
    padding: SCREENSHOT_PADDING_DEFAULT,
  };
}
