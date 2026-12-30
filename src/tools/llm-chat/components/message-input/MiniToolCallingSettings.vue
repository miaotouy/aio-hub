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
import MethodToggleGroup from "@/tools/tool-calling/components/MethodToggleGroup.vue";
import type { AgentEditorLocation } from "@/presentation/agent-editor";
import ProcessPermissionsButton from "@/tools/tool-calling/components/process/ProcessPermissionsButton.vue";
import ToolApprovalModeSelect from "@/tools/tool-calling/components/ToolApprovalModeSelect.vue";
import MethodDeliverySelect from "@/tools/tool-calling/components/MethodDeliverySelect.vue";
import {
  setMethodDeliveryPreference,
  supportsMethodDelivery,
} from "@/tools/tool-calling/components/methodDeliveryPreference";
import { computed, ref } from "vue";
import { useLocalStorage, useWindowSize } from "@vueuse/core";
import { toolCatalog } from "@/services/tool-catalog";
import { ElInput, ElSwitch } from "element-plus";
import QuickToolSettings from "./QuickToolSettings.vue";
import { roleToolSettings } from "@/tools/tool-calling/components/roleToolSettings";
import {
  Cpu,
  Power,
  Zap,
  ChevronDown,
  Search,
  Settings,
  HelpCircle,
  BookOpen,
  ListFilter,
  Workflow,
} from "lucide-vue-next";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import ToolCallingHelpDialog from "../common/ToolCallingHelpDialog.vue";
import InputPanelHeader from "@/components/common/input-panel/InputPanelHeader.vue";
import { useToolCalling } from "@/tools/tool-calling/composables/useToolCalling";
import {
  toolSource,
  useToolSearch,
} from "@/tools/tool-calling/composables/useToolSearch";
import { usesSkillPageApproval } from "@/shared/skills/agent-access";
import {
  approvalHint,
  usesGeneralApproval,
  skillApprovalLocation,
} from "@/tools/tool-calling/components/approvalPreferences";
import { isAgentMethodEnabled } from "@/shared/tool-calling/method-policy";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  type ToolCallConfig,
} from "@/shared/agents/types";
import { useIsVcpChannel } from "../../composables/useIsVcpChannel";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";

const props = defineProps<{ isVcp?: boolean }>();
const emit = defineEmits<{
  "open-advanced": [location: AgentEditorLocation];
}>();
const agentStore = useAgentStore();
const { currentAgentId } = useLlmChatUiState();
const { isVcpChannel } = useIsVcpChannel();
const currentAgent = computed(() =>
  currentAgentId.value ? agentStore.getAgentById(currentAgentId.value) : null
);
const config = computed(
  () => currentAgent.value?.toolCallConfig ?? DEFAULT_TOOL_CALL_CONFIG
);
const showHelpDialog = ref(false);
const searchQuery = ref("");
const onlyEnabled = ref(false);
const { width: viewportWidth, height: viewportHeight } = useWindowSize();
const compactWindow = computed(
  () => viewportWidth.value < 380 || viewportHeight.value < 420
);
const expandedToolId = ref<string | null>(null);
const collapsed = useLocalStorage<Record<string, boolean>>(
  "llm-chat:collapsed-tool-sources",
  {}
);
const { getDiscoveredMethods } = useToolCalling();
const catalogError = toolCatalog.error;
function refreshTools() {
  void toolCatalog.refresh().catch(() => {});
}
refreshTools();
const discoveredTools = computed(() => getDiscoveredMethods());
const { filteredTools } = useToolSearch(discoveredTools, searchQuery);
const query = computed(() => searchQuery.value.trim().toLowerCase());
const normalizeSettingQuery = (value: string) =>
  value.toLowerCase().replace(/\s+/g, "");
