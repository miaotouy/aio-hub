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
import ToolDisplaySelect from "../components/ToolDisplaySelect.vue";
import {
  nativeRecordKind,
  type RecordDisplayMode,
  type ToolDisplayPreferences,
} from "@/shared/chat/tool-display";
import {
  MEDIA_AGENT_TOOL_ID,
  MEDIA_AGENT_IMAGE_RETURN_SETTING,
  requiresExplicitMediaMethod,
} from "@/shared/runtime/media-generation";
import {
  requiresExplicitSkillScript,
  usesSkillPageApproval,
} from "@/shared/skills/agent-access";
import { needsExplicitProcessBinding } from "@/shared/runtime/process-settings";
import NativeToolDeclarations from "@/tools/tool-calling/components/NativeToolDeclarations.vue";
import {
  applyToolMethodOverride,
  createNativeToolDeclaration,
  isNativeToolMethod,
  nativeFunctionName,
  nativeMethodSource,
  type NativeToolDeclaration,
  type NativeToolMethodSource,
} from "@/shared/tool-calling/native-declarations";
import {
  projectSearch,
  searchDeclaration,
  searchSource,
} from "@/shared/tool-calling/semantic-search";
import type { ToolDefinitionInput } from "@/shared/tool-calling/protocol";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { resolveNativeToolAdapter } from "@/shared/chat/native-tool-adapter";
import type { ChatToolFormatMode } from "@/shared/chat/tool-delivery";
import ProcessPermissionsButton from "@/tools/tool-calling/components/process/ProcessPermissionsButton.vue";
import { computed, ref, markRaw, inject, watch } from "vue";
import { ArrowDown, CopyDocument, Edit, Files } from "@element-plus/icons-vue";
import { Cpu, Power, Zap } from "lucide-vue-next";
import { useToolsStore } from "@/stores/tools";
import { toolPresentationRegistry } from "@/presentation/tools";
import { VcpToolCallingProtocol } from "@/tools/tool-calling/core/protocols/vcp-protocol";
import ToolSettingsEditor from "@/components/common/ToolSettingsEditor.vue";
import { toolCatalog } from "@/services/tool-catalog";
import { backendToolsClient } from "@/services/backend-tools-client";
import type { ToolArguments } from "@/shared/runtime/tools";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import { customMessage } from "@/utils/customMessage";
import { writeText, readText } from "@/platform/native/clipboard";

const props = defineProps<{
  tool: any;
  catalog?: ToolDefinitionInput[];
  deliveryMode: ChatToolFormatMode;
  expanded: boolean;
  advanced: boolean;
}>();

const emit = defineEmits<{
  (e: "toggle-expand"): void;
}>();

const savedAgent = inject<{ id: string } | undefined>(
  "agent-instance",
  undefined
);
const editForm = inject<any>("agent-edit-form");
const toolsStore = useToolsStore();

const display = computed<ToolDisplayPreferences>(
  () => editForm.toolDisplay ?? {}
);
const toolDisplay = computed(() => display.value.tools?.[props.tool.toolId]);
const hasRecordMethods = computed(() =>
  props.tool.methods.some((method: { name: string }) =>
    nativeRecordKind(props.tool.toolId, method.name)
  )
);

function setDisplayMode(
  mode: RecordDisplayMode | "summary" | undefined,
  method?: string
) {
  if (mode === "summary") return;
  const toolId = props.tool.toolId;
  const tools = { ...display.value.tools };
  const entry = { ...toolDisplay.value };
  if (method === undefined) {
    if (mode) entry.mode = mode;
    else delete entry.mode;
  } else {
    const methods = { ...entry.methods };
    if (mode) methods[method] = mode;
    else delete methods[method];
    if (Object.keys(methods).length) entry.methods = methods;
    else delete entry.methods;
  }
  if (Object.keys(entry).length) tools[toolId] = entry;
  else delete tools[toolId];
  const preferences: ToolDisplayPreferences = { ...display.value, tools };
  if (!Object.keys(tools).length) delete preferences.tools;
  editForm.toolDisplay = preferences;
}

// 覆盖相关逻辑
const editingOverrideId = ref<string | null>(null);
const overrideForm = ref({
  enabled: false,
  displayName: "",
  description: "",
  example: "",
});

