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
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useVcpStore } from "@/tools/vcp-connector/stores/vcpConnectorStore";
import { supportsVisualToolPreview } from "@/shared/chat/channel-tool-handling";
import { invokeSkill } from "@/services/backend-skills-client";
import { skillBinding } from "@/shared/skills/agent-access";
import {
  SKILL_AGENT_TOOL_ID,
  type SkillCatalogEntry,
} from "@/shared/runtime/skills";
import {
  CopyDocument,
  Files,
  InfoFilled,
  Search,
  QuestionFilled,
} from "@element-plus/icons-vue";
import { useToolCalling } from "@/tools/tool-calling/composables/useToolCalling";
import ToolCallingHelpDialog from "@/tools/llm-chat/components/common/ToolCallingHelpDialog.vue";
import {
  toolSource,
  useToolSearch,
} from "@/tools/tool-calling/composables/useToolSearch";
import {
  hasToolInstructions,
  hasToolSourceSlot,
  ownsPresetSource,
  PRESET_SOURCE_ANCHORS,
} from "@/shared/chat/anchors";
import { someEnabledPresetText } from "@/shared/chat/preset-content";
import { canShowDelegates } from "@/shared/tool-calling/native-parameters";
import { useAgentStore } from "../../../stores/agentStore";
import { useAgentToolConfig } from "../useAgentToolConfig";
import { useAgentEditorNavigation } from "../navigation";
import type { ChatToolFormatMode } from "@/shared/chat/tool-delivery";
import { customMessage } from "@/utils/customMessage";
import { writeText, readText } from "@/platform/native/clipboard";
import ToolCallingItem from "./ToolCallingItem.vue";
import { retiredAgentToolName } from "@/shared/runtime/retired-agent-tools";
import { toolCatalog } from "@/services/tool-catalog";
import { toolPresentationRegistry } from "@/presentation/tools";

// 宏示例常量（避免格式化工具添加空格）
const toolPromptMacro = "{{tool_prompt}}";
const toolsParamMacro = "{{tools::id}}";

const { editForm, ensureConfig } = useAgentToolConfig();
const { navigateTo } = useAgentEditorNavigation();

const selectedToolDeliveryMode = computed<ChatToolFormatMode>(
  () => editForm.toolCallConfig?.formatMode ?? "text"
);

const canUseTextToolPrompt = computed(
  () => selectedToolDeliveryMode.value !== "native"
);

// 宏检查
const isToolsMacroMissing = computed(() => {
  if (!editForm.toolCallConfig?.enabled || !canUseTextToolPrompt.value)
    return false;
  return !someEnabledPresetText(
    editForm.presetMessages ?? [],
    editForm.presetGroups ?? [],
    hasToolInstructions
  );
});
const canInjectToolPrompt = computed(
  () =>
    !ownsPresetSource(editForm, PRESET_SOURCE_ANCHORS.TOOL) &&
    !someEnabledPresetText(
      editForm.presetMessages ?? [],
      editForm.presetGroups ?? [],
      (text) => hasToolSourceSlot(text, true)
    )
);

const switchToPersonality = () =>
  navigateTo({ sectionId: "character.prompts", settingId: "presetMessages" });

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

