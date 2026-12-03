<script setup lang="ts">
import { detachModifiedMetadataPaths } from "@aiohub/model-metadata-core";
import {
  mergeDiscoveredModelRouting,
  isAggregateChannelType,
  listAdaptersForOperation,
  type LlmAdapterId,
  type LlmOperation,
} from "@aiohub/llm-core";
import {
  AGGREGATE_ROUTING_OPERATIONS,
  OPERATION_LABELS,
  getAdapterLabel,
} from "@shared/config/llm-routing";
import { ref, computed, watch } from "vue";
import { createModuleLogger } from "@/utils/logger";
import { useI18n } from "@/i18n";
import { useKeyboardAvoidance } from "@/composables/useKeyboardAvoidance";
import type { ChannelProbeResult } from "@aiohub/llm-core";

const logger = createModuleLogger("ProfileEditor");

import {
  Settings2,
  Globe,
  Key,
  ChevronLeft,
  ChevronRight,
  Trash2,
  ExternalLink,
  Sparkles,
  Eye,
  EyeOff,
  ShieldCheck,
} from "lucide-vue-next";
import { customMessage, customDialog } from "@/utils/feedback";
import DynamicIcon from "@/components/common/DynamicIcon.vue";
import { providerTypes } from "../config/llm-providers";
import { fetchModelsFromApi } from "../core/model-fetcher";
import {
  generateLlmApiEndpointPreview,
  getLlmEndpointHint,
} from "../utils/url";
import type { LlmProfile, LlmModelInfo } from "../types";
import { useModelMetadata } from "../composables/useModelMetadata";

// 导入子组件
import VirtualChannelEditor from "./VirtualChannelEditor.vue";
import CustomHeadersEditor from "./CustomHeadersEditor.vue";
import CustomEndpointsEditor from "./CustomEndpointsEditor.vue";
import IconSelector from "./IconSelector.vue";
import ModelList from "./ModelList.vue";
import ModelFetcherPopup from "./ModelFetcherPopup.vue";
import ModelEditorPopup from "./ModelEditorPopup.vue";
import KeyStatusManagerPopup from "./KeyStatusManagerPopup.vue";
import ModelProbeTaskPage from "./probe/ModelProbeTaskPage.vue";

// 密码可见性
const showApiKey = ref(false);

const props = defineProps<{
  show: boolean;
  profile: LlmProfile | null;
}>();

const emit = defineEmits<{
  (e: "update:show", value: boolean): void;
  (e: "update:profile", value: LlmProfile | null): void;
  (e: "save", profile: LlmProfile): void;
  (e: "delete", id: string): void;
}>();

const { t } = useI18n();
const { keyboardHeight } = useKeyboardAvoidance();
const { loadRules, materializeModel } = useModelMetadata();
const isFetchingModels = ref(false);
const showHeadersPopup = ref(false);
const showEndpointsPopup = ref(false);
const showIconSelectorPopup = ref(false);
const showModelFetcherPopup = ref(false);
const showModelEditorPopup = ref(false);
const showKeyManagerPopup = ref(false);
const editingModel = ref<LlmModelInfo | null>(null);
const fetchedModels = ref<LlmModelInfo[]>([]);
const showProbePage = ref(false);
const probeInitialModelId = ref<string>();
const probeResults = ref<Record<string, ChannelProbeResult>>({});
const probeStale = ref(false);

const innerProfile = ref<LlmProfile | null>(null);
const isAggregateProfile = computed(
  () => innerProfile.value && isAggregateChannelType(innerProfile.value.type)
);
const routingDefaultsFields = AGGREGATE_ROUTING_OPERATIONS.map((operation) => ({
  operation,
  label: `默认${OPERATION_LABELS[operation]}协议`,
  options: listAdaptersForOperation(operation).map((adapterId) => ({
    value: adapterId,
    label: getAdapterLabel(adapterId),
  })),
}));
function setRoutingDefault(operation: LlmOperation, event: Event) {
  if (!innerProfile.value) return;
  const value = (event.target as HTMLSelectElement).value;
  const routingDefaults = { ...innerProfile.value.options?.routingDefaults };
  if (value) routingDefaults[operation] = value as LlmAdapterId;
  else delete routingDefaults[operation];
  innerProfile.value.options = {
    ...innerProfile.value.options,
    routingDefaults,
  };
}