const ensureConfig = () => {
  if (!editForm.toolCallConfig) {
    // 这里依赖父组件初始化，但为了健壮性还是做下检查
    return;
  }
  if (!editForm.toolCallConfig.toolToggles)
    editForm.toolCallConfig.toolToggles = {};
  if (!editForm.toolCallConfig.autoApproveTools)
    editForm.toolCallConfig.autoApproveTools = {};
  if (!editForm.toolCallConfig.toolSettings)
    editForm.toolCallConfig.toolSettings = {};
  if (!editForm.toolCallConfig.methodToggles)
    editForm.toolCallConfig.methodToggles = {};
  if (!editForm.toolCallConfig.autoApproveMethods)
    editForm.toolCallConfig.autoApproveMethods = {};
  if (!editForm.toolCallConfig.overrides)
    editForm.toolCallConfig.overrides = {};
};

const getOverride = (id: string) => {
  return editForm.toolCallConfig?.overrides?.[id] || {};
};

const startEditingOverride = (id: string, original: any) => {
  if (editingOverrideId.value === id && props.expanded) {
    editingOverrideId.value = null;
    return;
  }

  if (!props.expanded) {
    emit("toggle-expand");
  }

  editingOverrideId.value = id;
  const existing = getOverride(id);

  const originalDisplayName =
    original.displayName || original.toolName || original.name || "";
  const originalDescription =
    original.description || original.toolDescription || "";

  overrideForm.value = {
    enabled: existing.enabled ?? true,
    displayName: existing.displayName || originalDisplayName,
    description: existing.description || originalDescription,
    example: existing.example || original.example || "",
  };
};

const cancelOverride = () => {
  editingOverrideId.value = null;
};

const saveOverride = () => {
  if (!editingOverrideId.value) return;
  ensureConfig();
  editForm.toolCallConfig.overrides[editingOverrideId.value] = {
    ...overrideForm.value,
  };
  customMessage.success("覆盖配置已保存");
  editingOverrideId.value = null;
};

const removeOverride = (id: string) => {
  if (editForm.toolCallConfig.overrides?.[id]) {
    delete editForm.toolCallConfig.overrides[id];
    customMessage.info("已移除覆盖配置");
  }
};

// 工具开关逻辑
const isToolEnabled = computed(() => {
  if (!editForm.toolCallConfig) return false;
  return (
    editForm.toolCallConfig.toolToggles?.[props.tool.toolId] ??
    editForm.toolCallConfig.defaultToolEnabled
  );
});

const isAutoApproveEnabled = computed(() => {
  if (!editForm.toolCallConfig) return false;
  return (
    editForm.toolCallConfig.autoApproveTools?.[props.tool.toolId] ??
    (props.tool.toolId !== MEDIA_AGENT_TOOL_ID &&
      editForm.toolCallConfig.defaultAutoApprove)
  );
});

const toggleTool = () => {
  ensureConfig();
  const currentValue = isToolEnabled.value;
  editForm.toolCallConfig.toolToggles[props.tool.toolId] = !currentValue;
  if (
    !editForm.toolCallConfig.toolToggles[props.tool.toolId] &&
    props.expanded
  ) {
    emit("toggle-expand");
  }
};

const toggleAutoApprove = () => {
  ensureConfig();
  const currentValue = isAutoApproveEnabled.value;
  editForm.toolCallConfig.autoApproveTools[props.tool.toolId] = !currentValue;
};

// 方法开关逻辑
const methodLabel = (method: { name: string; displayName?: string }) =>
  method.displayName || method.name;
const isMethodEnabled = (methodName: string) => {
  const key = `${props.tool.toolId}_${methodName}`;
  return (
    editForm.toolCallConfig?.methodToggles?.[key] ??
    (!needsExplicitProcessBinding(props.tool.toolId, methodName) &&
      !requiresExplicitSkillScript(props.tool.toolId, methodName) &&
      !requiresExplicitMediaMethod(props.tool.toolId, methodName))
  );
};
const isMethodAutoApproveEnabled = (methodName: string) => {
  if (!editForm.toolCallConfig?.autoApproveMethods) return false;
  const key = `${props.tool.toolId}_${methodName}`;
  return editForm.toolCallConfig.autoApproveMethods[key] === true;
};

const setMethods = (names: string[], enabled: boolean) => {
  ensureConfig();
  for (const name of names)
    editForm.toolCallConfig.methodToggles[props.tool.toolId + "_" + name] =
      enabled;
};

const toggleMethodAutoApprove = (methodName: string) => {
  ensureConfig();
  const key = `${props.tool.toolId}_${methodName}`;
  const currentValue = isMethodAutoApproveEnabled(methodName);
  editForm.toolCallConfig.autoApproveMethods[key] = !currentValue;
};

// 统计
const enabledMethodsCount = computed(() => {
  const total = props.tool.methods.length;
  const enabled = props.tool.methods.filter((m: any) =>
    isMethodEnabled(m.name)
  ).length;
  return { enabled, total };
});