const shortcuts = [
  {
    label: "JS 工具编排",
    sectionId: "abilities.delivery",
    settingId: "execution.nativeOrchestration",
    keywords: ["JS 编排", "JavaScript", "QuickJS", "orchestrate"],
  },
  {
    label: "工具投递",
    sectionId: "abilities.delivery",
    settingId: "toolDeliveryMode",
    keywords: ["原生", "文本", "native"],
  },
  {
    label: "合并搜索",
    sectionId: "abilities.delivery",
    settingId: "execution.semanticSearch",
    keywords: ["semantic search"],
  },
  {
    label: "角色转换",
    sectionId: "abilities.delivery",
    settingId: "delivery.convertRole",
    keywords: ["VCP", "convertRole"],
  },
  {
    label: "会话历史回读",
    sectionId: "abilities.delivery",
    settingId: "delivery.branchHistory",
    keywords: ["历史", "原文回读", "聊天记录", "search_sessions", "read_session"],
  },
  {
    label: "AI 审批",
    sectionId: "abilities.execution",
    settingId: "decisionArbitration",
    keywords: ["模型", "放行", "AI 自动审批"],
  },
  {
    label: "审批策略与阈值",
    sectionId: "abilities.execution",
    settingId: "execution.policy",
    keywords: ["JEV", "仲裁", "风险"],
  },
] satisfies (Required<AgentEditorLocation> & {
  label: string;
  keywords: string[];
})[];
const matches = computed(() => {
  const settingQuery = normalizeSettingQuery(query.value);
  return settingQuery
    ? shortcuts.filter(({ label, keywords }) =>
        [label, ...keywords].some((keyword) =>
          normalizeSettingQuery(keyword).includes(settingQuery)
        )
      )
    : [];
});
const sourceLabels = {
  内置: "AIO 原生",
  VCP: "VCP 桥接",
  插件: "独立插件",
  扩展: "扩展",
};
const groups = computed(() =>
  Object.entries(sourceLabels)
    .map(([source, label]) => ({
      source,
      label,
      open: !!query.value || !collapsed.value[source],
      tools: filteredTools.value
        .filter(
          (t) =>
            toolSource(t) === source &&
            (!onlyEnabled.value || toolEnabled(t.toolId))
        )
        .map((t) => ({
          ...t,
          settings: roleToolSettings(t),
          count: t.methods.filter((m) =>
            isAgentMethodEnabled(config.value, t.toolId, m.name)
          ).length,
        })),
    }))
    .filter((group) => group.tools.length)
);
function toolEnabled(id: string) {
  return config.value.toolToggles?.[id] ?? config.value.defaultToolEnabled;
}
function toolApproval(id: string) {
  return config.value.autoApproveTools?.[id] === true;
}
function methodApproval(id: string, name: string) {
  return config.value.autoApproveMethods?.[id + "_" + name] === true;
}
function update(change: (value: ToolCallConfig) => void, save = true) {
  const agent = currentAgent.value;
  if (!agent) return;
  agent.toolCallConfig ??= structuredClone(DEFAULT_TOOL_CALL_CONFIG);
  change(agent.toolCallConfig);
  if (save) agentStore.persistAgent(agent);
}
function setMethods(id: string, names: string[], enabled: boolean) {
  update((c) => {
    for (const name of names)
      (c.methodToggles ??= {})[id + "_" + name] = enabled;
  }, false);
}
function toggleTool(id: string) {
  update((c) => {
    (c.toolToggles ??= {})[id] = !toolEnabled(id);
  });
}
function toggleApproval(id: string, name?: string) {
  update((c) => {
    if (name)
      (c.autoApproveMethods ??= {})[id + "_" + name] = !methodApproval(
        id,
        name
      );
    else (c.autoApproveTools ??= {})[id] = !toolApproval(id);
  });
}
function openAdvanced({ sectionId, settingId }: AgentEditorLocation) {
  if (!currentAgent.value) return;
  emit("open-advanced", settingId ? { sectionId, settingId } : { sectionId });
}
</script>

