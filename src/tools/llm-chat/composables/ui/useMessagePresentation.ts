// Copyright 2025-2026 miaotouy(Github@miaotouy)
import {
  computed,
  inject,
  onBeforeUnmount,
  provide,
  reactive,
  watch,
  type InjectionKey,
  type Ref,
} from "vue";
import type { BubbleLayoutConfig } from "@/shared/chat/types/settings";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import { projectMessagePresentation } from "../../utils/messagePresentation";
import { textCharacterCount } from "@/shared/chat/virtual-attachments";
import { getMessageText } from "@/shared/chat/content";
import { projectMessageProcesses } from "../../utils/messageProcesses";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";

export function getPresentationCharacterCount(
  counts: ReadonlyMap<string, number>,
  message: ChatMessageNode
): number | undefined {
  const reported = counts.get(message.id);
  if (reported !== undefined) return reported;
  // Folded bodies are unmounted. Text/virtual counts remain available from source;
  // binary attachments still use the existing attachment-aware reporter.
  if (!message.attachments?.length)
    return (
      textCharacterCount(getMessageText(message)) +
      (message.virtualAttachments ?? []).reduce(
        (sum, item) => sum + textCharacterCount(item.text),
        0
      )
    );
}

const characterCountsKey: InjectionKey<Map<string, number>> = Symbol(
  "message-character-counts"
);
export function useMessagePresentation(
  messages: Ref<ChatMessageNode[]>,
  layout: Ref<BubbleLayoutConfig>,
  navigatorPreviewLength?: Ref<number>,
  processes?: {
    runs: () => ChatGenerationSnapshot[];
    choices: ReadonlyMap<string, boolean>;
    enabled: () => boolean;
    autoCollapseTurnProcess?: () => boolean;
  }
) {
  const characterCounts = reactive(new Map<string, number>());
  provide(characterCountsKey, characterCounts);
  const presentation = computed(() =>
    projectMessageProcesses(
      projectMessagePresentation(
        messages.value,
        layout.value.continuous,
        layout.value.mode !== "bubble" ||
          layout.value.toolAttachment !== "center",
        navigatorPreviewLength?.value
      ),
      processes?.runs() ?? [],
      processes?.choices ?? new Map(),
      layout.value.continuous && !!processes?.enabled(),
      processes?.autoCollapseTurnProcess?.() ?? true
    )
  );
  const rowLayoutKeys = computed(() => {
    const keys = new Map<string, string>();
    for (const [id, row] of presentation.value.rows) {
      const group = presentation.value.groupById.get(row.groupId)!;
      keys.set(
        id,
        row.layoutKey +
          (row.grouped && row.last
            ? JSON.stringify(
                group.members.map((member) =>
                  getPresentationCharacterCount(characterCounts, member)
                )
              )
            : "")
      );
    }
    return keys;
  });
  return { presentation, characterCounts, rowLayoutKeys };
}
/** Publish the existing attachment-aware count, without resolving attachments again at the tail. */
export function reportMessageCharacterCount(
  messageId: () => string,
  count: Ref<number>
) {
  const counts = inject(characterCountsKey, undefined);
  watch(
    [messageId, count],
    ([id, value], old) => {
      if (old?.[0] && old[0] !== id) counts?.delete(old[0]);
      counts?.set(id, value);
    },
    { immediate: true }
  );
  onBeforeUnmount(() => counts?.delete(messageId()));
}