// 配置 Schema
const toolSettingsFields = computed(() => {
  if (props.tool.toolId === "process") return [];
  const fields = toolCatalog.get(props.tool.toolId)?.settingsFields ?? [];
  return props.tool.toolId === MEDIA_AGENT_TOOL_ID
    ? fields.filter((field) => field.name === MEDIA_AGENT_IMAGE_RETURN_SETTING)
    : fields;
});
const optionSettingsToolId = computed(() =>
  props.expanded && toolSettingsFields.value.some((field) => field.options)
    ? props.tool.toolId
    : undefined
);
const inheritedSettings = ref<ToolArguments>();
const inheritedSettingsError = ref(false);
watch(
  optionSettingsToolId,
  async (toolId, _, onCleanup) => {
    inheritedSettings.value = undefined;
    inheritedSettingsError.value = false;
    if (!toolId) return;
    let active = true;
    onCleanup(() => {
      active = false;
    });
    try {
      const { settings } = await backendToolsClient.getToolSettings(toolId);
      if (active) inheritedSettings.value = settings;
    } catch {
      if (active) inheritedSettingsError.value = true;
    }
  },
  { immediate: true }
);
const toolSettingsSchema = computed(() => {
  try {
    return (
      toolPresentationRegistry.get(props.tool.toolId)?.settingsSchema || []
    );
  } catch (e) {
    return [];
  }
});

const toolSettings = computed(() => {
  return editForm.toolCallConfig?.toolSettings?.[props.tool.toolId] || {};
});

const updateToolSettings = (newSettings: any) => {
  ensureConfig();
  editForm.toolCallConfig.toolSettings[props.tool.toolId] = newSettings;
};

const getToolIcon = () => {
  const tool = toolsStore.tools.find((t) => t.path === `/${props.tool.toolId}`);
  return tool?.icon || markRaw(Cpu);
};

// 提示词预览
const vcpProtocol = new VcpToolCallingProtocol();
const previewDefinition = computed<ToolDefinitionInput>(() => {
  const toolOverride = getOverride(props.tool.toolId);
  const toolName = toolOverride?.enabled
    ? toolOverride.displayName || props.tool.toolName
    : props.tool.toolName;
  const toolDescription = toolOverride?.enabled
    ? toolOverride.description || props.tool.toolDescription
    : props.tool.toolDescription;
  const descriptionOverride =
    toolDescription !== props.tool.toolDescription
      ? toolDescription
      : undefined;

  const methodsWithOverrides = props.tool.methods
    .filter(
      (method: any) =>
        editForm.toolCallConfig?.enabled &&
        isToolEnabled.value &&
        isMethodEnabled(method.name)
    )
    .map((method: any) => {
      const methodKey = `${props.tool.toolId}:${method.name}`;
      return applyToolMethodOverride(
        method,
        getOverride(methodKey),
        descriptionOverride
      );
    });

  return {
    toolId: props.tool.toolId,
    toolName,
    toolDescription,
    methods: methodsWithOverrides,
  };
});
const toolPromptPreview = computed(() =>
  vcpProtocol.generateToolDefinitions([previewDefinition.value])
);
const { profiles } = useLlmProfiles();
const previewAdapter = computed(() => {
  const profile = profiles.value.find(
    (entry) => entry.id === editForm.profileId
  );
  return profile
    ? resolveNativeToolAdapter(profile, editForm.modelId)
    : undefined;
});
// The expanded tool previews the same joint search declaration as the request.
const nativePreview = computed(() => {
  const own = previewDefinition.value;
  const config = editForm.toolCallConfig;
  if (
    !props.expanded ||
    !config?.semanticSearch ||
    !own.methods.some((m) => m.searchBinding)
  )
    return { definition: own };
  const selected = (props.catalog ?? [own]).map((tool) =>
    tool.toolId === own.toolId
      ? own
      : {
          ...tool,
          methods: tool.methods.filter(
            (m) =>
              m.searchBinding &&
              (config.toolToggles?.[tool.toolId] ??
                config.defaultToolEnabled) &&
              (config.methodToggles?.[`${tool.toolId}_${m.name}`] ?? true)
          ),
        }
  );
  const { definitions, targets } = projectSearch(
    selected,
    config,
    editForm.knowledgeAccess
  );
  return {
    definition: definitions.find((t) => t.toolId === own.toolId) ?? own,
    search: [...targets.values()].some((t) => t.tool.toolId === own.toolId)
      ? {
          declaration: searchDeclaration(
            targets,
            previewAdapter.value === "openai-responses"
          ),
          source: searchSource(targets),
        }
      : undefined,
  };
});
const nativeDeclarations = ref<NativeToolDeclaration[]>([]);
const nativeSources = ref<NativeToolMethodSource[]>([]);
const nativePreviewError = ref("");
watch(
  () =>
    [
      props.expanded,
      props.deliveryMode,
      nativePreview.value,
      previewAdapter.value,
    ] as const,
  async ([expanded, mode, { definition, search }, adapter], _, onCleanup) => {
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    nativeDeclarations.value = [];
    nativeSources.value = [];
    nativePreviewError.value = "";
    if (!expanded || mode === "text") return;
    try {
      const methods = definition.methods.filter(isNativeToolMethod);
      const declarations = await Promise.all(
        methods.map(async (method) => {
          const bytes = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(
              JSON.stringify([definition.toolId, method.name])
            )
          );
          const digest = Array.from(new Uint8Array(bytes), (byte) =>
            byte.toString(16).padStart(2, "0")
          ).join("");
          return createNativeToolDeclaration(
            definition,
            method,
            nativeFunctionName(definition.toolId, method.name, digest),
            adapter
          );
        })
      );
      if (stale) return;
      const sources = methods.map((method, i) =>
        nativeMethodSource(definition, method, declarations[i].function.name)
      );
      if (search) {
        declarations.unshift(search.declaration);
        sources.unshift(search.source);
      }
      nativeDeclarations.value = declarations;
      nativeSources.value = sources;
    } catch {
      if (!stale)
        nativePreviewError.value = "工具声明预览失败，请折叠后重新展开。";
    }
  },
  { immediate: true, deep: true }
);

