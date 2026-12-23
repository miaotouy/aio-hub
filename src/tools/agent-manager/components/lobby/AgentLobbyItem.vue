<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import {
  ArrowRight,
  CircleArrowUp,
  Ellipsis,
  FolderInput,
  Pencil,
  Pin,
  PinOff,
} from "lucide-vue-next";
import Avatar from "@/components/common/Avatar.vue";
import { AgentCategoryLabels, type ChatAgent } from "@/shared/agents/types";
import { resolveAgentAvatarPath } from "../../utils/agentAssetUtils";
import type { AgentManagementAction } from "../../composables/useAgentManagementActions";
import AgentActionMenuItems from "../management/AgentActionMenuItems.vue";

const props = defineProps<{
  agent: ChatAgent;
  pinned: boolean;
  refreshing: boolean;
  hasUpdate: boolean;
  canOrganize: boolean;
}>();
const emit = defineEmits<{
  chat: [agent: ChatAgent];
  action: [command: AgentManagementAction, agent: ChatAgent];
  pin: [id: string];
  move: [agent: ChatAgent];
}>();
const title = computed(() => props.agent.displayName || props.agent.name);
const version = computed(() => props.agent.agentVersion?.trim());
function command(action: AgentManagementAction | "pin" | "move") {
  if (action === "pin") emit("pin", props.agent.id);
  else if (action === "move") emit("move", props.agent);
  else emit("action", action, props.agent);
}
</script>

<template>
  <article
    data-part="item"
    :data-pinned="pinned"
    data-testid="agent-manager-card"
    :data-agent-id="agent.id"
  >
    <button
      type="button"
      class="lobby-chat"
      :aria-label="`与${title}开聊`"
      @click="emit('chat', agent)"
    >
      <span data-part="portrait" aria-hidden="true">
        <Avatar
          :src="resolveAgentAvatarPath(agent) || ''"
          :alt="title"
          :size="40"
          :radius="10"
          :border="false"
        />
      </span>
      <span class="lobby-copy">
        <span class="lobby-heading">
          <Pin v-if="pinned" class="lobby-pin" :size="14" aria-label="已固定" />
          <span data-part="title" :title="title">{{ title }}</span>
          <span
            v-if="agent.category || version || agent.shortId"
            data-part="meta"
          >
            <span v-if="agent.shortId" title="素材库短 ID">{{
              agent.shortId
            }}</span>
            <span v-if="agent.category">{{
              AgentCategoryLabels[agent.category] || agent.category
            }}</span>
            <span v-if="version" :title="`配置版本 ${version}`">{{
              version
            }}</span>
          </span>
        </span>
        <span
          v-if="agent.description?.trim()"
          data-part="description"
          :title="agent.description"
          >{{ agent.description }}</span
        >
        <span class="lobby-enter">进入对话 <ArrowRight :size="15" /></span>
      </span>
    </button>
    <div data-part="actions">
      <button
        v-if="hasUpdate"
        type="button"
        class="lobby-update"
        :aria-label="`${title}有模板更新`"
        title="查看模板更新"
        @click="command('templates')"
      >
        <CircleArrowUp :size="17" />
      </button>
      <button
        type="button"
        data-testid="agent-manager-edit"
        :aria-label="`编辑${title}`"
        title="编辑"
        @click="command('edit')"
      >
        <Pencil :size="15" />
      </button>
      <el-dropdown
        :persistent="false"
        trigger="click"
        @command="command"
        max-height="70vh"
      >
        <button
          type="button"
          :aria-label="`${title}的更多操作`"
          title="更多操作"
        >
          <Ellipsis :size="18" />
        </button>
        <template #dropdown>
          <AgentActionMenuItems
            :refreshing="refreshing"
            :has-update="hasUpdate"
          >
            <el-dropdown-item command="pin" :disabled="!canOrganize"
              ><el-icon><component :is="pinned ? PinOff : Pin" /></el-icon
              >{{ pinned ? "取消固定" : "固定到顶部" }}</el-dropdown-item
            >
            <el-dropdown-item command="move" :disabled="!canOrganize"
              ><el-icon><FolderInput /></el-icon>移动到分组…</el-dropdown-item
            >
          </AgentActionMenuItems>
        </template>
      </el-dropdown>
    </div>
  </article>
</template>
