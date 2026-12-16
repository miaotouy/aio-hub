<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { Check, Ellipsis, FolderCog, LayoutGrid, List } from "lucide-vue-next";
import { useAgentLobbyPreferences } from "../../composables/useAgentLobbyPreferences";

const emit = defineEmits<{ organize: [] }>();
const { preferences: prefs, ready, update } = useAgentLobbyPreferences();
const sorts = [
  { label: "最近使用", value: "recent" },
  { label: "按名称", value: "name" },
] as const;
const layouts = [
  { label: "日常", value: "hall" as const, icon: LayoutGrid },
  { label: "列表", value: "desk" as const, icon: List },
];
</script>

<template>
  <div class="lobby-options">
    <el-select
      :model-value="prefs.sort"
      aria-label="排序方式"
      :disabled="!ready"
      class="lobby-sort"
      @change="update({ sort: $event })"
    >
      <el-option v-for="item in sorts" :key="item.value" v-bind="item" />
    </el-select>
    <el-segmented
      :model-value="prefs.skin"
      :options="layouts"
      :disabled="!ready"
      aria-label="大厅布局"
      @change="update({ skin: $event })"
    >
      <template #default="{ item }">
        <span class="lobby-layout"
          ><component :is="item.icon" :size="15" />{{ item.label }}</span
        >
      </template>
    </el-segmented>
    <el-button :icon="FolderCog" :disabled="!ready" @click="emit('organize')"
      >整理</el-button
    >
  </div>
  <el-dropdown
    class="lobby-more"
    trigger="click"
    placement="bottom-end"
    :disabled="!ready"
  >
    <el-button
      :icon="Ellipsis"
      :disabled="!ready"
      aria-label="更多大厅操作"
      title="更多大厅操作"
    />
    <template #dropdown>
      <el-dropdown-menu>
        <el-dropdown-item
          v-for="item in sorts"
          :key="item.value"
          @click="update({ sort: item.value })"
        >
          {{ item.label }}<Check v-if="prefs.sort === item.value" :size="15" />
        </el-dropdown-item>
        <el-dropdown-item
          v-for="(item, index) in layouts"
          :key="item.value"
          :divided="index === 0"
          @click="update({ skin: item.value })"
        >
          {{ item.label }}<Check v-if="prefs.skin === item.value" :size="15" />
        </el-dropdown-item>
        <el-dropdown-item divided @click="emit('organize')"
          >整理</el-dropdown-item
        >
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<style scoped>
.lobby-options,
.lobby-layout {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-self: end;
}
.lobby-sort {
  width: 116px;
}
.lobby-layout {
  gap: 5px;
}
.lobby-more {
  display: none;
  justify-self: end;
}
.lobby-more .el-button {
  width: 36px;
  padding: 0;
}
@container manager (width < 760px) {
  .lobby-options {
    display: none;
  }
  .lobby-more {
    display: inline-flex;
  }
}
</style>
