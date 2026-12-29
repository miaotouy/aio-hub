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
import { computed, ref, onMounted, watch } from "vue";
import { useElementSize } from "@vueuse/core";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useVcpStore } from "@/tools/vcp-connector/stores/vcpConnectorStore";
import { supportsVisualToolPreview } from "@/shared/chat/channel-tool-handling";
import {
  createNativeDirectoryPreview,
  nativePreviewSupport,
  usePreviewSkills,
} from "../toolPreview";
import { chatRuntimeAvailability } from "../../../utils/compactionAvailability";

import {
  LOAD_TOOLS,
  nativeBatchTools,
  ORCHESTRATE,
  PATCH,
} from "@/shared/tool-calling/native-directory";
import {
  COMPACTION_METHOD,
  READ_HISTORY,
  SEARCH_HISTORY,
} from "@/shared/tool-calling/chat-runtime";
import {
  projectSearch,
  SEARCH_FUNCTION,
} from "@/shared/tool-calling/semantic-search";
import type { AgentEditorLocation } from "@/presentation/agent-editor";
import {
  CopyDocument,
  Files,
  Search,
  QuestionFilled,
} from "@element-plus/icons-vue";
import { useToolCalling } from "@/tools/tool-calling/composables/useToolCalling";
import ToolCallingHelpDialog from "@/tools/llm-chat/components/common/ToolCallingHelpDialog.vue";
import {
  toolSource,
  useToolSearch,
} from "@/tools/tool-calling/composables/useToolSearch";
import { canShowDelegates } from "@/shared/tool-calling/native-parameters";
import { useAgentStore } from "../../../stores/agentStore";
import { useAgentToolConfig } from "../useAgentToolConfig";
import { useAgentEditorNavigation } from "../navigation";
import type { ChatToolFormatMode } from "@/shared/chat/tool-delivery";
import { customMessage } from "@/utils/customMessage";
import { writeText, readText } from "@/platform/native/clipboard";
import ToolCallingItem, { type ToolOverrideDraft } from "./ToolCallingItem.vue";
import { retiredAgentToolName } from "@/shared/runtime/retired-agent-tools";
import { toolCatalog } from "@/services/tool-catalog";
import { toolPresentationRegistry } from "@/presentation/tools";

const props = defineProps<{ targetToolId?: string }>();
const { editForm, ensureConfig } = useAgentToolConfig();
const { activeSection, navigateTo } = useAgentEditorNavigation();

const selectedToolDeliveryMode = computed<ChatToolFormatMode>(
  () => editForm.toolCallConfig?.formatMode ?? "text"
);

// 工具发现逻辑
const { getDiscoveredMethods } = useToolCalling();
const agentStore = useAgentStore();
const discoveredTools = computed(() =>
  getDiscoveredMethods().map((tool) => {
    if (tool.toolId !== "sub-agent") return tool;
    const config = editForm.toolCallConfig;
    if (!canShowDelegates(config)) return tool;
    const nativeDelegates = agentStore.agents
      .filter((a) => a.subAgentConfig?.enabled)
      .map((a) => ({
        id: a.id,
        name: a.displayName || a.name,
        description: a.description || "",
      }));
    return { ...tool, nativeDelegates };
  })
);
const catalogError = toolCatalog.error;
const refreshingCatalog = ref(false);
const unavailableBindings = computed(() => {
  if (catalogError.value || !toolCatalog.isReady()) return [];
  const config = editForm?.toolCallConfig;
  return Object.entries(config?.toolToggles ?? {}).flatMap(([id, enabled]) => {
    const descriptor = toolCatalog.get(id);
    if (
      descriptor?.enabled &&
      descriptor.methods.some((method) => method.agentCallable)
    )
      return [];
    if (enabled !== true || (!descriptor && retiredAgentToolName(id)))
      return [];
    return [
      {
        id,
        name:
          descriptor?.name ??
          toolPresentationRegistry.get(id)?.toolConfig?.name ??
          id,
        status: descriptor ? "当前不可用" : "待接入或未加载",
      },
    ];
  });
});
async function refreshCatalog() {
  refreshingCatalog.value = true;
  try {
    await toolCatalog.refresh();
  } catch {
    /* Inline retry remains visible. */
  } finally {
    refreshingCatalog.value = false;
  }
}
function disableUnavailableBinding(id: string) {
  ensureConfig();
  editForm.toolCallConfig.toolToggles[id] = false;
}
onMounted(refreshCatalog);

