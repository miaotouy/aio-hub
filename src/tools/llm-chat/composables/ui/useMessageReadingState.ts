// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  computed,
  inject,
  provide,
  reactive,
  watch,
  type InjectionKey,
  type Ref,
} from "vue";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { rendererToolDisclosureKey } from "@/tools/rich-text-renderer/composables/useRendererViewState";
import { toolDetailId } from "../../utils/messageProcesses";

function createReading() {
  return {
    choices: reactive(new Map<string, boolean>()),
    positions: new Map<string, number>(),
  };
}
// The existing screenshot snapshot carries only explicit choices, never message bodies.
const snapshotKey = (owner: string, key: string) => `detail:${owner}\0${key}`;
const readingKey: InjectionKey<{
  preserved?: () => ReadonlyMap<string, boolean> | undefined;
  openDetails: Set<string>;
  displayed: Set<string>;
  requests: Map<string, ReturnType<typeof createReading>>;
}> = Symbol("message-reading-state");

/** Scoped to one list, including its transient process rows and native previews. */
export function provideMessageReadingState(
  sessionId: Readonly<Ref<string>>,
  preserved?: () => ReadonlyMap<string, boolean> | undefined
) {
  const openDetails = reactive(new Set<string>());
  const displayed = new Set<string>();
  const requests = new Map<string, ReturnType<typeof createReading>>();
  provide(readingKey, { openDetails, displayed, requests, preserved });
  watch(sessionId, () => {
    openDetails.clear();
    displayed.clear();
    requests.clear();
  });
  function snapshot() {
    const result = new Map<string, boolean>();
    for (const [id, reading] of requests) {
      if (openDetails.has(id)) result.set(snapshotKey(id, "batch"), true);
      for (const [key, open] of reading.choices)
        result.set(snapshotKey(id, key), open);
    }
    return result;
  }
  return { openDetails, snapshot };
}

/** Independent records never hold a process open. */
export function useRecordReading() {
  const state = inject(readingKey, null);
  const entries = state?.requests.get("records") ?? createReading();
  state?.requests.set("records", entries);
  return {
    positions: entries.positions,
    choose: (id: string, open: boolean) => entries.choices.set(id, open),
    choice: (id: string) =>
      state?.preserved?.()?.get(snapshotKey("records", id)) ??
      entries.choices.get(id),
  };
}

/** Only explicit choices can hold a step open. A default never overrides turn folding. */
export function useToolDisclosure(
  message: () => ChatMessageNode,
  defaultCollapsed: () => boolean
) {
  const state = inject(readingKey, null);
  const reading = computed(() => {
    const id = toolDetailId(message());
    const entry = state?.requests.get(id) ?? createReading();
    state?.requests.set(id, entry);
    return entry;
  });
  const choice = (key: string) =>
    state?.preserved?.()?.get(snapshotKey(toolDetailId(message()), key)) ??
    reading.value.choices.get(key);
  function choose(key: string, open: boolean) {
    reading.value.choices.set(key, open);
    const id = toolDetailId(message());
    if (heldOpen.value) state?.openDetails.add(id);
    else state?.openDetails.delete(id);
  }
  const heldOpen = computed(
    () =>
      choice("batch") ??
      [...reading.value.choices].some(
        ([key, open]) => open && !key.startsWith("raw:")
      )
  );
  const collapsed = computed({
    get: () => !(choice("batch") ?? (heldOpen.value || !defaultCollapsed())),
    set: (value: boolean) => choose("batch", !value),
  });
  function callCollapsed(key: string, fallback: boolean) {
    // Opening an otherwise fully closed batch reveals the calls in one click.
    return !(
      choice(key) ?? (choice("batch") && defaultCollapsed() ? true : !fallback)
    );
  }
  function remember(key: string, el: HTMLElement) {
    if (!el.clientHeight) return;
    const positions = reading.value.positions;
    if (el.scrollHeight - el.clientHeight - el.scrollTop > 12) {
      positions.set(key, el.scrollTop);
      choose(key, true);
      if (key.startsWith("call:")) choose(`raw:${key}`, true);
    } else positions.delete(key);
  }
  function restore(key: string, el: HTMLElement, follow = false) {
    el.scrollTop =
      reading.value.positions.get(key) ?? (follow ? el.scrollHeight : 0);
  }
  return { collapsed, choice, choose, callCollapsed, remember, restore };
}

export function useMessageReading(id: string) {
  const state = inject(readingKey, null);
  if (!state) return true;
  const { displayed, requests, openDetails } = state;
  const owner = `vcp:${id}`;
  const reading = requests.get(owner) ?? createReading();
  requests.set(owner, reading);
  provide(rendererToolDisclosureKey, {
    isOpen: (key) => reading.choices.get(key) === true,
    getChoice: (key) =>
      state.preserved?.()?.get(snapshotKey(owner, key)) ??
      reading.choices.get(key),
    positions: reading.positions,
    setOpen(key, open) {
      reading.choices.set(key, open);
      if (
        [...reading.choices].some(
          ([key, open]) => open && !key.startsWith("record:")
        )
      )
        openDetails.add(owner);
      else openDetails.delete(owner);
    },
  });
  if (displayed.has(id)) return false;
  displayed.add(id);
  return true;
}
