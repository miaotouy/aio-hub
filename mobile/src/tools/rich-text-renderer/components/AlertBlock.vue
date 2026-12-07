<script setup lang="ts">
import { computed } from "vue";
import {
  CircleAlert,
  CircleCheck,
  Info,
  Lightbulb,
  OctagonAlert,
} from "lucide-vue-next";

type AlertVariant = "note" | "tip" | "important" | "warning" | "caution";

const props = defineProps<{
  variant: AlertVariant;
}>();

const title = computed(() => {
  switch (props.variant) {
    case "note":
      return "Note";
    case "tip":
      return "Tip";
    case "important":
      return "Important";
    case "warning":
      return "Warning";
    case "caution":
      return "Caution";
  }
});

const icon = computed(() => {
  switch (props.variant) {
    case "note":
      return Info;
    case "tip":
      return Lightbulb;
    case "important":
      return CircleCheck;
    case "warning":
      return CircleAlert;
    case "caution":
      return OctagonAlert;
  }
});
</script>

<template>
  <aside
    class="rich-text-alert"
    :class="`rich-text-alert--${variant}`"
    :data-testid="`rich-text-alert-${variant}`"
    role="note"
  >
    <header class="rich-text-alert__header">
      <component :is="icon" :size="18" aria-hidden="true" />
      <strong>{{ title }}</strong>
    </header>
    <div class="rich-text-alert__content">
      <slot />
    </div>
  </aside>
</template>

<style scoped>
.rich-text-alert {
  --alert-tone: var(--info-color);
  margin: 12px 0;
  padding: 10px 12px;
  border: var(--border-width) solid
    color-mix(in srgb, var(--alert-tone) 28%, var(--border-color));
  border-radius: var(--app-radius-md);
  background: color-mix(in srgb, var(--alert-tone) 10%, var(--card-bg));
  color: var(--text-color);
  backdrop-filter: blur(var(--ui-blur));
}
.rich-text-alert__header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  color: var(--alert-tone);
  line-height: 1.4;
}
.rich-text-alert__content {
  color: inherit;
}

.rich-text-alert--tip {
  --alert-tone: var(--success-color);
}

.rich-text-alert--important {
  --alert-tone: var(--primary-color);
}

.rich-text-alert--warning {
  --alert-tone: var(--warning-color);
}

.rich-text-alert--caution {
  --alert-tone: var(--danger-color);
}
</style>
