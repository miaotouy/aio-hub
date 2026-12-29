// Copyright 2025-2026 miaotouy(Github@miaotouy)
import {
  computed,
  inject,
  isReactive,
  onBeforeUnmount,
  provide,
  reactive,
  shallowRef,
  watch,
  type InjectionKey,
  type Ref,
  type ComputedRef,
} from "vue";
import type { BubbleLayoutConfig } from "@/shared/chat/types/settings";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import {
  projectMessagePresentation,
  type MessagePresentationGroup,
} from "../../utils/messagePresentation";
import { textCharacterCount } from "@/shared/chat/virtual-attachments";
import { getMessageText } from "@/shared/chat/content";
import { projectMessageProcesses } from "../../utils/messageProcesses";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";

// A trailing record card hosts the footer, but the last source message owns its actions.
// Group objects belong to a single list, even when two lists show the same session.
const groupToolbars = new WeakMap<
  MessagePresentationGroup,
  Ref<HTMLElement | null>
>();
export function getGroupToolbar(group: MessagePresentationGroup) {
  let host = groupToolbars.get(group);
  if (!host) {
    host = shallowRef<HTMLElement | null>(null);
    groupToolbars.set(group, host);
  }
  return host;
}

const sourceCharacterCounts = new WeakMap<
  ChatMessageNode,
  ComputedRef<number | undefined>
>();
function sourceCharacterCount(message: ChatMessageNode) {
  if (!message.attachments?.length)
    return (
      textCharacterCount(getMessageText(message)) +
      (message.virtualAttachments ?? []).reduce(
        (sum, item) => sum + textCharacterCount(item.text),
        0
      )
    );
}

export function getPresentationCharacterCount(
  counts: ReadonlyMap<string, number>,
  message: ChatMessageNode
): number | undefined {
  const reported = counts.get(message.id);
  if (reported !== undefined) return reported;
  // Folded bodies are unmounted. Text/virtual counts remain available from source;
  // binary attachments still use the existing attachment-aware reporter.
  if (!isReactive(message)) return sourceCharacterCount(message);
  let count = sourceCharacterCounts.get(message);
  if (!count) {
    count = computed(() => sourceCharacterCount(message));
    sourceCharacterCounts.set(message, count);
  }
  return count.value;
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
    choices: Pick<ReadonlyMap<string, boolean>, "get">;
    enabled: () => boolean;
    openDetails?: ReadonlySet<string>;
    nativePreviews?: Pick<ReadonlySet<string>, "has">;
    recordPreviews?: Pick<ReadonlySet<string>, "has">;
    autoCollapseTurnProcess?: () => boolean;
  }
) {
  const characterCounts = reactive(new Map<string, number>());
  provide(characterCountsKey, characterCounts);
  type Presentation = ReturnType<typeof projectMessageProcesses>;
  let previous: Presentation | undefined;
  const sameMembers = (a: ChatMessageNode[], b: ChatMessageNode[]) =>
    a.length === b.length && a.every((node, index) => node === b[index]);
  const presentation = computed(() => {
    const next = projectMessageProcesses(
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
      processes?.autoCollapseTurnProcess?.() ?? true,
      processes?.openDetails,
      processes?.nativePreviews,
      processes?.recordPreviews
    );
    // A text delta can change folding without changing the other rows' identities.
    // Reuse those objects so historical components retain stable props.
    for (const [id, row] of next.sourceRows) {
      const old = previous?.sourceRows.get(id);
      if (
        old?.layoutKey === row.layoutKey &&
        old.index === row.index &&
        old.groupId === row.groupId
      )
        next.sourceRows.set(id, old);
    }
    for (const [id, row] of next.rows) {
      const old = previous?.rows.get(id);
      if (
        old?.layoutKey === row.layoutKey &&
        old.index === row.index &&
        old.groupId === row.groupId
      )
        next.rows.set(id, old);
    }
    next.groups = next.groups.map((group) => {
      const old = previous?.groupById.get(group.id);
      if (
        old &&
        old.actor === group.actor &&
        old.activityNode === group.activityNode &&
        old.loopActive === group.loopActive &&
        sameMembers(old.members, group.members) &&
        old.slotIds?.join("\0") === group.slotIds?.join("\0")
      ) {
        next.groupById.set(group.id, old);
        return old;
      }
      return group;
    });
    const oldSlots = new Map(previous?.slots.map((slot) => [slot.id, slot]));
    next.slots = next.slots.map((slot) => {
      const old = oldSlots.get(slot.id);
      return old &&
        old.message === slot.message &&
        old.kind === slot.kind &&
        old.groupId === slot.groupId &&
        old.title === slot.title &&
        old.expanded === slot.expanded &&
        old.active === slot.active &&
        old.spinning === slot.spinning &&
        old.bounded === slot.bounded &&
        sameMembers(old.members, slot.members)
        ? old
        : slot;
    });
    if (
      previous &&
      next.sourceRows.size === previous.sourceRows.size &&
      [...next.sourceRows].every(
        ([id, row]) => previous!.sourceRows.get(id) === row
      )
    )
      next.sourceRows = previous.sourceRows;
    previous = next;
    return next;
  });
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
  message: () => ChatMessageNode,
  count: Ref<number>
) {
  const counts = inject(characterCountsKey, undefined);
  watch(
    [
      () => message().id,
      () => (message().attachments?.length ? count.value : undefined),
    ],
    ([id, value], old) => {
      if (old?.[0] && old[0] !== id) counts?.delete(old[0]);
      // Text counts are already derived from source. Mounting/recycling a step
      // must not invalidate the whole group's statistics with the same value.
      if (value === undefined) counts?.delete(id);
      else counts?.set(id, value);
    },
    { immediate: true }
  );
  onBeforeUnmount(() => counts?.delete(message().id));
}