const searchQuery = ref("");
const { filteredTools } = useToolSearch(discoveredTools, searchQuery);
const sourceFilter = ref("全部");
const sources = computed(() => {
  const counts = new Map([["全部", filteredTools.value.length]]);
  for (const tool of discoveredTools.value) counts.set(toolSource(tool), 0);
  for (const tool of filteredTools.value) {
    const name = toolSource(tool);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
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

// 展开配置的工具ID
const expandedToolId = ref<string | null>(null);
const { profiles } = useLlmProfiles();
const vcp = useVcpStore();
const allowVisualPreview = computed(() =>
  supportsVisualToolPreview(
    profiles.value.find((item) => item.id === editForm.profileId),
    editForm.modelId,
    vcp.config.wsUrl
  )
);
const skillCatalog = ref<SkillCatalogEntry[]>();
const boundSkills = computed(() =>
  (skillCatalog.value ?? []).filter((skill) =>
    skillBinding(editForm.toolCallConfig?.skillAccess, skill.name)
  )
);
watch(
  () => {
    const config = editForm.toolCallConfig;
    return (
      !!expandedToolId.value &&
      !!config?.enabled &&
      (config.toolToggles?.[SKILL_AGENT_TOOL_ID] ??
        config.defaultToolEnabled) &&
      Object.keys(config.skillAccess?.bindings ?? {}).some((name) =>
        skillBinding(config.skillAccess, name)
      )
    );
  },
  async (needed) => {
    if (!needed || skillCatalog.value) return;
    try {
      skillCatalog.value = await invokeSkill<SkillCatalogEntry[]>(
        "get_skill_agent_catalog"
      );
    } catch {
      customMessage.warning("读取技能目录失败，请重新展开工具刷新预览。");
    }
  }
);
const advancedTools = ref(false);
const showHelpDialog = ref(false);
// 切换配置展开状态
const toggleToolSettings = (toolId: string) => {
  if (expandedToolId.value === toolId) {
    expandedToolId.value = null;
  } else {
    expandedToolId.value = toolId;
    ensureConfig();
  }
};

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
  <div class="agent-section">
    <div class="section-group" data-setting-id="toolCalling">
      <div class="section-header">
        <div
          class="section-group-title"
          style="display: flex; align-items: center; gap: 6px"
        >
          <span>AIO 工具调用</span>
          <el-button
            link
            :icon="QuestionFilled"
            style="
              font-size: 16px;
              color: var(--el-text-color-secondary);
              padding: 0;
            "
            @click="showHelpDialog = true"
          />
        </div>
        <div class="header-actions">
          <el-button
            link
            type="primary"
            @click="navigateTo({ sectionId: 'abilities.execution' })"
            >执行设置</el-button
          >
          <el-switch
            aria-label="启用 AIO 工具调用"
            v-model="editForm.toolCallConfig.enabled"
            @change="ensureConfig"
          />
        </div>
      </div>

      <div v-if="!editForm.toolCallConfig.enabled" class="form-hint">
        工具调用已关闭，仍可预配方法和放行规则。
      </div>
      <div v-if="canUseTextToolPrompt" class="form-hint">
        使用文本投递时，可在提示词与开场中通过
        <code>{{ toolPromptMacro }}</code>
        加入工具定义和调用说明，或通过
        <code>{{ toolsParamMacro }}</code>
        指定工具。
      </div>

      <!-- 宏缺失警告 -->
      <transition name="el-zoom-in-top">
        <div
          v-if="
            isToolsMacroMissing &&
            (!canInjectToolPrompt ||
              !editForm.toolCallConfig.autoInjectIfMacroMissing)
          "
          class="macro-warning-alert"
        >
          <el-alert type="warning" :closable="false" show-icon>
            <template #title>
              <div class="alert-title-content">
                <span>VCP 文本缺少工具调用说明</span>
                <div class="alert-actions">
                  <el-button
                    v-if="canInjectToolPrompt"
                    type="primary"
                    size="small"
                    @click="
                      editForm.toolCallConfig.autoInjectIfMacroMissing = true
                    "
                  >
                    立即开启保底注入
                  </el-button>
                  <el-button
                    link
                    type="primary"
                    size="small"
                    @click="switchToPersonality"
                  >
                    前往编辑提示词
                  </el-button>
                </div>
              </div>
            </template>
            <template #default>
              <span v-if="canInjectToolPrompt"
                >开启保底注入后，使用文本投递时会自动补齐工具说明。</span
              >
              <span v-else
                >预设自行管理工具提示，请在启用的提示词中加入
                <code>{{ toolPromptMacro }}</code
                >。</span
              >
            </template>
          </el-alert>
        </div>
      </transition>

      <div class="tool-config-grid">
        <el-form-item v-if="canUseTextToolPrompt" label="角色转换">
          <template #label>
            <el-tooltip
              content="开启后，工具执行结果将以“用户”身份发送给模型。适用于不支持工具角色的纯文本协议（如 VCP）。"
              placement="top"
              :show-after="300"
            >
              <div style="display: flex; align-items: center; gap: 4px">
                <span>角色转换</span>
                <el-icon :size="14"><InfoFilled /></el-icon>
              </div>
            </el-tooltip>
          </template>
          <el-switch v-model="editForm.toolCallConfig.convertToolRoleToUser" />
        </el-form-item>

        <el-form-item v-if="canUseTextToolPrompt" label="保底注入">
          <template #label>
            <el-tooltip
              content="使用文本投递时，若预设没有工具宏，自动在对话历史前加入工具提示。"
              placement="top"
              :show-after="300"
            >
              <div style="display: flex; align-items: center; gap: 4px">
                <span>保底注入</span>
                <el-icon :size="14"><InfoFilled /></el-icon>
              </div>
            </el-tooltip>
          </template>
          <el-switch
            v-model="editForm.toolCallConfig.autoInjectIfMacroMissing"
          />
        </el-form-item>
      </div>

      <!-- 工具发现列表 -->
      <div class="discovered-tools-box">
        <div class="box-header">
          <div class="box-title-group">
            <span class="box-title">可用工具列表</span>
            <div class="header-actions">
              <el-tooltip
                content="复制所有工具配置"
                placement="top"
                :show-after="500"
              >
                <el-button
                  link
                  :icon="CopyDocument"
                  @click="copyAllToolSettings"
                />
              </el-tooltip>
              <el-tooltip
                content="粘贴所有工具配置"
                placement="top"
                :show-after="500"
              >
                <el-button link :icon="Files" @click="pasteAllToolSettings" />
              </el-tooltip>
            </div>
          </div>
        </div>

        <!-- 搜索栏独立出来 -->
        <div class="box-search-bar">
          <el-input
            v-model="searchQuery"
            placeholder="搜索工具名称、ID、方法或描述..."
            size="small"
            clearable
            :prefix-icon="Search"
          />
          <el-button
            size="small"
            :aria-pressed="advancedTools"
            @click="advancedTools = !advancedTools"
          >
            {{ advancedTools ? "收起高级选项" : "高级选项" }}
          </el-button>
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
            <summary>新增工具默认设置</summary>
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
            <span class="form-hint"
              >适用于全部来源。已有工具中尚未单独设置的开关也会跟随这里的设置。</span
            >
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

        <div v-if="visibleTools.length === 0" class="empty-tools">
          <el-empty
            :image-size="40"
            :description="
              searchQuery ? '未找到匹配结果' : '未发现可调用的工具方法'
            "
          />
        </div>

        <div v-else class="tools-list">
          <ToolCallingItem
            v-for="tool in visibleTools"
            :key="tool.toolId"
            :tool="tool"
            :catalog="discoveredTools"
            :allow-visual-preview="allowVisualPreview"
            :bound-skills="boundSkills"
            :delivery-mode="selectedToolDeliveryMode"
            :advanced="advancedTools"
            :expanded="expandedToolId === tool.toolId"
            @toggle-expand="toggleToolSettings(tool.toolId)"
          />
        </div>
      </div>
    </div>

    <!-- 说明弹窗 -->
    <ToolCallingHelpDialog v-model="showHelpDialog" />
  </div>
</template>

<style scoped>
.section-group {
  margin-bottom: 24px;
}

.section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.section-group-title {
  font-size: 16px;
  font-weight: bold;
}

.form-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
  line-height: 1.6;
  margin-bottom: 12px;
}

.macro-warning-alert {
  margin-bottom: 16px;
}

.alert-title-content {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 12px;
}

.alert-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.tool-config-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 8px 24px;
  margin-bottom: 16px;
  padding: 16px;
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
}

.arbitration-external-row .form-hint {
  margin: 0;
  flex: 1;
}

.tool-config-grid :deep(.el-form-item) {
  margin-bottom: 8px;
  display: flex;
  align-items: center;
}

.tool-config-grid :deep(.el-form-item__label) {
  margin-bottom: 0;
  flex-shrink: 0;
}

.tool-config-grid :deep(.el-form-item__content) {
  margin-left: 0 !important;
  display: flex;
  align-items: center;
}

.discovered-tools-box {
  margin-top: 16px;
  background: var(--container-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
}

.box-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-bottom: var(--border-width) solid var(--border-color);
}

.box-title {
  font-size: 13px;
  font-weight: bold;
  color: var(--el-text-color-primary);
}

.box-title-group {
  display: flex;
  align-items: center;
  gap: 12px;
}

.box-search-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: var(--el-fill-color-lighter);
  border-bottom: var(--border-width) solid var(--border-color);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.tool-sources {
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
.tool-defaults {
  margin-top: 6px;
  font-size: 12px;
}
.tool-defaults summary {
  cursor: pointer;
  color: var(--text-secondary);
}
.tool-defaults summary:hover {
  color: var(--el-color-primary);
}
.box-actions {
  gap: 16px;
  margin: 6px 0;
}

.tools-list {
  overflow-y: auto;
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
</style>
