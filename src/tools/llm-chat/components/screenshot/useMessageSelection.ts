// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, shallowRef } from "vue";
import { EXPORT_MESSAGE_ROLES } from "@/shared/chat/export-roles";
import type { ChatMessageNode } from "@/shared/chat/types/message";

export interface ScreenshotSelection {
  messages: ChatMessageNode[];
  roles: ChatMessageNode["role"][];
  ids: string[];
}

/** Role changes mask the current picks. Numbering follows the visible rows. */
export function useMessageSelection(source: () => ChatMessageNode[]) {
  const messages = computed(source);
  const roles = ref([...EXPORT_MESSAGE_ROLES]);
  const picked = shallowRef<Set<string>>(); // undefined follows all available messages
  const candidates = computed(() =>
    messages.value.filter((m) => roles.value.includes(m.role))
  );
  const selected = computed(() => {
    const ids = picked.value;
    return ids
      ? candidates.value.filter((m) => ids.has(m.id))
      : candidates.value;
  });
  const nodeIds = computed(() =>
    picked.value ? selected.value.map((m) => m.id) : undefined
  );
  const range = computed<[number, number]>(() => {
    const list = candidates.value;
    const rows = selected.value;
    if (!rows.length) return [0, 0];
    return [list.indexOf(rows[0]) + 1, list.indexOf(rows[rows.length - 1]) + 1];
  });
  function reset(ids?: string[], initialRoles = EXPORT_MESSAGE_ROLES) {
    roles.value = [...initialRoles];
    picked.value = ids ? new Set(ids) : undefined;
  }
  function rangeIds([start, end]: number[]) {
    const [first, last] = range.value;
    const list = candidates.value;
    const previous = picked.value;
    const ids = new Set<string>();
    for (let n = start; n <= end; n++) {
      const id = list[n - 1].id;
      // 两端和新扩入的消息选中，重叠区域保留逐条取消的勾选。
      const inside = n > start && n < end && n > first && n < last;
      if (!inside || !previous || previous.has(id)) ids.add(id);
    }
    return ids;
  }
  function selectRange([start, end]: number[]) {
    if (!(start >= 1 && start <= end && end <= candidates.value.length)) return;
    if (start === range.value[0] && end === range.value[1]) return;
    picked.value = rangeIds([start, end]);
  }
  function fillRange() {
    const [start, end] = range.value;
    if (!start || !picked.value) return;
    const next = new Set(picked.value);
    for (const message of candidates.value.slice(start - 1, end))
      next.add(message.id);
    picked.value = next;
  }
  function snapshot(): ScreenshotSelection {
    return {
      messages: messages.value,
      roles: [...roles.value],
      ids: picked.value ? [...picked.value] : messages.value.map((m) => m.id),
    };
  }
  function toggle(id: string) {
    const next = new Set(picked.value ?? messages.value.map((m) => m.id));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    picked.value = next;
  }
  return {
    messages,
    roles,
    picked,
    candidates,
    selected,
    nodeIds,
    range,
    reset,
    snapshot,
    rangeIds,
    fillRange,
    selectRange,
    toggle,
  };
}
export type MessageSelection = ReturnType<typeof useMessageSelection>;
