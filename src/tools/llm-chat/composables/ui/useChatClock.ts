// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createSharedComposable, useNow } from "@vueuse/core";
import { ref, watchEffect, type Ref } from "vue";

export const useChatClock = createSharedComposable(() =>
  useNow({ interval: 30_000 })
);

// Sample all live rows and their batch total at the same instant.
const toolNow = ref(0);
let subscribers = 0;
let timer: number;
function tick() {
  toolNow.value = Date.now();
}
export function useToolClock(running: Ref<boolean>) {
  watchEffect((onCleanup) => {
    if (!running.value) return;
    if (++subscribers === 1) {
      tick();
      timer = window.setInterval(tick, 500);
    }
    onCleanup(() => {
      if (--subscribers === 0) window.clearInterval(timer);
    });
  });
  return toolNow;
}