function mergeFetchedRouteDeclarations(
  existingModels: LlmModelInfo[],
  fetchedModels: LlmModelInfo[]
): LlmModelInfo[] {
  const fetchedById = new Map(fetchedModels.map((model) => [model.id, model]));
  return existingModels.map((existing) => {
    const fetched = fetchedById.get(existing.id);
    const routing = mergeDiscoveredModelRouting(
      existing.routing,
      fetched?.routing
    );
    return materializeModel(
      routing === existing.routing ? existing : { ...existing, routing },
      { fields: ["protocolPreferences"] }
    ).model;
  });
}

watch(
  () => props.show,
  (val) => {
    if (val && props.profile) {
      if (innerProfile.value?.id !== props.profile.id) {
        probeResults.value = {};
        probeStale.value = false;
      }
      innerProfile.value = JSON.parse(JSON.stringify(props.profile));
    }
  },
  { immediate: true }
);

const saveEdit = () => {
  if (innerProfile.value) {
    if (!innerProfile.value.name.trim()) {
      customMessage(t("tools.llm-api.ProfileEditor.请输入渠道名称"), "warning");
      return;
    }
    emit("save", innerProfile.value);
  }
};

const handleDelete = async () => {
  if (!innerProfile.value) return;
  const confirmed = await customDialog({
    title: t("common.确认"),
    message: t("tools.llm-api.ProfileEditor.删除确认", {
      name: innerProfile.value.name,
    }),
    confirmButtonText: t("common.确定"),
    cancelButtonText: t("common.取消"),
  });

  if (confirmed) {
    emit("delete", innerProfile.value.id);
  }
};

const handleFetchModels = async () => {
  if (!innerProfile.value) return;
  isFetchingModels.value = true;
  try {
    await loadRules();
    const models = (await fetchModelsFromApi(innerProfile.value)).map(
      (model) => materializeModel(model).model
    );
    // Refresh remote route declarations without replacing a user's manual
    // binding or locally configured model capabilities.
    innerProfile.value.models = mergeFetchedRouteDeclarations(
      innerProfile.value.models,
      models
    );
    fetchedModels.value = models;
    showModelFetcherPopup.value = true;
  } catch (err: any) {
    customMessage(`${t("common.获取失败")}: ${err.message}`, "error");
  } finally {
    isFetchingModels.value = false;
  }
};

const handleAddModels = (models: LlmModelInfo[]) => {
  if (!innerProfile.value) return;
  const existingIds = new Set(
    innerProfile.value.models.map((m: LlmModelInfo) => m.id)
  );
  const newModels = models.filter((m: LlmModelInfo) => !existingIds.has(m.id));
  innerProfile.value.models = [...innerProfile.value.models, ...newModels];

  // 自动展开新添加模型的分组
  const newGroups = new Set(
    newModels.map((m) => m.group).filter((g): g is string => !!g)
  );
  if (newGroups.size > 0) {
    const currentExpandState = new Set(
      innerProfile.value.modelGroupsExpandState || []
    );
    newGroups.forEach((g) => currentExpandState.add(g));
    innerProfile.value.modelGroupsExpandState = Array.from(currentExpandState);
  }

  customMessage(
    t("tools.llm-api.ProfileEditor.成功添加N个模型", {
      count: newModels.length,
    }),
    "success"
  );
};

const handleAddSingleModel = () => {
  editingModel.value = null;
  showModelEditorPopup.value = true;
};

const handleEditModel = (model: LlmModelInfo) => {
  editingModel.value = model;
  showModelEditorPopup.value = true;
};

const handleSaveModel = async (model: LlmModelInfo) => {
  if (!innerProfile.value) return;
  const index = innerProfile.value.models.findIndex(
    (item: LlmModelInfo) => item.id === model.id
  );
  if (index > -1) {
    innerProfile.value.models[index] = detachModifiedMetadataPaths(
      innerProfile.value.models[index],
      model
    );
  } else {
    await loadRules();
    innerProfile.value.models = [
      ...innerProfile.value.models,
      materializeModel(model).model,
    ];
  }
  customMessage(t("tools.llm-api.ProfileEditor.模型已保存"), "success");
};