// 剪贴板操作
const copyToolSettings = async () => {
  try {
    await writeText(JSON.stringify(toolSettings.value, null, 2));
    customMessage.success("配置已复制到剪贴板");
  } catch (e) {
    customMessage.error("复制失败");
  }
};

const pasteToolSettings = async () => {
  try {
    const text = await readText();
    if (!text) return;
    const settings = JSON.parse(text);
    if (typeof settings !== "object") throw new Error("无效的配置格式");
    updateToolSettings(settings);
    customMessage.success("配置已粘贴");
  } catch (e) {
    customMessage.error("粘贴失败：无效的 JSON 格式");
  }
};
</script>

<template>
  <div class="tool-item-wrapper">
    <div
      class="tool-item tool-item--expandable"
      @click="$emit('toggle-expand')"
    >
      <div class="tool-info">
        <div class="tool-name-row">
          <el-icon>
            <component :is="getToolIcon()" />
          </el-icon>
          <span class="tool-name">{{ tool.toolName }}</span>
          <span v-if="advanced" class="tool-id">({{ tool.toolId }})</span>
          <el-tag
            size="small"
            :type="
              enabledMethodsCount.enabled === enabledMethodsCount.total
                ? 'success'
                : 'warning'
            "
            effect="plain"
            class="methods-count-tag"
          >
            {{ enabledMethodsCount.enabled }}/{{ enabledMethodsCount.total }}
          </el-tag>
        </div>
        <div class="tool-methods">
          <el-tag
            v-for="method in tool.methods"
            :key="method.name"
            size="small"
            type="info"
            effect="plain"
            class="method-tag"
          >
            {{ methodLabel(method) }}
          </el-tag>
        </div>
      </div>
      <div class="tool-action" @click.stop>
        <label class="display-choice">
          展示方式
          <ToolDisplaySelect
            :aria-label="`${tool.toolName}展示方式`"
            size="small"
            :kind="hasRecordMethods ? 'record' : 'tool'"
            :model-value="toolDisplay?.mode"
            inherit-label="跟随智能体"
            @update:model-value="setDisplayMode($event)"
          />
        </label>
        <template
          v-if="
            advanced &&
            (toolSettingsSchema.length > 0 || toolSettingsFields.length > 0)
          "
        >
          <el-tooltip content="复制配置" placement="top" :show-after="500">
            <el-button link :icon="CopyDocument" @click="copyToolSettings" />
          </el-tooltip>
          <el-tooltip content="粘贴配置" placement="top" :show-after="500">
            <el-button link :icon="Files" @click="pasteToolSettings" />
          </el-tooltip>
        </template>

        <el-tooltip
          :content="
            getOverride(tool.toolId).enabled
              ? '编辑工具覆盖'
              : '点击配置工具覆盖'
          "
          placement="top"
          :show-after="500"
        >
          <div
            role="button"
            tabindex="0"
            aria-label="编辑工具说明"
            @keydown.enter.prevent="startEditingOverride(tool.toolId, tool)"
            @keydown.space.prevent="startEditingOverride(tool.toolId, tool)"
            class="icon-toggle icon-toggle--edit"
            :class="{
              active: editingOverrideId === tool.toolId,
              'is-overridden': !!getOverride(tool.toolId).enabled,
            }"
            @click="startEditingOverride(tool.toolId, tool)"
          >
            <Edit style="width: 14px; height: 14px" />
          </div>
        </el-tooltip>

        <el-icon class="expand-icon" :class="{ 'expand-icon--open': expanded }">
          <ArrowDown />
        </el-icon>
        <div class="tool-switch-group">
          <el-tooltip
            v-if="tool.toolId !== 'process'"
            :content="
              isAutoApproveEnabled ? '已开启自动批准' : '点击开启自动批准'
            "
            placement="top"
            :show-after="500"
          >
            <div
              class="icon-toggle icon-toggle--auto"
              :class="{
                active: isAutoApproveEnabled,
                'is-ineffective': editForm.toolCallConfig.mode !== 'auto',
              }"
              @click.stop="toggleAutoApprove"
            >
              <Zap
                :size="16"
                class="toggle-icon"
                :fill="isAutoApproveEnabled ? 'currentColor' : 'none'"
              />
            </div>
          </el-tooltip>
          <el-tooltip
            :content="isToolEnabled ? '工具已启用' : '工具已禁用'"
            placement="top"
            :show-after="500"
          >
            <div
              class="icon-toggle icon-toggle--power"
              :class="{ active: isToolEnabled }"
              @click.stop="toggleTool"
            >
              <Power :size="16" class="toggle-icon" />
            </div>
          </el-tooltip>
        </div>
      </div>
    </div>

    <!-- 工具展开区域：方法列表 + 提示词预览 + 可选配置 -->
    <el-collapse-transition>
      <div v-if="expanded" class="tool-settings-container">
        <!-- 工具级覆盖编辑表单 -->
        <el-collapse-transition>
          <div
            v-if="editingOverrideId === tool.toolId"
            class="tool-override-form"
          >
            <div class="form-header">
              <span class="form-title">工具模块提示词覆盖</span>
              <div class="form-switch">
                <span class="switch-label">{{
                  overrideForm.enabled ? "已启用" : "已禁用"
                }}</span>
                <el-switch v-model="overrideForm.enabled" size="small" />
              </div>
            </div>
            <div class="form-row">
              <el-input
                v-model="overrideForm.displayName"
                placeholder="自定义工具显示名称"
                size="small"
                :disabled="!overrideForm.enabled"
              >
                <template #prefix>
                  <el-icon><Edit /></el-icon>
                </template>
              </el-input>
            </div>
            <div class="form-row">
              <el-input
                v-model="overrideForm.description"
                type="textarea"
                :rows="4"
                placeholder="自定义工具模块描述（优化模型对工具整体用途的理解）"
                size="small"
                :disabled="!overrideForm.enabled"
              />
            </div>
            <div class="form-actions">
              <el-button size="small" @click="cancelOverride">收起</el-button>
              <el-button type="primary" size="small" @click="saveOverride"
                >保存配置</el-button
              >
              <el-button
                v-if="getOverride(tool.toolId).enabled !== undefined"
                type="danger"
                plain
                size="small"
                @click="
                  removeOverride(tool.toolId);
                  cancelOverride();
                "
              >
                清空配置
              </el-button>
            </div>
          </div>
        </el-collapse-transition>

        <el-divider
          v-if="editingOverrideId === tool.toolId"
          style="margin: 12px 0"
        />

        <!-- 方法管理列表 -->
        <MethodToggleGroup
          class="methods-management-section"
          :methods="tool.methods"
          :enabled-count="enabledMethodsCount.enabled"
          :is-enabled="isMethodEnabled"
          @set="setMethods"
        >
          <div class="methods-list">
            <div
              v-for="method in tool.methods"
              :key="method.name"
              class="method-item-container"
            >
              <div class="method-item">
                <div class="method-info">
                  <div class="method-name-row">
                    <span class="method-name">
                      {{
                        (getOverride(`${tool.toolId}:${method.name}`).enabled &&
                          getOverride(`${tool.toolId}:${method.name}`)
                            .displayName) ||
                        methodLabel(method)
                      }}
                    </span>
                    <el-tag
                      v-if="
                        getOverride(`${tool.toolId}:${method.name}`).enabled
                      "
                      size="small"
                      type="warning"
                      effect="light"
                      class="override-tag"
                    >
                      覆盖生效中
                    </el-tag>
                  </div>
                  <el-tooltip
                    :content="
                      (getOverride(`${tool.toolId}:${method.name}`).enabled &&
                        getOverride(`${tool.toolId}:${method.name}`)
                          .description) ||
                      method.description
                    "
                    placement="top"
                    :show-after="300"
                  >
                    <span class="method-desc">
                      {{
                        (getOverride(`${tool.toolId}:${method.name}`).enabled &&
                          getOverride(`${tool.toolId}:${method.name}`)
                            .description) ||
                        method.description ||
                        ""
                      }}
                    </span>
                  </el-tooltip>
                </div>
                <div class="method-actions" @click.stop>
                  <label class="display-choice">
                    展示方式
                    <ToolDisplaySelect
                      :aria-label="`${methodLabel(method)}展示方式`"
                      size="small"
                      :kind="
                        nativeRecordKind(tool.toolId, method.name)
                          ? 'record'
                          : 'tool'
                      "
                      :model-value="toolDisplay?.methods?.[method.name]"
                      :inherit-label="
                        toolDisplay?.mode === 'writing' &&
                        !nativeRecordKind(tool.toolId, method.name)
                          ? '跟随智能体'
                          : '跟随工具'
                      "
                      @update:model-value="setDisplayMode($event, method.name)"
                    />
                  </label>
                  <el-tooltip
                    :content="
                      getOverride(`${tool.toolId}:${method.name}`).enabled
                        ? '编辑覆盖内容'
                        : '点击配置覆盖'
                    "
                    placement="top"
                    :show-after="500"
                  >
                    <div
                      role="button"
                      tabindex="0"
                      :aria-label="`编辑${methodLabel(method)}说明`"
                      @keydown.enter.prevent="
                        startEditingOverride(
                          `${tool.toolId}:${method.name}`,
                          method
                        )
                      "
                      @keydown.space.prevent="
                        startEditingOverride(
                          `${tool.toolId}:${method.name}`,
                          method
                        )
                      "
                      class="icon-toggle icon-toggle--edit icon-toggle--small"
                      :class="{
                        active:
                          editingOverrideId === `${tool.toolId}:${method.name}`,
                        'is-overridden': !!getOverride(
                          `${tool.toolId}:${method.name}`
                        ).enabled,
                      }"
                      @click="
                        startEditingOverride(
                          `${tool.toolId}:${method.name}`,
                          method
                        )
                      "
                    >
                      <Edit style="width: 12px; height: 12px" />
                    </div>
                  </el-tooltip>
                  <el-tooltip
                    v-if="
                      tool.toolId !== 'process' &&
                      !usesSkillPageApproval(tool.toolId, method.name)
                    "
                    :content="
                      isMethodAutoApproveEnabled(method.name)
                        ? '已开启自动批准'
                        : '点击开启自动批准'
                    "
                    placement="top"
                    :show-after="500"
                  >
                    <div
                      class="icon-toggle icon-toggle--auto icon-toggle--small"
                      :class="{
                        active: isMethodAutoApproveEnabled(method.name),
                        'is-ineffective':
                          editForm.toolCallConfig.mode !== 'auto',
                      }"
                      @click="toggleMethodAutoApprove(method.name)"
                    >
                      <Zap
                        :size="14"
                        class="toggle-icon"
                        :fill="
                          isMethodAutoApproveEnabled(method.name)
                            ? 'currentColor'
                            : 'none'
                        "
                      />
                    </div>
                  </el-tooltip>
                  <el-tooltip
                    :content="
                      isMethodEnabled(method.name) ? '方法已启用' : '方法已禁用'
                    "
                    placement="top"
                    :show-after="500"
                  >
                    <button
                      type="button"
                      role="switch"
                      :aria-label="method.displayName || method.name"
                      :aria-checked="isMethodEnabled(method.name)"
                      class="icon-toggle icon-toggle--power icon-toggle--small"
                      :class="{ active: isMethodEnabled(method.name) }"
                      :data-method-toggle="method.name"
                    >
                      <Power :size="14" class="toggle-icon" />
                    </button>
                  </el-tooltip>
                </div>
              </div>

              <!-- 方法级覆盖编辑表单 -->
              <el-collapse-transition>
                <div
                  v-if="editingOverrideId === `${tool.toolId}:${method.name}`"
                  class="method-override-form"
                >
                  <div class="form-header">
                    <span class="form-title">方法提示词覆盖</span>
                    <div class="form-switch">
                      <span class="switch-label">{{
                        overrideForm.enabled ? "已启用" : "已禁用"
                      }}</span>
                      <el-switch v-model="overrideForm.enabled" size="small" />
                    </div>
                  </div>
                  <div class="form-row">
                    <el-input
                      v-model="overrideForm.displayName"
                      placeholder="自定义方法显示名称"
                      size="small"
                      :disabled="!overrideForm.enabled"
                    >
                      <template #prefix>
                        <el-icon><Edit /></el-icon>
                      </template>
                    </el-input>
                  </div>
                  <div class="form-row">
                    <el-input
                      v-model="overrideForm.description"
                      type="textarea"
                      :rows="5"
                      placeholder="自定义方法描述（优化模型理解）"
                      size="small"
                      :disabled="!overrideForm.enabled"
                    />
                  </div>
                  <div class="form-row">
                    <el-input
                      v-model="overrideForm.example"
                      type="textarea"
                      :rows="6"
                      placeholder="自定义方法调用示例（Few-shot，帮助模型学习如何调用）"
                      size="small"
                      :disabled="!overrideForm.enabled"
                    />
                  </div>
                  <div class="form-actions">
                    <el-button size="small" @click="cancelOverride"
                      >收起</el-button
                    >
                    <el-button type="primary" size="small" @click="saveOverride"
                      >保存配置</el-button
                    >
                    <el-button
                      v-if="
                        getOverride(`${tool.toolId}:${method.name}`).enabled !==
                        undefined
                      "
                      type="danger"
                      plain
                      size="small"
                      @click="
                        removeOverride(`${tool.toolId}:${method.name}`);
                        cancelOverride();
                      "
                    >
                      清空配置
                    </el-button>
                  </div>
                </div>
              </el-collapse-transition>
            </div>
          </div>
        </MethodToggleGroup>

        <el-divider style="margin: 12px 0" />

        <div class="prompt-preview-section">
          <div class="preview-header">
            <span class="preview-label"
              >工具投递预览 ·
              {{ previewDefinition.methods.length }} 个方法</span
            >
          </div>
          <p class="delivery-preview-note">
            预览使用当前编辑配置；保存后用于后续发送。
          </p>
          <template v-if="deliveryMode === 'text'">
            <pre v-if="toolPromptPreview" class="preview-content">{{
              toolPromptPreview
            }}</pre>
            <p v-else class="delivery-preview-note">
              当前配置没有启用的工具方法
            </p>
          </template>
          <el-tabs v-else>
            <el-tab-pane label="原生函数">
              <el-alert
                v-if="nativePreviewError"
                :title="nativePreviewError"
                type="error"
                :closable="false"
              />
              <NativeToolDeclarations
                v-else
                :declarations="nativeDeclarations"
                :sources="nativeSources"
              />
            </el-tab-pane>
            <el-tab-pane v-if="deliveryMode === 'auto'" label="VCP 文本">
              <pre v-if="toolPromptPreview" class="preview-content">{{
                toolPromptPreview
              }}</pre>
              <p v-else class="delivery-preview-note">
                当前配置没有启用的工具方法
              </p>
            </el-tab-pane>
          </el-tabs>
        </div>
        <div v-if="tool.toolId === 'process'" class="process-actions">
          <ProcessPermissionsButton
            v-if="savedAgent?.id"
            :agent-id="savedAgent.id"
          />
          <span v-else>保存智能体后可配置审批权限。</span>
        </div>
        <!-- 工具配置（如有） -->
        <template
          v-if="toolSettingsSchema.length > 0 || toolSettingsFields.length > 0"
        >
          <el-divider style="margin: 8px 0" />
          <el-alert
            v-if="inheritedSettingsError"
            title="全局配置读取失败，请折叠并重新展开此工具重试。"
            type="warning"
            :closable="false"
          />
          <ToolSettingsEditor
            v-if="toolSettingsFields.length"
            :fields="toolSettingsFields"
            :model-value="toolSettings"
            inherited
            :inherited-settings="inheritedSettings"
            :inherited-options-disabled="
              !!optionSettingsToolId && !inheritedSettings
            "
            @update:model-value="updateToolSettings"
          />
          <SettingListRenderer
            v-else
            :items="toolSettingsSchema"
            :settings="toolSettings"
            @update:settings="updateToolSettings"
          />
        </template>
      </div>
    </el-collapse-transition>
  </div>
