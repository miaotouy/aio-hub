<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) -->
<script setup lang="ts">
import { computed } from "vue";
import type { SlashCommandItem } from "../../types/slash-command";
import { presentSlashCommand } from "./slashCommandPresentation";

const props = defineProps<{
  item: SlashCommandItem;
  active: boolean;
  showGroup?: boolean;
}>();
const entry = computed(() => presentSlashCommand(props.item));
</script>

<template>
  <div class="slash-command-row" :class="{ active }">
    <component
      :is="entry.icon"
      class="command-icon"
      :size="16"
      aria-hidden="true"
    />
    <span class="command-copy">
      <span class="command-title">{{ entry.title }}</span>
      <span v-if="entry.description" class="command-description">
        {{ entry.description }}
      </span>
    </span>
    <span
      v-if="(showGroup && entry.group) || entry.delivery"
      class="command-meta"
    >
      <span v-if="showGroup && entry.group" class="command-group">{{
        entry.group
      }}</span>
      <span v-if="entry.delivery" class="command-delivery">{{
        entry.delivery
      }}</span>
    </span>
  </div>
</template>

<style scoped>
.slash-command-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 32px;
  padding: 4px 8px;
  box-sizing: border-box;
  border-radius: 5px;
  color: var(--text-color-primary);
  cursor: pointer;
}
.slash-command-row.active {
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
}
.command-icon {
  flex: none;
  color: var(--text-color-secondary);
}
.active .command-icon {
  color: var(--primary-color);
}
.command-copy {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex: 1;
  min-width: 0;
}
.command-title,
.command-description,
.command-group {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.command-title {
  flex: 0 1 auto;
  font-size: 13px;
  font-weight: 500;
}
.command-description,
.command-meta {
  font-size: 12px;
  color: var(--text-color-secondary);
}
.command-meta {
  display: flex;
  align-items: baseline;
  gap: 6px;
  max-width: 42%;
}
.command-delivery {
  white-space: nowrap;
  color: var(--primary-color);
}
@media (max-width: 500px) {
  .command-copy {
    flex-direction: column;
    align-items: stretch;
    gap: 1px;
  }
}
</style>
