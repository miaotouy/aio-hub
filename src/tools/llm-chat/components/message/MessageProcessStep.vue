<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useProcessStepViewport } from "../../composables/ui/useProcessStepViewport";
import { useRendererReadingInteraction } from "@/tools/rich-text-renderer/composables/useRendererDisplay";

const props = defineProps<{ eager?: boolean }>();
const viewport = useProcessStepViewport();
const interaction = useRendererReadingInteraction();
const root = ref<HTMLElement>();
const nearby = ref(!viewport);
const height = ref(26);
// Preserve explicitly opened details, edits and menus until the group is closed.
const engaged = ref(false);
const mounted = computed(() => {
  const element = root.value;
  return (
    props.eager ||
    nearby.value ||
    engaged.value ||
    (!!element &&
      (!!interaction?.range.value?.intersectsNode(element) ||
        (!!interaction?.focus.value &&
          element.contains(interaction.focus.value))))
  );
});
let stop: (() => void) | undefined;
onMounted(() => {
  if (!root.value) return;
  stop = viewport?.register(
    root.value,
    (visible) => {
      nearby.value = visible;
    },
    (value) => {
      if (mounted.value) height.value = value;
    }
  );
});
onBeforeUnmount(() => stop?.());
</script>

<template>
  <div
    ref="root"
    class="process-step-shell chat-message-process-step"
    :style="mounted ? undefined : { height: height + 'px' }"
    @pointerdown.capture="engaged = true"
    @keydown.capture="engaged = true"
    @contextmenu.capture="engaged = true"
  >
    <slot v-if="mounted" />
  </div>
</template>

<style scoped>
.process-step-shell {
  min-width: 0;
  display: flow-root;
}
.process-step-shell + .process-step-shell {
  margin-top: var(--chat-message-process-step-gap, 6px);
}
</style>