<template>
  <div class="mini-tool-settings">
    <InputPanelHeader>
      <div class="settings-toolbar">
        <div class="toolbar-switches">
          <el-switch
            :model-value="config.enabled"
            :disabled="!currentAgent"
            aria-label="启用 AIO 工具调用"
            size="small"
            @update:model-value="
              (value) => update((c) => (c.enabled = !!value))
            "
          />
          <ToolApprovalModeSelect
            :key="currentAgent?.id"
            :config="config"
            :disabled="!currentAgent"
            @change="(value) => update((c) => Object.assign(c, value))"
          />
          <el-switch
            :model-value="config.nativeOrchestration ?? false"
            :disabled="!currentAgent"
            active-text="JS 编排"
            aria-label="JS 编排"
            size="small"
            @update:model-value="
              (value) => update((c) => (c.nativeOrchestration = !!value))
            "
          />
        </div>
        <div class="toolbar-search">
          <el-input
            v-model="searchQuery"
            class="tool-search"
            placeholder="搜索工具、方法或设置"
            aria-label="搜索工具、方法或设置"
            size="small"
            clearable
            :prefix-icon="Search"
          />
          <button
            class="action"
            type="button"
            title="只看已开"
            aria-label="只看已开"
            :aria-pressed="onlyEnabled"
            @click="onlyEnabled = !onlyEnabled"
          >
            <ListFilter :size="16" />
          </button>
        </div>
      </div>
    </InputPanelHeader>
    <InputPanelHeader actions>
      <button
        class="action"
        type="button"
        title="工具高级设置"
        aria-label="工具高级设置"
        :disabled="!currentAgent"
        @click="openAdvanced({ sectionId: 'abilities.tools' })"
      >
        <Settings :size="16" />
      </button>
      <button
        class="action"
        type="button"
        title="工具调用帮助"
        aria-label="工具调用帮助"
        @click="showHelpDialog = true"
      >
        <HelpCircle :size="16" />
      </button>
    </InputPanelHeader>
    <ToolCallingHelpDialog v-model="showHelpDialog" />
    <div class="tools-mini-list">
      <div
        v-if="!currentAgent || catalogError || (props.isVcp ?? isVcpChannel)"
        class="scope"
      >
        <span v-if="!currentAgent">请先选择角色</span>
        <span v-if="props.isVcp ?? isVcpChannel">VCP 预设工具由服务端执行</span>
        <button
          v-if="catalogError"
          class="link"
          type="button"
          :title="catalogError"
          @click="refreshTools"
        >
          工具列表更新失败，重试
        </button>
      </div>
      <button
        v-for="item in matches"
        :key="item.settingId"
        class="link shortcut"
        type="button"
        :disabled="!currentAgent"
        @click="openAdvanced(item)"
      >
        <Workflow :size="14" />{{ item.label }}
      </button>
      <div v-if="!groups.length && !matches.length" class="empty-hint">
        暂无匹配的工具
      </div>
      <section v-for="group in groups" :key="group.source">
        <button
          class="source"
          type="button"
          :disabled="!!query"
          :aria-expanded="group.open"
          @click="collapsed[group.source] = group.open"
        >
          <ChevronDown :size="14" :class="{ closed: !group.open }" />{{
            group.label
          }}
          · {{ group.tools.length }}
        </button>
        <div v-if="group.open" class="tool-grid">
          <div
            v-for="tool in group.tools"
            :key="tool.toolId"
            class="tool-group"
            :class="{ 'is-expanded': expandedToolId === tool.toolId }"
          >
            <div class="mini-tool-item">
              <button
                type="button"
                class="tool-main"
                :aria-expanded="expandedToolId === tool.toolId"
                @click="
                  expandedToolId =
                    expandedToolId === tool.toolId ? null : tool.toolId
                "
              >
                <span v-if="typeof tool.icon === 'string'" class="tool-icon">{{
                  tool.icon
                }}</span
                ><component
                  v-else
                  :is="tool.icon || Cpu"
                  :size="15"
                  class="tool-icon"
                />
                <span class="tool-name" :title="tool.toolName">{{
                  tool.toolName
                }}</span>
                <span
                  class="methods-count"
                  :title="'已配置 ' + tool.count + ' 个方法'"
                  >{{ tool.count }}/{{ tool.methods.length }}</span
                >
                <ChevronDown
                  :size="13"
                  :class="{ closed: expandedToolId !== tool.toolId }"
                />
              </button>
              <div class="tool-switches">
                <QuickToolSettings
                  v-if="tool.settings && currentAgent"
                  :key="currentAgent.id"
                  :tool-id="tool.toolId"
                  :title="tool.toolName + '设置'"
                  :agent-name="currentAgent.displayName || currentAgent.name"
                  :settings="tool.settings"
                  :compact-window="compactWindow"
                  :model-value="config.toolSettings?.[tool.toolId] ?? {}"
                  @update:model-value="
                    (value) =>
                      update((c) => {
                        (c.toolSettings ??= {})[tool.toolId] = value;
                      })
                  "
                />
                <button
                  type="button"
                  class="action icon-toggle--auto"
                  :disabled="!currentAgent"
                  :class="{ active: toolApproval(tool.toolId) }"
                  :aria-pressed="toolApproval(tool.toolId)"
                  :aria-label="tool.toolName + '按规则放行'"
                  v-if="
                    tool.methods.some((m) =>
                      usesGeneralApproval(tool.toolId, m)
                    )
                  "
                  :title="approvalHint(config, tool.toolId)"
                  @click="toggleApproval(tool.toolId)"
                >
                  <Zap :size="14" />
                </button>
                <button
                  type="button"
                  class="action icon-toggle--power"
                  :disabled="!currentAgent"
                  :class="{ active: toolEnabled(tool.toolId) }"
                  :aria-pressed="toolEnabled(tool.toolId)"
                  :aria-label="'启用' + tool.toolName"
                  :title="toolEnabled(tool.toolId) ? '停用工具' : '启用工具'"
                  @click="toggleTool(tool.toolId)"
                >
                  <Power :size="14" />
                </button>
              </div>
            </div>
            <MethodToggleGroup
              v-if="currentAgent && expandedToolId === tool.toolId"
              :key="currentAgent.id"
              class="methods-submenu"
              :methods="tool.methods"
              :enabled-count="tool.count"
              :is-enabled="
                (name) => isAgentMethodEnabled(config, tool.toolId, name)
              "
              @set="(names, enabled) => setMethods(tool.toolId, names, enabled)"
              @commit="currentAgent && agentStore.persistAgent(currentAgent)"
            >
              <div v-if="tool.toolId === 'process'" class="process-actions">
                <ProcessPermissionsButton :agent-id="currentAgent.id" />
              </div>
              <div
                v-for="method in tool.methods"
                :key="method.name"
                class="method-subitem"
              >
                <span
                  class="tool-name"
                  :title="method.description || method.name"
                  >{{ method.displayName || method.name }}</span
                >
                <button
                  v-if="usesSkillPageApproval(tool.toolId, method.name)"
                  type="button"
                  class="action"
                  title="在技能页设置"
                  aria-label="在技能页设置"
                  @click="
                    emit('open-advanced', skillApprovalLocation(method.name))
                  "
                >
                  <BookOpen :size="14" />
                </button>
                <button
                  v-else-if="usesGeneralApproval(tool.toolId, method)"
                  type="button"
                  class="action icon-toggle--auto"
                  :class="{ active: methodApproval(tool.toolId, method.name) }"
                  :aria-pressed="methodApproval(tool.toolId, method.name)"
                  :aria-label="method.name + '按规则放行'"
                  :title="approvalHint(config, tool.toolId, method.name)"
                  @click="toggleApproval(tool.toolId, method.name)"
                >
                  <Zap :size="14" />
                </button>
                <MethodDeliverySelect
                  v-if="supportsMethodDelivery(tool, method)"
                  :config="config"
                  :tool-id="tool.toolId"
                  :method="method"
                  @change="
                    (value) =>
                      update((c) =>
                        setMethodDeliveryPreference(
                          c,
                          tool.toolId,
                          method.name,
                          value
                        )
                      )
                  "
                />
                <button
                  v-else
                  type="button"
                  class="action icon-toggle--power"
                  :class="{
                    active: isAgentMethodEnabled(
                      config,
                      tool.toolId,
                      method.name
                    ),
                  }"
                  :aria-pressed="
                    isAgentMethodEnabled(config, tool.toolId, method.name)
                  "
                  :aria-label="'启用' + method.name"
                  :data-method-toggle="method.name"
                >
                  <Power :size="14" />
                </button>
              </div>
            </MethodToggleGroup>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
