<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<script setup lang="ts">
import {
  Plus,
  Delete,
  Edit,
  CopyDocument,
  Folder,
  Menu as IconMenu,
  Collection,
  MoreFilled,
} from "@element-plus/icons-vue";
import {openLibraryTrash} from "@/services/imageLibrary";
import { GripVertical } from "lucide-vue-next";
import { VueDraggableNext } from "vue-draggable-next";
import Avatar from "@/components/common/Avatar.vue";
import { ref } from "vue";
import type { ProfileStickerPack } from "@/shared/user-profiles/types";
import PinStickerGroup from "@/tools/llm-chat/components/materials/PinStickerGroup.vue";
import StickerPackDialog from "@/tools/llm-chat/components/materials/StickerPackDialog.vue";
import type { AssetGroup } from "../../../../shared/agents/types";

interface Props {
  agentId: string;
  selectedGroup: string;
  sortedGroups: AssetGroup[];
  groupCounts: Record<string, number>;
  hasUngroupedAssets: boolean;
}

const props = defineProps<Props>();
const stickerCover = ref<{ profileId: string; pack: ProfileStickerPack }>();
const ungrouped = { uid: "default", id: "default", displayName: "未分组" };

const emit = defineEmits<{
  (e: "update:selectedGroup", value: string): void;
  (e: "reorder-groups", groups: AssetGroup[]): void;
  (e: "create-group"): void;
  (e: "edit-group", group: AssetGroup): void;
  (e: "delete-group", group: AssetGroup): void;
  (e: "copy-group-macro", groupId: string): void;
  (e: "drop-on-group", group: string): void;
}>();

const moveGroup = (index: number, offset: number) => {
  const target = index + offset;
  if (target < 0 || target >= props.sortedGroups.length) return;
  const groups = [...props.sortedGroups];
  groups.splice(target, 0, ...groups.splice(index, 1));
  emit("reorder-groups", groups);
};

const selectGroup = (group: string) => {
  emit("update:selectedGroup", group);
};
</script>

<template>
  <div class="sidebar">
    <div class="sidebar-header">
      <span class="title">资产分组</span>
      <el-tooltip content="创建分组" :show-after="500">
        <el-button
          :icon="Plus"
          circle
          size="small"
          @click="emit('create-group')"
        />
      </el-tooltip>
    </div>
    <div class="group-list">
      <div
        class="group-item"
        :class="{ active: selectedGroup === 'all' }"
        @click="selectGroup('all')"
        @dragover.prevent
        @drop="emit('drop-on-group', 'all')"
      >
        <el-icon><IconMenu /></el-icon>
        <span class="name">全部资产</span>
        <span class="count">{{ groupCounts.all }}</span>
      </div>

      <div
        v-if="hasUngroupedAssets || sortedGroups.length === 0"
        class="group-item"
        :class="{ active: selectedGroup === 'default' }"
        @click="selectGroup('default')"
        @dragover.prevent
        @drop="emit('drop-on-group', 'default')"
      >
        <el-icon><Collection /></el-icon>
        <span class="name">未分组</span>
        <span class="count">{{ groupCounts.default }}</span>
        <el-dropdown :persistent="false" trigger="click" @click.stop>
          <el-button
            :icon="MoreFilled"
            circle
            size="small"
            class="group-menu-btn"
            aria-label="未分组操作"
            @click.stop
          />
          <template #dropdown>
            <el-dropdown-menu>
              <PinStickerGroup
                :library-id="agentId"
                :group="ungrouped"
                in-menu
                @open-cover="stickerCover = $event"
              />
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>

      <div class="divider" v-if="sortedGroups.length > 0"></div>
      <div class="group-label" v-if="sortedGroups.length > 0">自定义分组</div>

      <VueDraggableNext
        :model-value="sortedGroups"
        handle=".group-grip"
        :force-fallback="true"
        :fallback-on-body="true"
        :fallback-tolerance="4"
        :animation="150"
        ghost-class="group-ghost"
        @update:model-value="emit('reorder-groups', $event)"
      >
        <div
          v-for="(group, index) in sortedGroups"
          :key="group.id"
          class="group-item custom-group"
          :class="{ active: selectedGroup === group.id }"
          @click="selectGroup(group.id)"
          @dragover.prevent
          @drop="emit('drop-on-group', group.id)"
        >
          <button
            v-if="sortedGroups.length > 1"
            type="button"
            class="group-grip"
            title="拖动排序，或按 ↑ ↓ 移动"
            :aria-label="`调整${group.displayName}的顺序`"
            @click.stop
            @keydown.up.prevent.stop="moveGroup(index, -1)"
            @keydown.down.prevent.stop="moveGroup(index, 1)"
          >
            <GripVertical :size="15" aria-hidden="true" />
          </button>
          <Avatar
            v-if="group.icon"
            :src="group.icon"
            :alt="group.displayName"
            :size="24"
            :radius="3"
            :border="false"
            background-color="transparent"
            class="group-icon"
          />
          <el-icon v-else><Folder /></el-icon>
          <span class="name" :title="group.description">{{
            group.displayName
          }}</span>
          <span class="count">{{ groupCounts[group.id] || 0 }}</span>
          <el-dropdown
            :persistent="false"
            trigger="click"
            @command="
              (cmd: string) => {
                if (cmd === 'edit') emit('edit-group', group);
                else if (cmd === 'delete') emit('delete-group', group);
                else if (cmd === 'copyMacro')
                  emit('copy-group-macro', group.id);
              }
            "
            @click.stop
          >
            <el-button
              :icon="MoreFilled"
              circle
              size="small"
              class="group-menu-btn"
              @click.stop
            />
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="edit" :icon="Edit"
                  >编辑分组</el-dropdown-item
                >
                <el-dropdown-item command="copyMacro" :icon="CopyDocument"
                  >复制分组宏</el-dropdown-item
                >
                <PinStickerGroup
                  :library-id="agentId"
                  :group="group"
                  in-menu
                  @open-cover="stickerCover = $event"
                />
                <el-dropdown-item command="delete" :icon="Delete" divided
                  >删除分组</el-dropdown-item
                >
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </VueDraggableNext>
    </div>
    <el-button v-if="agentId" text @click="openLibraryTrash(agentId)">最近删除</el-button>
  </div>
  <StickerPackDialog
    v-if="stickerCover"
    v-bind="stickerCover"
    mode="cover"
    @close="stickerCover = undefined"
  />
