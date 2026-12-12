<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0
-->

<template>
  <div class="search-bar">
    <Search :size="18" aria-hidden="true" />
    <input
      ref="input"
      aria-label="搜索全部工具"
      v-model="searchText"
      type="text"
      placeholder="搜索全部工具"
      class="search-input"
    />
    <button
      v-if="searchText"
      type="button"
      aria-label="清空搜索"
      @click="clear"
    >
      <X :size="16" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { Search, X } from "lucide-vue-next";
const searchText = defineModel<string>({ required: true });
const input = ref<HTMLInputElement>();
function clear() {
  searchText.value = "";
  input.value?.focus();
}
</script>

<style scoped>
.search-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  width: min(100%, 600px);
  margin: 0 auto;
  padding: 0 16px;
  height: 46px;
  background: var(--input-bg);
  color: var(--text-color);
  border: var(--border-width) solid var(--border-color);
  backdrop-filter: blur(var(--ui-blur));
  border-radius: 14px;
  font-size: 0.95rem;
  box-sizing: border-box;
  transition: all 0.2s;
}

.search-bar > svg {
  color: var(--text-color-light);
}
.search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  outline: none;
}
.search-bar button {
  display: grid;
  place-items: center;
  background: none;
  color: inherit;
  border: 0;
  padding: 5px;
  cursor: pointer;
}
.search-bar button:hover {
  color: var(--primary-color);
}
.search-bar:focus-within {
  outline: none;
  border-color: var(--primary-color);
  box-shadow: 0 0 0 3px rgba(var(--primary-color-rgb), 0.1);
}
</style>