const handleDeleteModel = (modelId: string) => {
  if (!innerProfile.value) return;
  innerProfile.value.models = innerProfile.value.models.filter(
    (m: LlmModelInfo) => m.id !== modelId
  );
  customMessage(t("tools.llm-api.ProfileEditor.模型已删除"), "success");
};

const handleDeleteGroup = (modelIds: string[]) => {
  if (!innerProfile.value) return;
  innerProfile.value.models = innerProfile.value.models.filter(
    (m: LlmModelInfo) => !modelIds.includes(m.id)
  );
  customMessage(
    t("tools.llm-api.ProfileEditor.已删除N个模型", {
      count: modelIds.length,
    }),
    "success"
  );
};

const handleClearModels = () => {
  if (!innerProfile.value) return;
  innerProfile.value.models = [];
  customMessage(t("tools.llm-api.ProfileEditor.已清空所有模型"), "success");
};

const handleOpenProbe = (modelId?: string) => {
  probeInitialModelId.value = modelId;
  showProbePage.value = true;
};

const handleProbeResultsChange = (payload: {
  results: Record<string, ChannelProbeResult>;
  stale: boolean;
}) => {
  probeResults.value = payload.results;
  probeStale.value = payload.stale;
};

const apiEndpointPreview = computed(() => {
  if (!innerProfile.value?.baseUrl) return "";
  return generateLlmApiEndpointPreview(
    innerProfile.value.baseUrl,
    innerProfile.value.type
  );
});

const endpointHint = computed(() => {
  if (!innerProfile.value) return "";
  return getLlmEndpointHint(innerProfile.value.type);
});

// 为 var-input 创建独立的 computed 属性，避免嵌套对象导致的 placeholder 偏移和粘贴 bug
const profileName = computed({
  get: () => innerProfile.value?.name || "",
  set: (val: string) => {
    if (innerProfile.value) {
      innerProfile.value.name = val;
    }
  },
});

const profileType = computed({
  get: () => innerProfile.value?.type || "openai",
  set: (val: string) => {
    if (innerProfile.value) {
      innerProfile.value.type = val as any;
    }
  },
});

const profileIcon = computed({
  get: () => innerProfile.value?.icon || "",
  set: (val: string) => {
    if (innerProfile.value) {
      innerProfile.value.icon = val;
    }
  },
});

const profileBaseUrl = computed({
  get: () => innerProfile.value?.baseUrl || "",
  set: (val: string) => {
    if (innerProfile.value) {
      innerProfile.value.baseUrl = val;
    }
  },
});

const apiKeyString = computed({
  get: () => innerProfile.value?.apiKeys.join(", ") || "",
  set: (val: string) => {
    if (innerProfile.value) {
      innerProfile.value.apiKeys = val
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
    }
  },
});