const featureSource = "功能联动";
const searchQuery = ref("");
const { filteredTools } = useToolSearch(discoveredTools, searchQuery);
const sourceFilter = ref("全部");
const sources = computed(() => {
  const counts = new Map([
    ["全部", filteredTools.value.length + filteredFeatures.value.length],
  ]);
  for (const tool of discoveredTools.value) counts.set(toolSource(tool), 0);
  for (const tool of filteredTools.value) {
    const name = toolSource(tool);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  if (features.value.length)
    counts.set(featureSource, filteredFeatures.value.length);
  return counts;
});
const selectedSource = computed(() =>
  sources.value.has(sourceFilter.value) ? sourceFilter.value : "全部"
);
const visibleTools = computed(() =>
  selectedSource.value === "全部"
    ? filteredTools.value
    : filteredTools.value.filter(
        (tool) => toolSource(tool) === selectedSource.value
      )
);
const visibleFeatures = computed(() =>
  ["全部", featureSource].includes(selectedSource.value)
    ? filteredFeatures.value
    : []
);

const selectedToolId = ref<string>();
const activeToolId = computed(() =>
  visibleTools.value.some((tool) => tool.toolId === selectedToolId.value)
    ? selectedToolId.value
    : undefined
);
const overrideDrafts = ref<Record<string, ToolOverrideDraft | undefined>>({});
const section = ref<HTMLElement>();
const list = ref<HTMLElement>();
const detailPane = ref<HTMLElement>();
const { width } = useElementSize(section);
const split = ref(false);
watch(
  width,
  (size) => {
    if (size > 0) split.value = size >= 720;
  },
  { immediate: true }
);

const pendingTarget = ref<string>();

const { profiles } = useLlmProfiles();
const vcp = useVcpStore();
const currentProfile = computed(() =>
  profiles.value.find((item) => item.id === editForm.profileId)
);
const allowVisualPreview = computed(() =>
  supportsVisualToolPreview(
    currentProfile.value,
    editForm.modelId,
    vcp.config.wsUrl
  )
);
const boundSkills = usePreviewSkills(
  () => editForm.toolCallConfig,
  () => activeSection.value === "abilities.tools",
  () =>
    customMessage.warning(
      "读取技能目录失败，请重新打开「工具与方法」刷新预览。"
    )
);

const features = computed(() => {
  const config = editForm.toolCallConfig;
  const profile = currentProfile.value;
  const wsUrl = vcp.config.wsUrl;
  const rows: {
    toolId: string;
    toolName: string;
    toolDescription: string;
    functions: string;
    methods: never[];
    from: string;
    action: string;
    setting: AgentEditorLocation;
  }[] = [];
  if (
    !config.enabled ||
    !profile ||
    !boundSkills.value ||
    toolCatalog.error.value ||
    !toolCatalog.isReady()
  )
    return rows;
  const { primary, deferred, tools } = createNativeDirectoryPreview(
    discoveredTools.value,
    editForm,
    allowVisualPreview.value,
    boundSkills.value
  );
  if (
    !chatRuntimeAvailability(editForm, profiles.value, wsUrl, tools.length > 0)
      .available
  )
    return rows;

  function feature(
    toolId: string,
    toolName: string,
    from: string,
    action: string,
    setting: AgentEditorLocation,
    keywords = ""
  ) {
    rows.push({
      toolId,
      toolName,
      from,
      action,
      setting,
      methods: [],
      toolDescription: [featureSource, from, keywords].join(" "),
      functions:
        toolId === SEARCH_HISTORY ? toolId + " · " + READ_HISTORY : toolId,
    });
  }
  if (editForm.parameters?.contextCompression?.enabled)
    feature(COMPACTION_METHOD, "整理上下文", "上下文压缩", "压缩设置", {
      sectionId: "model.context",
      settingId: "parameters.contextCompression",
    });
  if (config.branchHistory)
    feature(
      SEARCH_HISTORY,
      "当前分支原文回读",
      "投递与编排 · 对话历史",
      "回读设置",
      { sectionId: "abilities.delivery", settingId: "delivery.branchHistory" },
      READ_HISTORY + " 历史消息 查找原话 聊天记录 会话原文"
    );
  if (
    selectedToolDeliveryMode.value === "text" ||
    "warning" in nativePreviewSupport(profile, editForm.modelId, wsUrl)
  )
    return rows;

  const batch = (available: typeof primary) =>
    nativeBatchTools(available, config).flatMap((tool) =>
      tool.methods.map((m) => m.name)
    );
  const initial = batch(primary);
  const all = deferred.size
    ? batch([...primary, ...Array.from(deferred.values()).flat()])
    : initial;
  const availability = (name: string) =>
    initial.includes(name) ? "首轮可用" : "按需加载后可用";
  if (all.includes(ORCHESTRATE))
    feature(
      ORCHESTRATE,
      "JS 工具编排",
      "投递与编排 · " + availability(ORCHESTRATE),
      "编排设置",
      {
        sectionId: "abilities.delivery",
        settingId: "execution.nativeOrchestration",
      }
    );
  const firstDeferred = deferred.values().next().value?.[0];
  if (firstDeferred)
    feature(
      LOAD_TOOLS,
      "按需加载",
      "方法投递 · " + deferred.size + " 个工具组",
      "查看按需方法",
      {
        sectionId: "abilities.tools",
        settingId: "tool." + firstDeferred.toolId,
      },
      "加载工具"
    );
  if (all.includes(PATCH))
    feature(
      PATCH,
      "多文件补丁",
      "局部替换文本 · " + availability(PATCH),
      "文件操作设置",
      { sectionId: "abilities.tools", settingId: "tool.aio-file-operator" },
      "apply_diff"
    );
  const { targets } = projectSearch(primary, config, editForm.knowledgeAccess);
  if (targets.size)
    feature(
      SEARCH_FUNCTION,
      "合并搜索",
      "搜索来源 · " + [...targets.keys()].join("、"),
      "合并搜索设置",
      {
        sectionId: "abilities.delivery",
        settingId: "execution.semanticSearch",
      },
      "semanticSearch"
    );
  return rows;
});
const { filteredTools: featureMatches } = useToolSearch(features, searchQuery);
const filteredFeatures = computed(() => {
  const matching = new Set(featureMatches.value.map((tool) => tool.toolId));
  return features.value.filter((feature) => matching.has(feature.toolId));
});

watch(
  () => props.targetToolId,
  (toolId) => {
    pendingTarget.value = toolId;
    if (!toolId) return;
    searchQuery.value = "";
    sourceFilter.value = "全部";
    selectedToolId.value = toolId;
  },
  { immediate: true }
);
watch(
  [pendingTarget, activeToolId, activeSection, list],
  ([pending, selected, page]) => {
    if (!pending || selected !== pending || page !== "abilities.tools") return;
    const row = Array.from(
      list.value?.querySelectorAll<HTMLButtonElement>("[data-tool-id]") ?? []
    ).find((element) => element.dataset.toolId === pending);
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: "nearest" });
    pendingTarget.value = undefined;
  },
  { flush: "post" }
);
watch(activeToolId, () => {
  if (detailPane.value) detailPane.value.scrollTop = 0;
});

