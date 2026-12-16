<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, shallowRef } from "vue";
import { ChevronRight, Pin } from "lucide-vue-next";
import type { ChatAgent } from "@/shared/agents/types";
import type { AgentManagementAction } from "../../composables/useAgentManagementActions";
import { useAgentLobbyPreferences } from "../../composables/useAgentLobbyPreferences";
import { projectLobby, toggleId } from "../../utils/agentLobby";
import AgentLobbyItem from "./AgentLobbyItem.vue";
import LobbyOrganizer from "./LobbyOrganizer.vue";
import "./agentLobby.css";

const props = defineProps<{
  agents: ChatAgent[];
  updates: ReadonlyMap<string, unknown>;
  refreshing: Set<string>;
  loaded: boolean;
  query: string;
  category: string;
}>();
const emit = defineEmits<{
  create: [];
  clearFilters: [];
  chat: [agent: ChatAgent];
  action: [command: AgentManagementAction, agent: ChatAgent];
}>();
const { preferences: prefs, ready, update } = useAgentLobbyPreferences();
const lobby = computed(() =>
  projectLobby(props.agents, prefs.value, props.query, props.category)
);
const organizer = shallowRef<{
  tab: "groups" | "pinned";
  moving?: ChatAgent;
}>();
function organize() {
  organizer.value = { tab: "groups" };
}
defineExpose({ organize });
</script>

<template>
  <div data-library="agents" :data-skin="prefs.skin">
    <div class="lobby-list">
      <section
        v-for="section in lobby.sections"
        :key="section.id"
        data-part="group"
        :data-kind="section.kind"
      >
        <div class="lobby-group-bar">
          <h3 v-if="section.kind === 'results'">
            {{ section.name }} <span>{{ section.agents.length }}</span>
          </h3>
          <button
            v-else
            type="button"
            class="lobby-toggle"
            :aria-expanded="!section.collapsed"
            :disabled="!ready"
            @click="
              update({ collapsedIds: toggleId(prefs.collapsedIds, section.id) })
            "
          >
            <ChevronRight :size="16" /><Pin
              v-if="section.kind === 'pinned'"
              :size="14"
            /><strong :title="section.name">{{ section.name }}</strong
            ><span>{{ section.agents.length }}</span>
          </button>
          <button
            v-if="section.kind === 'pinned' || section.kind === 'custom'"
            type="button"
            class="lobby-manage"
            @click="
              organizer = {
                tab: section.kind === 'pinned' ? 'pinned' : 'groups',
              }
            "
          >
            {{ section.kind === "pinned" ? "管理固定" : "管理分组" }}
          </button>
        </div>
        <div v-if="!section.collapsed" data-part="items">
          <AgentLobbyItem
            v-for="agent in section.agents"
            :key="agent.id"
            :agent="agent"
            :pinned="lobby.pinned.has(agent.id)"
            :refreshing="refreshing.has(agent.id)"
            :has-update="updates.has(agent.id)"
            :can-organize="ready"
            @chat="emit('chat', $event)"
            @action="(action, item) => emit('action', action, item)"
            @pin="update({ pinnedIds: toggleId(prefs.pinnedIds, $event) })"
            @move="organizer = { tab: 'groups', moving: $event }"
          />
        </div>
      </section>
      <el-empty v-if="loaded && !agents.length" description="还没有智能体"
        ><el-button type="primary" @click="emit('create')"
          >新建智能体</el-button
        ></el-empty
      >
      <el-empty
        v-else-if="loaded && !lobby.sections.length"
        description="没有找到匹配的智能体"
        ><el-button @click="emit('clearFilters')">清空筛选</el-button></el-empty
      >
    </div>
    <LobbyOrganizer
      v-if="organizer"
      :prefs="prefs"
      :pinned="lobby.pinned"
      :moving="organizer.moving"
      :initial-tab="organizer.tab"
      @update="update"
      @close="organizer = undefined"
    />
  </div>
</template>