const handleIconSelect = (icon: { path: string }) => {
  if (innerProfile.value) {
    innerProfile.value.icon = icon.path;
    showIconSelectorPopup.value = false;
    customMessage(t("tools.llm-api.ProfileEditor.已选择图标"), "success");
  }
};
// 处理输入框聚焦时滚动到可见区域
const scrollIntoViewOnFocus = (event: FocusEvent) => {
  const target = event.target as HTMLElement;
  const group = (target.closest(".native-input-group") ||
    target) as HTMLElement;

  // 延迟等待键盘完全弹出和布局更新
  setTimeout(() => {
    const rect = group.getBoundingClientRect();
    const viewportHeight = window.innerHeight;

    // 计算有效可见高度（减去键盘高度和顶部 AppBar 的安全距离）
    // AppBar 高度约为 54px，再留出一点余量
    const effectiveViewportHeight = viewportHeight - keyboardHeight.value;

    // 判定是否被遮挡：
    // 1. 底部超出了键盘上方边缘 (预留 20px 缓冲)
    // 2. 顶部被 AppBar 遮挡 ( AppBar 54px + 10px 缓冲)
    const isObscured =
      rect.bottom > effectiveViewportHeight - 20 || rect.top < 64;

    if (isObscured) {
      logger.debug("Element obscured, scrolling into view", {
        rect: { top: rect.top, bottom: rect.bottom },
        effectiveViewportHeight,
      });

      group.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }, 300);
};
</script>

<template>
  <var-popup
    :show="show"
    @update:show="(val) => emit('update:show', val)"
    position="right"
    style="width: 100%; height: 100%"
  >
    <div class="editor-popup" data-testid="llm-profile-editor">
      <var-app-bar
        :title="t('tools.llm-api.ProfileEditor.编辑渠道')"
        fixed
        safe-area
      >
        <template #left>
          <var-button
            round
            text
            aria-label="返回"
            @click="emit('update:show', false)"
          >
            <ChevronLeft :size="24" />
          </var-button>
        </template>
        <template #right>
          <var-button text data-testid="llm-profile-save" @click="saveEdit">{{
            t("common.保存")
          }}</var-button>
        </template>
      </var-app-bar>

      <div class="editor-content" v-if="innerProfile">
        <!-- 基础信息 -->
        <div class="section-header">
          {{ t("tools.llm-api.ProfileEditor.基础信息") }}
        </div>
        <div class="config-card">
          <!-- 头像选择区域 -->
          <div class="avatar-select-section">
            <div
              class="avatar-preview-large"
              v-ripple
              role="button"
              tabindex="0"
              @click="showIconSelectorPopup = true"
              @keydown.enter="showIconSelectorPopup = true"
            >
              <DynamicIcon
                :src="innerProfile.icon || ''"
                :alt="innerProfile.name"
              />
            </div>
            <div class="avatar-info">
              <div class="avatar-label">
                {{ t("tools.llm-api.ProfileEditor.渠道图标") }}
              </div>
              <div class="avatar-hint">
                {{ t("tools.llm-api.ProfileEditor.点击图标选择预设") }}
              </div>
            </div>
          </div>

          <div class="native-input-group form-item">
            <label class="native-input-label">{{
              t("tools.llm-api.ProfileEditor.渠道名称")
            }}</label>
            <input
              v-model="profileName"
              data-testid="llm-profile-name"
              type="text"
              class="native-input"
              :placeholder="t('tools.llm-api.ProfileEditor.请输入渠道名称')"
              @focus="scrollIntoViewOnFocus"
            />
          </div>

          <div class="native-input-group form-item">
            <label class="native-input-label">{{
              t("tools.llm-api.ProfileEditor.提供商类型")
            }}</label>
            <select
              v-model="profileType"
              :disabled="innerProfile.type === 'virtual'"
              class="native-select"
            >
              <option
                v-for="t in providerTypes.filter(
                  (p) =>
                    p.type !== 'virtual' || innerProfile?.type === 'virtual'
                )"
                :key="t.type"
                :value="t.type"
              >
                {{ t.name }}
              </option>
            </select>
          </div>

          <div class="native-input-group form-item">
            <label class="native-input-label">{{
              t("tools.llm-api.ProfileEditor.图标路径")
            }}</label>
            <div class="native-input-with-action">
              <input
                v-model="profileIcon"
                type="text"
                class="native-input"
                :placeholder="
                  t('tools.llm-api.ProfileEditor.输入图标路径或URL')
                "
                @focus="scrollIntoViewOnFocus"
              />
              <button
                class="input-action-btn"
                aria-label="选择图标"
                @click="showIconSelectorPopup = true"
              >
                <Sparkles :size="18" />
              </button>
            </div>
          </div>
        </div>

        <details
          v-if="isAggregateProfile"
          class="config-card aggregate-routing"
        >
          <summary>默认协议（高级回退）</summary>
          <p class="routing-hint">
            模型绑定和发现声明优先，留空跟随平台默认或内置模型路由。
          </p>
          <div
            v-for="field in routingDefaultsFields"
            :key="field.operation"
            class="native-input-group form-item"
          >
            <label
              :for="`routing-default-${field.operation}`"
              class="native-input-label"
              >{{ field.label }}</label
            >
            <select
              :id="`routing-default-${field.operation}`"
              class="native-select"
              :value="
                innerProfile?.options?.routingDefaults?.[field.operation] || ''
              "
              @change="setRoutingDefault(field.operation, $event)"
            >
              <option value="">跟随平台默认</option>
              <option
                v-for="option in field.options"
                :key="option.value"
                :value="option.value"
              >
                {{ option.label }}
              </option>
            </select>
          </div>
        </details>

        <VirtualChannelEditor
          v-if="innerProfile.type === 'virtual'"
          v-model:profile="innerProfile"
        />
        <template v-else>
          <!-- 连接配置 -->
          <div class="section-header">
            {{ t("tools.llm-api.ProfileEditor.连接配置") }}
          </div>
          <div class="config-card">
            <div class="native-input-group form-item">
              <label class="native-input-label"
                ><Globe :size="16" class="label-icon" />
                {{ t("tools.llm-api.ProfileEditor.API 基础地址") }}
              </label>

              <div v-if="apiEndpointPreview" class="url-preview in-group">
                <div class="preview-text">
                  {{ t("common.预览") }}: {{ apiEndpointPreview }}
                </div>
                <div class="preview-hint">{{ endpointHint }}</div>
              </div>

              <input
                v-model="profileBaseUrl"
                data-testid="llm-profile-base-url"
                type="url"
                class="native-input mono"
                :placeholder="
                  t('tools.llm-api.ProfileEditor.请输入基础 URL')
                "
                autocomplete="off"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                @focus="scrollIntoViewOnFocus"
              />
            </div>

            <div class="native-input-group form-item">
              <div class="label-row">
                <label class="native-input-label">
                  <Key :size="16" class="label-icon" />
                  {{ t("tools.llm-api.ProfileEditor.API Key") }}
                </label>
                <var-button
                  v-if="innerProfile && innerProfile.apiKeys.length > 0"
                  type="primary"
                  size="mini"
                  text
                  class="manage-keys-btn"
                  @click="showKeyManagerPopup = true"
                >
                  <ShieldCheck :size="14" class="mr-1" />
                  {{ t("tools.llm-api.ProfileEditor.状态管理") }}
                </var-button>
              </div>
              <div class="native-input-group form-item">
                <label class="native-input-label">
                  <ShieldCheck :size="16" class="label-icon" />
                  {{ t("tools.llm-api.ProfileEditor.代理行为") }}
                </label>
                <div class="checkbox-row">
                  <var-checkbox v-model="innerProfile.relaxIdCerts">
                    {{ t("tools.llm-api.ProfileEditor.放宽证书校验") }}
                  </var-checkbox>
                  <var-checkbox v-model="innerProfile.http1Only">
                    {{ t("tools.llm-api.ProfileEditor.强制 HTTP/1.1") }}
                  </var-checkbox>
                </div>
              </div>

              <div class="native-input-with-action">
                <input
                  v-model="apiKeyString"
                  data-testid="llm-profile-api-key"
                  :type="showApiKey ? 'text' : 'password'"
                  class="native-input mono"
                  :placeholder="
                    t('tools.llm-api.ProfileEditor.API Key 占位符')
                  "
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck="false"
                  @focus="scrollIntoViewOnFocus"
                />
                <button
                  class="input-action-btn"
                  :aria-label="showApiKey ? '隐藏密钥' : '显示密钥'"
                  @click="showApiKey = !showApiKey"
                >
                  <Eye v-if="showApiKey" :size="18" />
                  <EyeOff v-else :size="18" />
                </button>
              </div>
            </div>

            <div class="cell-group">
              <var-cell
                ripple
                class="custom-cell"
                data-testid="llm-profile-custom-headers"
                :data-header-keys="
                  Object.keys(innerProfile.customHeaders || {}).join(',')
                "
                @click="showHeadersPopup = true"
              >
                <template #icon
                  ><Settings2 :size="18" class="field-icon"
                /></template>
                {{ t("tools.llm-api.ProfileEditor.自定义请求头") }}
                <template #description>
                  {{ t("tools.llm-api.ProfileEditor.已配置") }}
                  {{
                    t("common.N个", {
                      count: Object.keys(innerProfile.customHeaders || {})
                        .length,
                    })
                  }}
                </template>
                <template #extra><ChevronRight :size="18" /></template>
              </var-cell>

              <var-cell
                ripple
                class="custom-cell"
                @click="showEndpointsPopup = true"
              >
                <template #icon
                  ><ExternalLink :size="18" class="field-icon"
                /></template>
                {{ t("tools.llm-api.ProfileEditor.高级端点配置") }}
                <template #description>
                  {{
                    t("tools.llm-api.ProfileEditor.针对不同功能的路径微调")
                  }}
                </template>
                <template #extra><ChevronRight :size="18" /></template>
              </var-cell>
            </div>
          </div>

          <!-- 模型管理 -->
          <div class="model-management-section">
            <ModelList
              v-if="innerProfile"
              :models="innerProfile.models"
              :expand-state="innerProfile.modelGroupsExpandState || []"
              :loading="isFetchingModels"
              :probe-results="probeResults"
              :probe-stale="probeStale"
              @update:expand-state="
                (state) => {
                  if (innerProfile) {
                    innerProfile.modelGroupsExpandState = state;
                  }
                }
              "
              @add="handleAddSingleModel"
              @edit="handleEditModel"
              @delete="handleDeleteModel"
              @delete-group="handleDeleteGroup"
              @clear="handleClearModels"
              @fetch="handleFetchModels"
              @probe="handleOpenProbe"
            />
          </div>
        </template>
        <!-- 危险操作 -->
        <div class="danger-zone">
          <var-button block type="danger" outline @click="handleDelete">
            <Trash2 :size="18" />
            {{ t("tools.llm-api.ProfileEditor.删除此渠道") }}
          </var-button>
        </div>
      </div>
    </div>

    <!-- 子编辑器 -->
    <CustomHeadersEditor
      v-if="innerProfile && innerProfile.customHeaders"
      v-model:show="showHeadersPopup"
      v-model:headers="innerProfile.customHeaders"
    />

    <CustomEndpointsEditor
      v-if="innerProfile && innerProfile.customEndpoints"
      v-model:show="showEndpointsPopup"
      v-model:endpoints="innerProfile.customEndpoints"
    />

    <!-- 图标选择 -->
    <IconSelector
      v-model:show="showIconSelectorPopup"
      @select="handleIconSelect"
    />

    <!-- 多 Key 状态管理 -->
    <KeyStatusManagerPopup
      v-model:show="showKeyManagerPopup"
      :profile="innerProfile"
    />

    <!-- 模型获取弹窗 -->
    <ModelFetcherPopup
      v-model:show="showModelFetcherPopup"
      :models="fetchedModels"
      :existing-models="innerProfile?.models || []"
      @add-models="handleAddModels"
    />

    <!-- 模型编辑弹窗 -->
    <ModelEditorPopup
      v-model:show="showModelEditorPopup"
      :model="editingModel"
      @save="handleSaveModel"
      @delete="handleDeleteModel"
    />

    <ModelProbeTaskPage
      v-if="innerProfile"
      v-model:show="showProbePage"
      :profile="innerProfile"
      :initial-model-id="probeInitialModelId"
      @fetch-models="handleFetchModels"
      @results-change="handleProbeResultsChange"
    />
  </var-popup>