function openFeatureSettings(location: AgentEditorLocation) {
  if (location.sectionId === "abilities.tools") {
    searchQuery.value = "";
    sourceFilter.value = "全部";
  }
  navigateTo(location);
}

const showHelpDialog = ref(false);
function selectTool(toolId: string) {
  pendingTarget.value = undefined;
  selectedToolId.value =
    !split.value && toolId === activeToolId.value ? undefined : toolId;
}

// 复制所有工具配置
const copyAllToolSettings = async () => {
  ensureConfig();
  try {
    await writeText(
      JSON.stringify(editForm.toolCallConfig.toolSettings, null, 2)
    );
    customMessage.success("所有工具配置已复制");
  } catch (e) {
    customMessage.error("复制失败");
  }
};

// 粘贴所有工具配置
const pasteAllToolSettings = async () => {
  try {
    const text = await readText();
    if (!text) return;
    const settings = JSON.parse(text);
    if (typeof settings !== "object") throw new Error("无效的配置格式");

    ensureConfig();
    editForm.toolCallConfig.toolSettings = settings;
    customMessage.success("所有工具配置已同步");
  } catch (e) {
    customMessage.error("粘贴失败：无效的 JSON 格式");
  }
};
</script>

<template>
  <div
    ref="section"
    class="agent-section"
    :class="{ 'agent-section--split': split }"
  >
    <div class="section-group" data-setting-id="toolCalling">
      <header class="section-header">
        <h2>工具与方法</h2>
        <div class="header-actions">
          <div
            class="tool-calling-switch"
            data-setting-id="toolCalling.enabled"
          >
            <el-switch
              v-model="editForm.toolCallConfig.enabled"
              active-text="AIO 工具调用"
              aria-label="启用 AIO 工具调用"
              @change="ensureConfig"
            />
          </div>
          <el-button
            link
            type="primary"
            @click="navigateTo({ sectionId: 'abilities.delivery' })"
            >投递与编排</el-button
          >
          <el-button
            link
            type="primary"
            @click="navigateTo({ sectionId: 'abilities.execution' })"
            >审批与限制</el-button
          >
          <el-button
            link
            :icon="QuestionFilled"
            aria-label="工具调用帮助"
            @click="showHelpDialog = true"
          />
        </div>
      </header>

      <!-- 工具发现列表 -->
      <div class="discovered-tools-box">
        <div class="box-header">
          <div class="box-title-group">
            <el-input
              v-model="searchQuery"
              aria-label="搜索工具或方法"
              placeholder="搜索工具、ID、方法、设置或描述"
              size="small"
              clearable
              :prefix-icon="Search"
            />

            <div class="header-actions">
              <el-tooltip
                content="复制所有工具配置"
                placement="top"
                :show-after="500"
              >
                <el-button
                  link
                  :icon="CopyDocument"
                  aria-label="复制所有工具配置"
                  @click="copyAllToolSettings"
                />
              </el-tooltip>
              <el-tooltip
                content="粘贴所有工具配置"
                placement="top"
                :show-after="500"
              >
                <el-button
                  link
                  :icon="Files"
                  aria-label="粘贴所有工具配置"
                  @click="pasteAllToolSettings"
                />
              </el-tooltip>
            </div>
          </div>
        </div>

        <div class="tool-sources">
          <div role="group" aria-label="按来源筛选工具" class="source-options">
            <el-button
              v-for="[name, count] in sources"
              :key="name"
              size="small"
              text
              :type="selectedSource === name ? 'primary' : 'default'"
              :bg="selectedSource === name"
              :aria-pressed="selectedSource === name"
              @click="sourceFilter = name"
              >{{ name }} {{ count }}</el-button
            >
          </div>
          <details class="tool-defaults">
            <summary>工具默认值</summary>
            <div class="box-actions">
              <el-switch
                v-model="editForm.toolCallConfig.defaultToolEnabled"
                size="small"
                active-text="默认启用"
              />
              <el-switch
                v-model="editForm.toolCallConfig.defaultAutoApprove"
                size="small"
                active-text="默认自动批准"
              />
            </div>
            <span class="form-hint">尚未单独设置的工具会跟随这里的设置。</span>
          </details>
        </div>

        <div v-if="catalogError" class="catalog-notice" role="alert">
          <span>工具连接失败：{{ catalogError }}</span>
          <el-button
            size="small"
            :loading="refreshingCatalog"
            @click="refreshCatalog"
            >重试</el-button
          >
        </div>
        <div
          v-else-if="unavailableBindings.length"
          class="catalog-notice catalog-notice--bindings"
          role="status"
        >
          <div
            v-for="tool in unavailableBindings"
            :key="tool.id"
            class="alert-actions"
          >
            <span>{{ tool.name }} · {{ tool.status }}</span>
            <el-button size="small" @click="disableUnavailableBinding(tool.id)">
              停用绑定
            </el-button>
          </div>
        </div>

        <div
          class="tool-workspace"
          :class="{
            'tool-workspace--only-features': selectedSource === featureSource,
          }"
        >
          <div ref="list" class="tools-list" aria-label="可用工具">
            <div
              v-if="!visibleTools.length && !visibleFeatures.length"
              class="empty-tools"
            >
              <el-empty
                :image-size="40"
                :description="
                  searchQuery ? '未找到匹配结果' : '未发现可调用的工具方法'
                "
              />
            </div>
            <ToolCallingItem
              v-for="tool in visibleTools"
              :key="tool.toolId"
              v-model:draft="overrideDrafts[tool.toolId]"
              :tool="tool"
              :catalog="discoveredTools"
              :allow-visual-preview="allowVisualPreview"
              :bound-skills="boundSkills"
              :delivery-mode="selectedToolDeliveryMode"
              :expanded="activeToolId === tool.toolId"
              :split="split"
              :detail-target="detailPane"
              @toggle-expand="selectTool(tool.toolId)"
            />
            <section
              v-if="visibleFeatures.length"
              class="tool-features"
              aria-label="功能联动"
            >
              <h3>功能联动</h3>
              <ul>
                <li v-for="feature in visibleFeatures" :key="feature.toolId">
                  <div class="feature-heading">
                    <strong>{{ feature.toolName }}</strong>
                    <code>{{ feature.functions }}</code>
                    <el-button
                      link
                      type="primary"
                      @click="openFeatureSettings(feature.setting)"
                    >
                      {{ feature.action }}
                    </el-button>
                  </div>
                  <p>{{ feature.from }}</p>
                </li>
              </ul>
            </section>
          </div>
          <aside
            v-show="split && selectedSource !== featureSource"
            ref="detailPane"
            class="tool-detail"
            aria-label="工具详情"
          >
            <p v-if="!activeToolId" class="tool-detail-placeholder">
              选择工具以查看方法和配置。
            </p>
          </aside>
        </div>
      </div>
    </div>

    <!-- 说明弹窗 -->
    <ToolCallingHelpDialog v-model="showHelpDialog" />
  </div>