</template>

<style scoped>
.process-actions span {
  color: var(--text-color-secondary);
}
.tool-item {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
  align-items: center;
  padding: 12px;
  border-bottom: var(--border-width) solid var(--border-color);
  transition: background-color 0.15s;
}

.tool-item-wrapper:last-child .tool-item {
  border-bottom: none;
}

.tool-item--expandable {
  cursor: pointer;
}

.tool-item--expandable:hover {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.05)
  );
}

.tool-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.tool-name {
  font-size: 14px;
  font-weight: 500;
}

.tool-id {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.methods-count-tag {
  font-size: 11px;
  font-weight: 500;
  margin-left: 4px;
}

.tool-methods {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.method-tag {
  font-family: var(--el-font-family-mono);
}

.tool-settings-container {
  padding: 12px;
  background: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.03)
  );
  border-bottom: var(--border-width) solid var(--border-color);
}

.prompt-preview-section {
  margin-bottom: 4px;
}

.preview-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.preview-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
}

.delivery-preview-note {
  margin: 0 0 4px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.preview-content {
  margin: 0;
  padding: 8px 10px;
  font-family: var(--el-font-family-mono);
  font-size: 11px;
  line-height: 1.6;
  color: var(--el-text-color-regular);
  background: var(--input-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 4px;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 300px;
  overflow-y: auto;
}

.tool-action {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.tool-switch-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.icon-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s;
  color: var(--el-text-color-placeholder);
  opacity: 0.4;
}

.icon-toggle:hover:not(.disabled) {
  background-color: var(--el-fill-color-light);
  opacity: 0.8;
}

.icon-toggle.active {
  opacity: 1;
}

.icon-toggle--auto.active {
  color: var(--el-color-warning);
  filter: drop-shadow(0 0 3px rgba(var(--el-color-warning-rgb), 0.4));
}

.icon-toggle--auto.active.is-ineffective {
  opacity: 0.25;
  filter: none;
}

.icon-toggle--power.active {
  color: var(--el-color-success);
  filter: drop-shadow(0 0 3px rgba(var(--el-color-success-rgb), 0.4));
}

.icon-toggle.disabled {
  cursor: not-allowed;
  opacity: 0.15;
}

.toggle-icon {
  transition: all 0.2s;
}

.expand-icon {
  color: var(--el-text-color-secondary);
  transition: transform 0.2s;
  font-size: 12px;
}

.expand-icon--open {
  transform: rotate(180deg);
}

.methods-management-section {
  margin-bottom: 8px;
}

.section-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
  margin-bottom: 8px;
}

.methods-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.method-item {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  padding-left: 24px;
  background: var(--input-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 6px;
  transition: all 0.15s;
  position: relative;
}

.method-item::before {
  content: "";
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--el-text-color-placeholder);
}

.method-item:hover {
  background: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.05)
  );
  border-color: var(--el-color-primary-light-7);
}