</template>

<style scoped>
.aggregate-routing summary {
  cursor: pointer;
  min-height: 44px;
  display: flex;
  align-items: center;
  font-weight: 600;
}
.routing-hint {
  color: var(--color-text-secondary);
  font-size: 0.85rem;
  margin: 0 0 16px;
  line-height: 1.5;
}

.editor-popup {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-color);
}

/* 确保 AppBar 层级高于内容区域，避免滚动时被卡片遮挡 */
:deep(.var-app-bar) {
  z-index: 1000;
}

.close-icon {
  font-size: var(--font-size-2xl);
  line-height: 1;
}

.editor-content {
  flex: 1;
  overflow-y: auto;
  /* 避让 fixed AppBar: 54px (AppBar) + 24px (原padding) */
  padding: 78px 24px 24px;
  /* 键盘弹出时的额外空间由全局 CSS 控制 */
  scroll-behavior: smooth;
}

.section-header {
  font-size: var(--font-size-sm);
  font-weight: 600;
  margin-bottom: 12px;
  color: var(--primary-color);
  text-transform: uppercase;
  letter-spacing: 1px;
}

.section-header.no-margin {
  margin-bottom: 0;
}

.section-header-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}

.model-management-section {
  margin-bottom: 32px;
}

.config-card {
  background: var(--container-bg);
  border-radius: var(--app-radius-xl);
  padding: 20px;
  margin-bottom: 32px;
}

