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

const readingKey: InjectionKey<{
  openDetails: Set<string>;
  displayed: Set<string>;
  requests: Map<string, Set<string>>;
}> = Symbol("message-reading-state");

/** Scoped to one list, including its transient process rows and native previews. */
export function provideMessageReadingState(sessionId: Readonly<Ref<string>>) {
  const openDetails = reactive(new Set<string>());
  const displayed = new Set<string>();
  const requests = new Map<string, Set<string>>();
  provide(readingKey, { openDetails, displayed, requests });
  watch(sessionId, () => {
    openDetails.clear();
    displayed.clear();
    requests.clear();
  });
  return { openDetails };
}

export function useToolDisclosure(message: () => ChatMessageNode) {
  const open =
    inject(readingKey, null)?.openDetails ?? reactive(new Set<string>());
  return computed({
    get: () => !open.has(toolDetailId(message())),
    set(collapsed: boolean) {
      const id = toolDetailId(message());
      if (collapsed) open.delete(id);
      else open.add(id);
    },
  });
}

export function useMessageReading(id: string) {
  const state = inject(readingKey, null);
  if (!state) return true;
  const { displayed, requests, openDetails } = state;
  provide(rendererToolDisclosureKey, {
    isOpen: (key) => !!requests.get(id)?.has(key),
    setOpen(key, open) {
      const keys = requests.get(id) ?? new Set<string>();
      if (open) keys.add(key);
      else keys.delete(key);
      if (keys.size) {
        requests.set(id, keys);
        openDetails.add(`vcp:${id}`);
      } else {
        requests.delete(id);
        openDetails.delete(`vcp:${id}`);
      }
    },
  });
  if (displayed.has(id)) return false;
  displayed.add(id);
  return true;
}