.method-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
}

.method-name {
  font-size: 13px;
  font-weight: 500;
  font-family: var(--el-font-family-mono);
  color: var(--el-text-color-primary);
}

.method-desc {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  line-height: 1.4;
  display: -webkit-box;
  line-clamp: 2; /* 限制显示两行 */
  -webkit-line-clamp: 2; /* 限制显示两行 */
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
  word-break: break-all;
}

.method-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.display-choice {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.display-choice .el-select {
  width: 104px;
}

.icon-toggle--small {
  width: 24px;
  height: 24px;
}

.icon-toggle--edit {
  cursor: pointer;
  transition: all 0.2s;
}

.icon-toggle--edit:hover {
  color: var(--el-color-primary);
  background-color: rgba(var(--el-color-primary-rgb), 0.1);
}

.icon-toggle--edit.active {
  color: var(--el-color-primary);
  background-color: rgba(var(--el-color-primary-rgb), 0.1);
  opacity: 1;
}

.icon-toggle--edit.is-overridden {
  color: var(--el-color-warning);
  background-color: rgba(var(--el-color-warning-rgb), 0.1);
  border-color: rgba(var(--el-color-warning-rgb), 0.2);
}

.method-item-container {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 4px;
}

.method-name-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.override-tag {
  height: 16px;
  padding: 0 4px;
  font-size: 10px;
  line-height: 14px;
}

.method-override-form,
.tool-override-form {
  margin: 0 4px 8px 12px;
  padding: 12px;
  background: var(--card-bg);
  border: 1px dashed var(--el-color-primary-light-5);
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tool-override-form {
  margin: 0 0 12px 0;
}

.form-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}

.form-title {
  font-size: 12px;
  font-weight: bold;
  color: var(--el-text-color-primary);
}

.form-switch {
  display: flex;
  align-items: center;
  gap: 8px;
}

.switch-label {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.form-row {
  width: 100%;
}

.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}
</style>