.config-card.no-padding {
  padding: 0;
}

.config-card.overflow-hidden {
  overflow: hidden;
}

.form-item {
  margin-bottom: 20px;
}

.form-item:last-child {
  margin-bottom: 0;
}

/* 原生输入框样式 */
.native-input-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.label-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}

.native-input-label {
  font-size: var(--font-size-sm);
  font-weight: 500;
  color: var(--text-color);
  display: flex;
  align-items: center;
  gap: 6px;
}

.manage-keys-btn {
  padding: 0 4px;
  height: 24px;
}

.label-icon {
  opacity: 0.7;
}

.checkbox-row {
  display: flex;
  gap: 16px;
  margin-top: 4px;
}

.native-input,
.native-select {
  width: 100%;
  padding: 14px 16px;
  font-size: var(--font-size-lg);
  line-height: 1.5;
  color: var(--text-color);
  background: var(--container-bg);
  border: 1.5px solid var(--border-color);
  border-radius: var(--app-radius-lg);
  outline: none;
  transition: all 0.2s ease;
  appearance: none;
  box-sizing: border-box;
}

.native-input::placeholder {
  color: var(--text-color);
  opacity: 0.4;
}

.native-input:focus,
.native-select:focus {
  border-color: var(--primary-color);
  background: var(--input-bg);
  box-shadow: 0 0 0 3px var(--color-primary-container);
}

