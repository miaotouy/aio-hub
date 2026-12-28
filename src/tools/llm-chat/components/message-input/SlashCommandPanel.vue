<!-- Copyright 2025-2026 miaotouy(Github@miaotouy) -->
<script setup lang="ts">
import InputPanelHeader from "@/components/common/input-panel/InputPanelHeader.vue";
import { computed, nextTick, ref, shallowRef, useId, watch } from "vue";
import { Search } from "lucide-vue-next";
import {
  filterCommands,
  getSlashCommands,
  getSystemCommands,
  groupCommandsByCategory,
} from "../../services/slashCommandService";
import type { SlashCommandItem } from "../../types/slash-command";
import SlashCommandRow from "./SlashCommandRow.vue";

const props = defineProps<{
  agentId?: string;
  disabled: boolean;
  selectCommand: (item: SlashCommandItem) => void;
}>();
const listId = useId();
const list = ref<HTMLElement>();
const query = ref("");
const commands = shallowRef(getSystemCommands());
const loading = ref(true);
const searching = computed(
  () => !!query.value.trim().replace(/^\//, "").trim()
);
const groups = computed(() => {
  if (!searching.value) return groupCommandsByCategory(commands.value);
  const items = filterCommands(commands.value, query.value);
  return items.length
    ? [{ category: "results", categoryLabel: "搜索结果", items }]
    : [];
});
const results = computed(() => groups.value.flatMap((group) => group.items));
const selectedId = ref("");
const selected = computed(
  () =>
    results.value.find((item) => item.id === selectedId.value) ??
    results.value[0]
);
const composing = ref(false);

watch(
  () => props.agentId,
  async (agentId, _previous, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    commands.value = getSystemCommands();
    loading.value = true;
    const current = await getSlashCommands({ agentId, forceRefresh: true });
    if (cancelled) return;
    commands.value = current;
    loading.value = false;
  },
  { immediate: true }
);
watch(query, () => {
  selectedId.value = "";
  if (list.value) list.value.scrollTop = 0;
});

function optionId(item: SlashCommandItem) {
  return `${listId}-${item.id}`;
}

function choose(item?: SlashCommandItem) {
  if (item && !props.disabled) props.selectCommand(item);
}

function onKeydown(event: KeyboardEvent) {
  if (composing.value || event.isComposing || event.keyCode === 229) {
    if (event.key === "Escape") event.stopPropagation();
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    choose(selected.value);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const items = results.value;
  if (!items.length) return;
  const currentIndex = items.findIndex((item) => item === selected.value);
  const delta = event.key === "ArrowDown" ? 1 : -1;
  selectedId.value =
    items[(currentIndex + delta + items.length) % items.length].id;
  void nextTick(() =>
    list.value
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" })
  );
}
</script>

<template>
  <div class="slash-command-panel">
    <InputPanelHeader
      ><label class="command-search" @keydown="onKeydown">
        <Search :size="15" aria-hidden="true" />
        <input
          v-model="query"
          type="text"
          role="combobox"
          aria-label="搜索斜杠命令"
          aria-autocomplete="list"
          :aria-expanded="true"
          :aria-controls="listId"
          :aria-activedescendant="selected && optionId(selected)"
          placeholder="搜索命令"
          @compositionstart="composing = true"
          @compositionend="composing = false"
        /> </label
    ></InputPanelHeader>
    <div
      :id="listId"
      ref="list"
      class="command-list"
      @keydown="onKeydown"
      role="listbox"
      aria-label="斜杠命令"
    >
      <div
        v-for="group in groups"
        :key="group.category"
        class="command-section"
        role="group"
        :aria-label="group.categoryLabel"
      >
        <div class="command-section-title" aria-hidden="true">
          {{ group.categoryLabel }}
        </div>
        <SlashCommandRow
          v-for="item in group.items"
          :id="optionId(item)"
          :key="item.id"
          :item="item"
          :show-group="searching"
          :active="item.id === selected?.id"
          role="option"
          :aria-selected="item.id === selected?.id"
          :aria-disabled="disabled"
          @mousedown.prevent
          @mouseenter="selectedId = item.id"
          @click="choose(item)"
        />
      </div>
    </div>
    <div v-if="!results.length" class="command-empty" role="status">
      {{ loading ? "正在加载命令…" : "没有匹配的命令" }}
    </div>
  </div>
</template>

<style scoped>
.slash-command-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: var(--input-panel-max-height, 300px);
  padding: 6px;
  box-sizing: border-box;
}
.command-search {
  display: flex;
  align-items: center;
  flex: none;
  gap: 7px;
  margin: 0;
  padding: 0 8px;
  border: var(--border-width) solid var(--border-color);
  border-radius: 5px;
  background: var(--input-bg);
  color: var(--text-color-secondary);
}
.command-search:focus-within {
  border-color: var(--primary-color);
}
.command-search input {
  width: 100%;
  height: 28px;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text-color-primary);
  font: inherit;
  font-size: 13px;
}
.command-list {
  overflow: auto;
}
.command-section-title,
.command-empty {
  padding: 5px 8px;
  font-size: 12px;
  color: var(--text-color-secondary);
}
.command-empty {
  padding: 12px 8px;
}
</style>