<style scoped>
.mini-tool-settings {
  display: flex;
  flex-direction: column;
  max-height: var(--input-panel-max-height);
  font-size: 12px;
}
.settings-toolbar,
.toolbar-switches,
.toolbar-search,
.scope,
.mini-tool-item,
.tool-main,
.tool-switches,
.method-subitem,
.source,
.shortcut,
.action {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.toolbar-switches,
.settings-toolbar,
.scope {
  flex-wrap: wrap;
}
.settings-toolbar {
  font-size: 12px;
}
.toolbar-switches {
  flex: none;
  max-width: 100%;
  min-height: 26px;
}
.toolbar-search {
  flex: 1 1 200px;
}
.tool-search {
  flex: 1;
  min-width: 0;
}
.tools-mini-list {
  overflow: auto;
  overscroll-behavior: contain;
  padding: 5px 9px 8px;
}
.scope {
  color: var(--text-color-secondary);
  gap: 5px 12px;
  padding: 3px 6px;
}
button {
  border: none;
  cursor: pointer;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0;
}
button:disabled {
  cursor: default;
}
.action {
  width: 26px;
  height: 26px;
  flex: none;
  justify-content: center;
  border-radius: 5px;
  color: var(--text-color-secondary);
}
.action:disabled {
  opacity: 0.5;
}
.action:focus-visible {
  outline: 2px solid var(--primary-color);
  outline-offset: 1px;
}
.action:enabled:hover,
.action[aria-expanded="true"],
.action[aria-pressed="true"],
.mini-tool-item:hover,
.method-subitem:hover,
.source:hover {
  background: color-mix(in srgb, var(--primary-color) 10%, transparent);
}
.action[aria-pressed="true"],
.link {
  color: var(--primary-color);
}
.link:enabled:hover {
  text-decoration: underline;
}
.link:disabled {
  color: var(--text-color-secondary);
}
.shortcut {
  padding: 6px;
}
.source {
  width: 100%;
  padding: 6px 4px;
  font-weight: 600;
  border-radius: 4px;
}
.closed {
  transform: rotate(-90deg);
}
.tool-grid,
.methods-submenu {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  align-items: start;
  gap: 2px 10px;
}
.tool-group.is-expanded {
  grid-column: 1/-1;
  background: color-mix(in srgb, var(--primary-color) 5%, transparent);
  border-radius: 6px;
}
.mini-tool-item,
.method-subitem {
  padding: 3px 6px;
  border-radius: 5px;
}
.tool-main {
  flex: 1;
  text-align: left;
  min-height: 26px;
}
.tool-icon {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--text-color-secondary);
}
.tool-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.methods-count {
  color: var(--text-color-secondary);
  font-size: 11px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.icon-toggle--auto.active {
  color: var(--el-color-warning);
}
.icon-toggle--power.active {
  color: var(--el-color-success);
}
.process-actions {
  grid-column: 1/-1;
}
.methods-submenu {
  padding: 6px 10px;
}
.empty-hint {
  text-align: center;
  padding: 16px;
  color: var(--text-color-secondary);
}
</style>
