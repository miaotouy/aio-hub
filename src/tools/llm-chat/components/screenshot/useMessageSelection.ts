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

/** Role changes mask the current picks. A new range replaces them. */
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
  function selectRange([start, end]: number[]) {
    if (start < 1 || start > end || end > candidates.value.length) return;
    picked.value = new Set(
      candidates.value.slice(start - 1, end).map((m) => m.id)
    );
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
    selectRange,
    toggle,
  };
}
export type MessageSelection = ReturnType<typeof useMessageSelection>;
