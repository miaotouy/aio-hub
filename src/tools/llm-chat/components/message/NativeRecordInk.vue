<script setup lang="ts">
import { ref, watch } from "vue";
import { Feather } from "lucide-vue-next";

const props = defineProps<{ text: string; writing: boolean }>();
const moving = ref(false);
watch(
  () => [props.text, props.writing],
  (_, __, cleanup) => {
    moving.value = props.writing;
    if (!props.writing) return;
    const timeout = setTimeout(() => {
      moving.value = false;
    }, 260);
    cleanup(() => clearTimeout(timeout));
  },
  { immediate: true }
);
</script>

<template>
  <span class="ink"
    >{{ text
    }}<span v-if="writing" class="nib" :class="{ moving }" aria-hidden="true"
      ><Feather :size="19" /></span
  ></span>
</template>

<style scoped>
.ink {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.nib {
  position: relative;
  pointer-events: none;
  user-select: none;
}
.nib svg {
  position: absolute;
  inset-inline-start: 0;
  bottom: 0;
  color: var(--record-accent);
  transform-origin: left bottom;
}
@media (prefers-reduced-motion: no-preference) {
  .moving svg {
    animation: write 130ms ease-in-out infinite alternate;
  }
  @keyframes write {
    to {
      transform: rotate(-9deg) translateY(1px);
    }
  }
}
</style>
