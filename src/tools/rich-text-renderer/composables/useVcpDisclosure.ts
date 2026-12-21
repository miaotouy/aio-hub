// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import {
  computed,
  inject,
  onMounted,
  onUpdated,
  ref,
  watch,
  type Ref,
} from "vue";
import {
  rendererToolDisclosureKey,
  useRendererNodeState,
} from "./useRendererViewState";

/** Only a reader action is written to the chat list's manual disclosure state. */
export function useVcpDisclosure(
  nodeId: () => string | undefined,
  path: () => string | undefined,
  kind: () => "record" | "tool" | "result",
  defaultCollapsed: () => boolean,
  followWriting?: () => boolean
) {
  const host = inject(rendererToolDisclosureKey, null);
  const screenshot = inject<Readonly<Ref<boolean>> | null>(
    "screenshotMode",
    null
  );
  const strategy = inject<Readonly<Ref<string>> | null>(
    "screenshotCollapseStrategy",
    null
  );
  const key = computed(() => {
    const id = path() ?? nodeId();
    return id && `${kind()}:${id}`;
  });
  const snapshot = useRendererNodeState(nodeId, kind());
  const choice = snapshot.ref<boolean | undefined>("open", undefined);
  const top = snapshot.ref<number | undefined>("top", undefined);
  const body = ref<HTMLElement>();
  watch(
    key,
    () => {
      choice.value = undefined;
      top.value = undefined;
    },
    { flush: "sync" }
  );
  const forcedCollapse = computed(() => {
    if (!screenshot?.value) return undefined;
    if (strategy?.value === "override-expand") return false;
    if (strategy?.value === "override-collapse") return true;
  });
  const collapsed = computed(() => {
    if (forcedCollapse.value !== undefined) return forcedCollapse.value;
    if (screenshot?.value && strategy?.value === "config")
      return defaultCollapsed();
    const id = key.value;
    const open =
      (screenshot?.value ? choice.value : undefined) ??
      (id ? host?.getChoice?.(id) : undefined) ??
      choice.value;
    if (open !== undefined) return !open;
    if (id && host?.isOpen(id)) return false;
    return defaultCollapsed();
  });
  function toggle() {
    if (screenshot?.value && strategy?.value !== "preserve") return;
    choice.value = collapsed.value;
    if (key.value && !screenshot?.value) host?.setOpen(key.value, choice.value);
  }
  function rememberScroll() {
    const el = body.value;
    if (!el?.clientHeight || collapsed.value || screenshot?.value) return;
    // A writing diary follows the pen until its reader scrolls up.
    const awayFromEnd = el.scrollHeight - el.clientHeight - el.scrollTop > 12;
    top.value = followWriting?.() && !awayFromEnd ? undefined : el.scrollTop;
    if (awayFromEnd && choice.value !== true) {
      choice.value = true;
      if (key.value) host?.setOpen(key.value, true);
    }
    if (key.value && host?.positions) {
      if (top.value === undefined) host.positions.delete(key.value);
      else host.positions.set(key.value, top.value);
    }
  }
  function restoreScroll() {
    const el = body.value;
    if (!el || collapsed.value || screenshot?.value) return;
    const saved =
      (key.value ? host?.positions?.get(key.value) : undefined) ?? top.value;
    if (saved !== undefined) el.scrollTop = saved;
    else if (followWriting?.()) el.scrollTop = el.scrollHeight;
  }
  onMounted(restoreScroll);
  onUpdated(restoreScroll);
  return { collapsed, forcedCollapse, toggle, body, rememberScroll };
}
