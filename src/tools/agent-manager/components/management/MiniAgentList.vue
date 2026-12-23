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
import { computed, ref } from "vue";
import { useMeasuredVirtualizer } from "@/composables/useMeasuredVirtualizer";
import { useAgentStore } from "../../stores/agentStore";
import type { ChatAgent } from "../../../../shared/agents/types";
import { Search, Plus } from "@element-plus/icons-vue";
import Avatar from "@/components/common/Avatar.vue";
import { resolveAgentAvatarPath } from "@/tools/agent-manager/utils/agentAssetUtils";

interface Emits {
  (e: "switch", agent: ChatAgent): void;
  (e: "create"): void;
}

const emit = defineEmits<Emits>();
defineProps<{
  currentAgentId?: string | null;
}>();

const agentStore = useAgentStore();
const searchQuery = ref("");

// 过滤和排序逻辑
const filteredAgents = computed(() => {
  let result = agentStore.agents;

  if (searchQuery.value.trim()) {
    const query = searchQuery.value.toLowerCase();
    result = result.filter(
      (agent) =>
        agent.name.toLowerCase().includes(query) ||
        agent.shortId?.includes(query) ||
        (agent.displayName &&
          agent.displayName.toLowerCase().includes(query)) ||
        (agent.description && agent.description.toLowerCase().includes(query))
    );
  }

  // 按最后使用时间排序
  return [...result].sort((a, b) => {
    const aTime = a.lastUsedAt ? new Date(a.lastUsedAt).getTime() : 0;
    const bTime = b.lastUsedAt ? new Date(b.lastUsedAt).getTime() : 0;
    return bTime - aTime;
  });
});

// 虚拟列表
const listRef = ref<HTMLElement | null>(null);
const virtualizer = useMeasuredVirtualizer(filteredAgents, {
  getItemKey: (agent) => agent.id,
  getScrollElement: () => listRef.value,
  estimateSize: () => 50,
});
const virtualAgents = computed(() =>
  virtualizer.value
    .getVirtualItems()
    .map((item) => ({ ...item, agent: filteredAgents.value[item.index] }))
);
const totalSize = computed(() => virtualizer.value.getTotalSize());

const handleAgentClick = (agent: ChatAgent) => {
  emit("switch", agent);
};

const handleCreate = () => {
  emit("create");
};
</script>

<template>
  <div class="mini-agent-list">
    <div class="list-container" ref="listRef">
      <div v-if="agentStore.agents.length === 0" class="empty-state">
        <p>暂无智能体</p>
      </div>
      <div v-else-if="filteredAgents.length === 0" class="empty-state">
        <p>无匹配结果</p>
      </div>

      <div
        v-else
        class="virtual-list-content"
        :style="{ height: `${totalSize}px` }"
      >
        <div
          v-for="{ agent, index, start } in virtualAgents"
          :key="agent.id"
          :data-index="index"
          :ref="(el) => virtualizer.measureElement(el as HTMLElement)"
          class="virtual-list-row"
          :style="{ transform: `translateY(${start}px)` }"
        >
          <div
            :class="['agent-item', { active: agent.id === currentAgentId }]"
            @click="handleAgentClick(agent)"
          >
            <Avatar
              :src="resolveAgentAvatarPath(agent) || ''"
              :name="agent.name"
              :size="24"
              shape="square"
              :radius="4"
            />
            <div class="agent-info">
              <div class="agent-name-row">
                <span class="agent-name">{{
                  agent.displayName || agent.name
                }}</span>
                <small v-if="agent.shortId" class="agent-desc">{{
                  agent.shortId
                }}</small>
              </div>
              <div
                v-if="agent.description"
                class="agent-desc"
                :title="agent.description"
              >
                {{ agent.description }}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="footer">
      <el-tooltip content="创建新智能体" placement="top" :show-after="500">
        <el-button :icon="Plus" size="small" circle @click="handleCreate" />
      </el-tooltip>
      <el-input
        v-model="searchQuery"
        placeholder="搜索智能体..."
        :prefix-icon="Search"
        size="small"
        clearable
        class="search-input"
      />
    </div>
  </div>
</template>

<style scoped>
.mini-agent-list {
  display: flex;
  flex-direction: column;
  height: 350px;
  width: 100%;
  background-color: var(--card-bg);
}

.list-container {
  flex: 1;
  overflow-y: auto;
  padding: 4px;
}

.empty-state {
  display: flex;
  justify-content: center;
  align-items: center;
  height: 100px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.agent-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  margin-bottom: 2px;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s;
  border: 1px solid transparent;
}

.agent-item:hover {
  background-color: var(--el-fill-color-light);
}

.agent-item.active {
  background-color: rgba(var(--el-color-primary-rgb), 0.1);
  border-color: rgba(var(--el-color-primary-rgb), 0.3);
}

.agent-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.agent-name-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.agent-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.agent-desc {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.footer {
  display: flex;
  gap: 8px;
  padding: 8px 12px;
  border-top: var(--border-width) solid var(--border-color);
  align-items: center;
}

.search-input {
  flex: 1;
}

/* Scrollbar styling */
.list-container::-webkit-scrollbar {
  width: 4px;
}

.list-container::-webkit-scrollbar-track {
  background: transparent;
}

.list-container::-webkit-scrollbar-thumb {
  background: var(--el-border-color-lighter);
  border-radius: 2px;
}

.list-container::-webkit-scrollbar-thumb:hover {
  background: var(--el-border-color-light);
}

.virtual-list-content {
  position: relative;
  width: 100%;
}

.virtual-list-row {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
}
</style>
