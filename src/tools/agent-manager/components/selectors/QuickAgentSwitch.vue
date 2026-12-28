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
import { useOverlayZIndex } from "@/composables/useDialogZIndex";
import { ref, onMounted, onUnmounted } from "vue";
import { Edit } from "lucide-vue-next";
import { ElIcon } from "element-plus";
import Avatar from "@/components/common/Avatar.vue";
import { useResolvedAgentAvatar } from "@/tools/agent-manager/utils/agentAssetUtils";
import { computed } from "vue";

interface Props {
  visible: boolean;
  agents: any[];
  currentAgentId?: string;
  position: { x: number; y: number };
}

const props = defineProps<Props>();
const { zIndex } = useOverlayZIndex(() => props.visible);
const emit = defineEmits(["select", "close", "edit"]);

const containerRef = ref<HTMLElement | null>(null);

const handleClose = (e: MouseEvent) => {
  if (containerRef.value && !containerRef.value.contains(e.target as Node)) {
    emit("close");
  }
};

onMounted(() => {
  window.addEventListener("mousedown", handleClose);
});

onUnmounted(() => {
  window.removeEventListener("mousedown", handleClose);
});

const getAgentAvatar = (agent: any) => {
  return useResolvedAgentAvatar(computed(() => agent)).value || "";
};
</script>

<template>
  <Teleport to="body">
    <Transition name="fade-in">
      <div
        v-if="visible"
        ref="containerRef"
        class="quick-agent-switch-container chat-agent-switch"
        data-overlay-layer
        :style="{
          zIndex,
          '--switch-top': `${position.y}px`,
          '--switch-left': `${position.x}px`,
        }"
      >
        <div class="switch-header">
          <span>快捷切换智能体</span>
          <div class="header-action-btn" @click.stop="emit('edit')">
            <el-icon :size="12">
              <Edit />
            </el-icon>
            <span>编辑当前</span>
          </div>
        </div>
        <div class="agent-list chat-agent-switch-list">
          <div
            v-for="agent in agents"
            :key="agent.id"
            :class="[
              'agent-item chat-agent-option',
              { active: agent.id === currentAgentId },
            ]"
            @click="emit('select', agent.id)"
          >
            <Avatar
              :src="getAgentAvatar(agent)"
              :size="24"
              shape="square"
              :radius="4"
            />
            <span class="name">{{ agent.displayName || agent.name }}</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.quick-agent-switch-container {
  position: fixed;
  top: var(--switch-top);
  --switch-x: clamp(8px, var(--switch-left), 100vw - 228px);
  left: var(--switch-x);
  box-sizing: border-box;
  width: max-content;
  max-width: min(360px, calc(100vw - 8px - var(--switch-x)));
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  box-shadow: var(--el-box-shadow-light);
  min-width: min(220px, calc(100vw - 16px));
  max-height: min(400px, calc(100vh - var(--switch-top) - 8px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: slide-up 0.2s ease-out;
}

.switch-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--text-color-secondary);
  border-bottom: var(--border-width) solid var(--border-color);
  background-color: rgba(var(--el-fill-color-rgb), 0.5);
}

.header-action-btn {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: var(--primary-color);
  transition: opacity 0.2s ease;
  padding: 2px 6px;
  border-radius: 4px;
}

.header-action-btn:hover {
  background-color: rgba(var(--primary-color-rgb), 0.1);
}

.agent-list {
  padding: 4px;
  overflow-y: auto;
  max-height: 320px;
}
.agent-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  cursor: pointer;
  border-radius: 6px;
  transition: all 0.2s ease;
}

.agent-item:hover {
  background-color: var(--el-fill-color-light);
}

.agent-item.active {
  background-color: rgba(var(--primary-color-rgb), 0.1);
  color: var(--primary-color);
}

.agent-item .name {
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@keyframes slide-up {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.fade-in-enter-active,
.fade-in-leave-active {
  transition: opacity 0.2s;
}

.fade-in-enter-from,
.fade-in-leave-to {
  opacity: 0;
}
</style>