.native-input.mono {
  font-family: "SF Mono", "Monaco", "Inconsolata", "Roboto Mono", monospace;
  font-size: var(--font-size-md);
}

.native-select {
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  background-size: 18px;
  padding-right: 40px;
  cursor: pointer;
}

.native-input-with-action {
  display: flex;
  align-items: stretch;
  gap: 0;
  background: var(--container-bg);
  border: 1.5px solid var(--border-color);
  border-radius: var(--app-radius-lg);
  overflow: hidden;
  transition: all 0.2s ease;
}

.native-input-with-action:focus-within {
  border-color: var(--primary-color);
  background: var(--input-bg);
  box-shadow: 0 0 0 3px var(--color-primary-container);
}

.native-input-with-action .native-input {
  flex: 1;
  border: none;
  border-radius: 0;
  background: transparent;
}

.native-input-with-action .native-input:focus {
  box-shadow: none;
}

.input-action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  background: transparent;
  border: none;
  color: var(--text-color);
  opacity: 0.6;
  cursor: pointer;
  transition:
    opacity 0.2s,
    background 0.2s;
}

.input-action-btn:hover {
  opacity: 1;
  background: var(--overlay-bg);
}

.input-action-btn:active {
  background: var(--container-bg);
}

.avatar-select-section {
  display: flex;
  align-items: center;
  gap: 20px;
  margin-bottom: 24px;
  padding: 4px;
}

.avatar-preview-large {
  position: relative;
  width: 80px;
  height: 80px;
  background: var(--input-bg);
  border-radius: var(--app-radius-xl);
  padding: 16px;
  border: 1.5px solid var(--border-color);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.edit-badge {
  position: absolute;
  right: -6px;
  bottom: -6px;
  width: 28px;
  height: 28px;
  background: var(--primary-color);
  color: var(--color-on-primary);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px solid var(--container-bg);
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

.avatar-info {
  flex: 1;
}

.avatar-label {
  font-size: var(--font-size-lg);
  font-weight: 600;
  margin-bottom: 4px;
}

.avatar-hint {
  font-size: var(--font-size-sm);
  color: var(--text-color-light);
}

.field-icon {
  margin-right: 8px;
}

.url-preview {
  margin-top: -12px;
  margin-bottom: 20px;
  padding: 0 4px;
}

.url-preview.in-group {
  margin-top: 0;
  margin-bottom: 4px;
}

.preview-text {
  font-size: var(--font-size-xs);
  opacity: 0.5;
  font-family: monospace;
  word-break: break-all;
  line-height: 1.4;
}

.preview-hint {
  font-size: var(--font-size-sm);
  color: var(--primary-color);
  margin-top: 4px;
}

.cell-group {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.custom-cell {
  border-radius: var(--app-radius-lg);
  border: 1.5px solid var(--border-color);
  background: var(--container-bg);
}

.danger-zone {
  margin-top: 16px;
  padding-bottom: 48px;
}
</style>