</template>

<style scoped>
.sidebar {
  width: 200px;
  flex-shrink: 0;
  border-right: 1px solid var(--el-border-color-lighter);
  display: flex;
  flex-direction: column;
  background-color: var(--el-bg-color-page);
}

.sidebar-header {
  padding: 16px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.title {
  font-weight: 600;
  font-size: 14px;
}

.group-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
}

.group-item {
  display: flex;
  align-items: center;
  padding: 8px 12px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--el-text-color-regular);
  font-size: 13px;
  transition:
    background-color 0.2s,
    color 0.2s;
  margin-bottom: 2px;
}

.custom-group {
  padding-inline: 2px 4px;
  gap: 4px;
}

.group-grip {
  display: grid;
  place-items: center;
  flex: 0 0 18px;
  height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--el-text-color-placeholder);
  cursor: grab;
  touch-action: none;
  user-select: none;
}

.group-grip:hover,
.group-grip:focus-visible {
  color: var(--el-color-primary);
}

.group-grip:active {
  cursor: grabbing;
}

.group-ghost {
  opacity: 0.4;
}

.group-item:hover {
  background-color: var(--el-fill-color);
}

.group-item.active {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.1)
  );
  color: var(--el-color-primary);
}

.group-item:not(.custom-group) .el-icon {
  margin-right: 8px;
  font-size: 16px;
}

.group-icon {
  flex-shrink: 0;
}

.group-item .name {
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.group-item .count {
  font-size: 12px;
  color: var(--el-text-color-placeholder);
  background-color: var(--el-fill-color-darker);
  padding: 2px 6px;
  border-radius: 10px;
}

.group-item.active .count {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.15)
  );
  color: var(--el-color-primary);
}

.divider {
  height: 1px;
  background-color: var(--el-border-color-lighter);
  margin: 8px 4px;
}

.group-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  padding: 4px 12px;
  margin-top: 4px;
}

.group-menu-btn {
  opacity: 0;
  transition: opacity 0.2s;
}

.group-item:hover .group-menu-btn {
  opacity: 1;
}
</style>