</template>

<style scoped>
.agent-section--split,
.agent-section--split .section-group {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.agent-section--split {
  height: 100%;
}
.agent-section--split .section-group {
  flex: 1;
}
.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 12px;
}
.section-header h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
.tool-calling-switch {
  margin-right: 6px;
}
.form-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  line-height: 1.6;
}
.alert-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.discovered-tools-box {
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
}
.agent-section--split .discovered-tools-box {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.box-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
}

.box-title-group {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
}
.box-title-group .header-actions {
  flex-wrap: nowrap;
}
.header-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
}
.header-actions .el-button {
  margin: 0;
}

.tool-sources {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
}
.source-options,
.box-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.source-options .el-button {
  margin: 0;
}
.tool-defaults[open] {
  flex-basis: 100%;
}
.tool-defaults {
  font-size: 12px;
}
.tool-defaults summary {
  cursor: pointer;
  color: var(--text-color-secondary);
}
.tool-defaults summary:hover {
  color: var(--el-color-primary);
}
.box-actions {
  gap: 16px;
  margin: 6px 0;
}

.agent-section--split .tool-workspace {
  display: grid;
  flex: 1;
  grid-template-columns: minmax(260px, 2fr) minmax(0, 3fr);
  min-height: 0;
}
.agent-section--split .tool-workspace--only-features {
  grid-template-columns: minmax(0, 1fr);
}
.agent-section--split .tools-list,
.tool-detail {
  min-width: 0;
  overflow: auto;
}
.tool-detail {
  border-left: var(--border-width) solid var(--border-color);
}
.tool-detail-placeholder {
  margin: 0;
  padding: 16px;
  color: var(--el-text-color-secondary);
}

.catalog-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  color: var(--el-text-color-regular);
  background: color-mix(in srgb, var(--el-color-warning) 12%, transparent);
  border-bottom: var(--border-width) solid var(--border-color);
  font-size: 12px;
}
.catalog-notice--bindings {
  display: grid;
  gap: 6px;
}
.catalog-notice .alert-actions {
  flex-shrink: 0;
}

.empty-tools {
  padding: 32px;
  display: flex;
  justify-content: center;
}
.tool-features h3 {
  margin: 0;
  padding: 8px 12px;
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  font-size: 13px;
  font-weight: 600;
}
.tools-list:has(.tool-item-wrapper) .tool-features {
  border-top: var(--border-width) solid var(--border-color);
}
.tool-features ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.tool-features li {
  padding: 8px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
}
.feature-heading {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 13px;
}
.feature-heading .el-button {
  margin-left: auto;
}
.tool-features code {
  overflow-wrap: anywhere;
  font-size: 12px;
  color: var(--text-color-secondary);
  background: transparent;
  padding: 0;
}
.tool-features p {
  margin: 4px 0 0;
  color: var(--text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}
</style>
