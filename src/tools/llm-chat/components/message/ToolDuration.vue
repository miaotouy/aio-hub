<script setup lang="ts">
import { computed } from "vue";
import type { toolCalls } from "@/shared/chat/message-steps";
import { useToolClock } from "../../composables/ui/useChatClock";

type Call = ReturnType<typeof toolCalls>[number];
const props = defineProps<{ calls: Call[] }>();

function isRunning(call: Call): call is Call & { startedAt: number } {
  return call.status === "executing" && Number.isFinite(call.startedAt);
}

// Keep clock updates local to the duration, even for large tool results.
const running = computed(() => props.calls.some(isRunning));
const now = useToolClock(running);

const duration = computed(() => {
  if (!props.calls.length) return null;
  let total = 0;
  for (const call of props.calls) {
    if (isRunning(call)) {
      total += Math.max(0, now.value - call.startedAt);
    } else if (call.durationMs != null && Number.isFinite(call.durationMs)) {
      total += call.durationMs;
    } else if (!running.value) {
      return null;
    }
  }
  return running.value || total >= 1000
    ? `${(total / 1000).toFixed(1)}s`
    : `${Math.round(total)}ms`;
});
</script>

<template>
  <span v-if="duration !== null" class="tool-duration">
    <slot />{{ duration }}
  </span>
</template>

<style scoped>
.tool-duration {
  flex: none;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
</style>
