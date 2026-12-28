<!-- Copyright 2026 miaotouy(Github@miaotouy) — SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import {
  ref,
  computed,
  provide,
  inject,
  nextTick,
  watch,
  onBeforeUnmount,
  defineAsyncComponent,
  h,
  type AsyncComponentLoader,
  type ComponentPublicInstance,
} from "vue";
import { Search as SearchIcon, ChevronDown } from "lucide-vue-next";
import { useElementSize } from "@vueuse/core";
import {
  agentEditSections,
  agentEditWorkspaces,
  type AgentEditItem,
} from "./agentEditConfig";
import { agentEditorNavigationKey } from "./navigation";
import type {
  AgentEditorLocation,
  AgentEditorSectionId,
} from "@/presentation/agent-editor";
import { useAgentModelContext } from "../../composables/useAgentModelContext";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { parameterConfigs } from "@/shared/chat/parameter-config";
import {
  isEditorParameterVisible,
  isSafetySettingsVisible,
} from "../parameters/parameterEditorConfig";
import { useUserProfileStore } from "@/tools/llm-chat/stores/userProfileStore";
import { toolPresentationRegistry } from "@/presentation/tools";
import type { JsonValue } from "@aiohub/llm-core";
import UserProfileSection from "./sections/UserProfileSection.vue";
import ApprovalSettingsDialog from "@/tools/tool-calling/components/ApprovalSettingsDialog.vue";
import type { AgentAsset } from "@/shared/agents/types";
import { initAgentAssetCache } from "../../utils/agentAssetUtils";
import AgentAssetsDialog from "../assets/AgentAssetsDialog.vue";
function sectionView(loader: AsyncComponentLoader) {
  return defineAsyncComponent({
    loader,
    delay: 100,
    loadingComponent: {
      render: () =>
        h("p", { class: "form-hint", role: "status" }, "正在加载设置…"),
    },
  });
}
const views = {
  "character.identity": sectionView(
    () => import("./sections/BasicInfoSection.vue")
  ),
  "character.prompts": sectionView(
    () => import("./sections/PromptSection.vue")
  ),
  "character.assets": sectionView(
    () => import("./sections/AgentAssetsSection.vue")
  ),
  "model.generation": sectionView(
    () => import("./sections/ModelConfigSection.vue")
  ),
  "model.context": sectionView(
    () => import("./sections/ModelConfigSection.vue")
  ),
  "memory.worldbooks": sectionView(
    () => import("./sections/WorldbookSection.vue")
  ),
  "memory.knowledge": sectionView(
    () => import("./sections/KnowledgeLibrarySection.vue")
  ),
  "memory.recall": sectionView(() => import("./sections/RecallSection.vue")),
  "abilities.tools": sectionView(
    () => import("./sections/ToolCallingSection.vue")
  ),
  "abilities.delivery": sectionView(
    () => import("./sections/DeliverySection.vue")
  ),
  "abilities.execution": sectionView(
    () => import("./sections/ExecutionSection.vue")
  ),
  "abilities.skills": sectionView(() => import("./sections/SkillSection.vue")),
  "abilities.delegation": sectionView(
    () => import("./sections/SubAgentSection.vue")
  ),
  "abilities.perception": sectionView(
    () => import("./sections/EnvironmentSection.vue")
  ),
  "scene.variables": sectionView(
    () => import("./sections/SessionVariableSection.vue")
  ),
  "scene.timeline": sectionView(
    () => import("./sections/VirtualTimeSection.vue")
  ),
  "interaction.actions": sectionView(
    () => import("./sections/InputActionSection.vue")
  ),
  "interaction.rendering": sectionView(
    () => import("./sections/OutputDisplaySection.vue")
  ),
  "interaction.appearance": sectionView(
    () => import("./sections/ChatAppearanceSection.vue")
  ),
  "interaction.visual": sectionView(
    () => import("./components/VisualGuidelineEditor.vue")
  ),
};
const EditUserProfileDialog = defineAsyncComponent(
  () =>
    import("@/tools/user-profile-manager/components/user-profile/EditUserProfileDialog.vue")
);
const WorldbookManagerDialog = defineAsyncComponent(
  () =>
    import("@/tools/st-worldbook-manager/components/WorldbookManagerDialog.vue")
);
const props = defineProps<{
  modelValue: any;
  agent?: any;
  mode: "create" | "edit";
  initialLocation?: AgentEditorLocation;
}>();
const updateAssets = inject<(assets: AgentAsset[]) => void>(
  "agent-update-assets",
  (assets) => {
    props.modelValue.assets = assets;
  }
);
// The lobby can open before chat has initialized the synchronous media URLs.
void initAgentAssetCache().catch(() => {
  /* The cache owner already reported the error. */
});
const containerRef = ref<HTMLElement>();
const { width: containerWidth } = useElementSize(containerRef);
const isMobileMode = computed(() => containerWidth.value < 640);
const isCompact = computed(() => containerWidth.value < 960);
const activeSection = ref<AgentEditorSectionId>("character.identity");
type PromptTab = "presetMessages" | "greetings";
const promptTabs: { label: string; value: PromptTab }[] = [
  { label: "预设消息", value: "presetMessages" },
  { label: "开局消息", value: "greetings" },
];
const promptTab = ref<PromptTab>("presetMessages");
watch(
  promptTab,
  () => {
    const content = containerRef.value?.querySelector<HTMLElement>(
      '[data-active-section="character.prompts"]'
    );
    if (content) content.scrollTop = 0;
  },
  { flush: "post" }
);
const activeWorkspace = computed(() => activeSection.value.split(".")[0]);
const currentSection = computed(() =>
  agentEditSections.find((s) => s.id === activeSection.value)!
);
const visitedSections = ref(
  new Set<AgentEditorSectionId>([activeSection.value])
);
const rememberedSections = new Map<string, AgentEditorSectionId>();
type SectionInstance = ComponentPublicInstance & {
  revealSetting?: (id: string) => Promise<string | void> | string | void;
};
const sectionRefs = new Map<AgentEditorSectionId, SectionInstance>();
const searchQuery = ref("");
const approvalDialogVisible = ref(false);
const targetToolId = ref<string>();
let pendingLocation: AgentEditorLocation | undefined;
let navigationVersion = 0;
let highlightTimer: ReturnType<typeof setTimeout> | undefined;
let highlightedElement: HTMLElement | undefined;
function clearHighlight() {
  clearTimeout(highlightTimer);
  highlightedElement?.classList.remove("setting-highlight");
  highlightedElement = undefined;
}
onBeforeUnmount(clearHighlight);
async function revealPending() {
  const location = pendingLocation;
  if (!location?.settingId || location.sectionId !== activeSection.value)
    return;
  const version = navigationVersion;
  const id =
    (await sectionRefs
      .get(location.sectionId)
      ?.revealSetting?.(location.settingId)) ?? location.settingId;
  await nextTick();
  if (version !== navigationVersion) return;
  const targets = containerRef.value?.querySelectorAll<HTMLElement>(
    ".editor-section-content:not([hidden]) [data-setting-id]"
  );
  const target = Array.from(targets ?? []).find(
    (el) => el.dataset.settingId === id
  );
  if (!target) return;
  pendingLocation = undefined;
  clearHighlight();
  const pane = target.closest<HTMLElement>(".editor-section-content");
  target.scrollIntoView({
    behavior: "smooth",
    block: pane && target.offsetHeight > pane.clientHeight ? "start" : "center",
  });
  if (location.sectionId.startsWith("abilities.")) {
    const control =
      target.querySelector<HTMLElement>(":scope > summary") ??
      target.querySelector<HTMLElement>(
        'input:checked:not([disabled]), [role="switch"]:not([disabled])'
      ) ??
      target.querySelector<HTMLElement>(
        'input:not([disabled]):not([type="hidden"]), button:not([disabled]), [tabindex="0"]'
      );
    if (!control) target.tabIndex = -1;
    (control ?? target).focus({ preventScroll: true });
  }
  highlightedElement = target;
  target.classList.add("setting-highlight");
  highlightTimer = setTimeout(clearHighlight, 2000);
}
async function navigateTo(location: AgentEditorLocation) {
  if (!agentEditSections.some((s) => s.id === location.sectionId)) return;
  navigationVersion++;
  clearHighlight();
  activeSection.value = location.sectionId;
  targetToolId.value =
    location.sectionId === "abilities.tools" &&
    location.settingId?.startsWith("tool.")
      ? location.settingId.slice("tool.".length)
      : undefined;
  if (location.sectionId === "character.prompts") {
    if (location.settingId === "greetings") promptTab.value = "greetings";
    if (
      location.settingId === "presetMessages" ||
      location.settingId === "displayPresetCount"
    ) {
      promptTab.value = "presetMessages";
    }
  }
  rememberedSections.set(activeWorkspace.value, location.sectionId);
  visitedSections.value.add(location.sectionId);
  pendingLocation = targetToolId.value ? undefined : location;
  await nextTick();
  await revealPending();
}
function openWorkspace(id: string) {
  const sectionId =
    rememberedSections.get(id) ??
    agentEditSections.find((s) => s.id.startsWith(id + "."))!.id;
  void navigateTo({ sectionId });
}
provide(agentEditorNavigationKey, { activeSection, navigateTo });
const userProfileStore = useUserProfileStore();
const { currentModel, currentProviderType } = useAgentModelContext(
  () => props.modelValue
);
const { getSupportedParameters } = useLlmProfiles();
const editorContext = computed(() => ({
  parameters: props.modelValue.parameters ?? {},
  supportedParameters: currentProviderType.value
    ? getSupportedParameters(currentProviderType.value)
    : { temperature: true, maxTokens: true },
  providerType: currentProviderType.value,
  modelId: props.modelValue.modelId,
  capabilities: currentModel.value?.capabilities,
}));

const userProfileDialogVisible = ref(false);
const worldbookManagerVisible = ref(false);
const assetsDialogVisible = ref(false);
const virtualTimeEnabled = computed({
  get: () => !!props.modelValue.virtualTimeConfig,
  set: (enabled) => {
    if (enabled) {
      if (!props.modelValue.virtualTimeConfig) {
        props.modelValue.virtualTimeConfig = {
          virtualBaseTime: new Date().toISOString(),
          realBaseTime: new Date().toISOString(),
          timeScale: 1.0,
        };
      }
    } else {
      props.modelValue.virtualTimeConfig = null;
    }
  },
});

const effectiveUserProfile = computed(() => {
  return userProfileStore.getEffectiveProfile(props.modelValue.userProfileId);
});

provide("agent-edit-form", props.modelValue);
provide("agent-instance", props.agent);
provide("mode", props.mode);

provide("user-profile-dialog-visible", userProfileDialogVisible);
provide("worldbook-manager-visible", worldbookManagerVisible);
provide("assets-dialog-visible", assetsDialogVisible);
provide("virtual-time-enabled", virtualTimeEnabled);

const moduleSections = computed(() =>
  toolPresentationRegistry.getAgentConfigSections().map((section) => ({
    ...section,
    view: sectionView(section.component),
  }))
);
const searchIndex = computed(() =>
  agentEditSections.flatMap((section) => {
    const workspace = agentEditWorkspaces.find((w) =>
      section.id.startsWith(w.id + ".")
    )!;
    const items: AgentEditItem[] = [
      ...section.items,
      ...moduleSections.value
        .filter((m) => m.targetSectionId === section.id)
        .map((m) => ({ id: m.id, label: m.title, keywords: m.keywords })),
    ];
    return items
      .filter((item) => {
        if ("parameterKey" in item && item.parameterKey)
          return isEditorParameterVisible(
            item.parameterKey,
            editorContext.value
          );
        if (item.id === "parameters.safetySettings")
          return isSafetySettingsVisible(editorContext.value);
        if (
          item.id === "parameters.advanced" ||
          item.id === "parameters.special"
        )
          return parameterConfigs.some(
            (c) =>
              c.group === item.id.split(".")[1] &&
              isEditorParameterVisible(c.key, editorContext.value)
          );
        return true;
      })
      .map((item) => ({
        ...item,
        sectionId: section.id,
        value: workspace.label + " / " + section.label + " / " + item.label,
      }));
  })
);
type SearchResult = {
  value: string;
  id: string;
  sectionId: AgentEditorSectionId;
};
function querySearch(query: string, cb: (results: SearchResult[]) => void) {
  const q = query.trim().toLowerCase();
  const results = q
    ? searchIndex.value.filter((i) =>
        (i.value + " " + i.keywords + " " + i.id).toLowerCase().includes(q)
      )
    : [];
  if (q && /审批模型|approval model|全局审批/.test(q))
    results.push({
      id: "globalApproval",
      label: "审批模型设置（全局）",
      keywords: "",
      value: "全局 / 审批模型设置",
      sectionId: "abilities.execution",
    });
  cb(results);
}
function selectSearch(item: SearchResult) {
  searchQuery.value = "";
  if (item.id === "globalApproval") approvalDialogVisible.value = true;
  else void navigateTo({ sectionId: item.sectionId, settingId: item.id });
}
watch(
  () => props.initialLocation,
  (location) => {
    if (location) void navigateTo(location);
  },
  { immediate: true }
);
defineExpose({
  navigateTo,
  userProfileDialogVisible,
  worldbookManagerVisible,
  assetsDialogVisible,
});
</script>
<template>
  <div
    ref="containerRef"
    class="agent-editor"
    data-testid="agent-editor"
    :class="{ 'compact-mode': isCompact, 'mobile-mode': isMobileMode }"
  >
    <div class="editor-header">
      <slot name="header-prefix" /><el-autocomplete
        v-model="searchQuery"
        :fetch-suggestions="querySearch"
        :teleported="false"
        placeholder="搜索全部设置"
        clearable
        class="search-input"
        aria-label="搜索智能体设置"
        @select="selectSearch"
        ><template #prefix><SearchIcon :size="16" /></template></el-autocomplete
      ><slot name="header-actions" />
    </div>
    <div v-if="isMobileMode" class="compact-navigation">
      <el-select
        :model-value="activeWorkspace"
        :teleported="false"
        aria-label="设置工作区"
        @update:model-value="openWorkspace"
        ><el-option
          v-for="w in agentEditWorkspaces"
          :key="w.id"
          :label="w.label"
          :value="w.id"
      /></el-select>
      <el-select
        :model-value="activeSection"
        :teleported="false"
        aria-label="设置分区"
        @update:model-value="
          (sectionId: AgentEditorSectionId) => navigateTo({ sectionId })
        "
        ><el-option
          v-for="s in agentEditSections.filter((s) =>
            s.id.startsWith(activeWorkspace + '.')
          )"
          :key="s.id"
          :label="s.label"
          :value="s.id"
      /></el-select>
    </div>
    <div class="editor-main">
      <nav v-if="!isMobileMode" class="editor-sidebar" aria-label="智能体设置">
        <div
          v-for="w in agentEditWorkspaces"
          :key="w.id"
          class="workspace-group"
        >
          <button
            class="workspace-button"
            :class="{ active: activeWorkspace === w.id }"
            :aria-expanded="activeWorkspace === w.id"
            :data-workspace-id="w.id"
            @click="openWorkspace(w.id)"
          >
            <component :is="w.icon" :size="17" /><span>{{ w.label }}</span
            ><ChevronDown
              :size="14"
              class="workspace-chevron"
              :class="{ expanded: activeWorkspace === w.id }"
            />
          </button>
          <div v-if="activeWorkspace === w.id" class="section-links">
            <button
              v-for="s in agentEditSections.filter((s) =>
                s.id.startsWith(w.id + '.')
              )"
              :key="s.id"
              class="section-button"
              :class="{ active: activeSection === s.id }"
              :aria-current="activeSection === s.id ? 'page' : undefined"
              data-testid="agent-editor-section"
              :data-section-id="s.id"
              @click="navigateTo({ sectionId: s.id })"
            >
              {{ s.label }}
            </button>
          </div>
        </div>
      </nav>
      <div class="editor-body">
        <div v-if="activeWorkspace !== 'abilities'" class="section-heading">
          <span>{{
            agentEditWorkspaces.find((w) => w.id === activeWorkspace)?.label
          }}</span>
          <h2>{{ currentSection.label }}</h2>
          <el-segmented
            v-if="activeSection === 'character.prompts'"
            v-model="promptTab"
            class="prompt-tabs"
            :options="promptTabs"
            aria-label="提示词与开场"
          />
        </div>
        <el-form
          class="editor-form"
          :model="modelValue"
          :label-width="isMobileMode ? 'auto' : '120px'"
          :label-position="isMobileMode ? 'top' : 'left'"
          @submit.prevent
        >
          <div
            v-for="id in visitedSections"
            :key="id"
            :hidden="activeSection !== id"
            class="editor-section-content"
            :data-active-section="id"
          >
            <component
              :is="views[id]"
              :ref="
                (el: any) => {
                  if (el) sectionRefs.set(id, el);
                  else sectionRefs.delete(id);
                }
              "
              v-bind="
                id === 'interaction.visual'
                  ? { modelValue: modelValue.visualGuideline }
                  : id === 'abilities.tools'
                    ? { targetToolId }
                    : id === 'character.prompts'
                      ? { showGreetings: promptTab === 'greetings' }
                      : id === 'model.generation' || id === 'model.context'
                        ? { page: id }
                        : {}
              "
              @update:model-value="
                (value: string | undefined) => {
                  if (id === 'interaction.visual')
                    modelValue.visualGuideline = value;
                }
              "
              @vue:mounted="revealPending"
            />
            <UserProfileSection v-if="id === 'character.identity'" />
            <div
              v-for="m in moduleSections.filter(
                (m) => m.targetSectionId === id
              )"
              :key="m.id"
              :data-setting-id="m.id"
            >
              <component
                :is="m.view"
                :model-value="modelValue.moduleConfig?.[m.moduleId]"
                :agent="modelValue"
                @vue:mounted="revealPending"
                @update:model-value="
                  (value: JsonValue) => {
                    modelValue.moduleConfig = {
                      ...modelValue.moduleConfig,
                      [m.moduleId]: value,
                    };
                  }
                "
              />
            </div>
          </div>
        </el-form>
      </div>
    </div>

    <EditUserProfileDialog
      :visible="userProfileDialogVisible"
      :profile="effectiveUserProfile"
      @update:visible="userProfileDialogVisible = $event"
    />

    <WorldbookManagerDialog v-model:visible="worldbookManagerVisible" />

    <AgentAssetsDialog
      v-if="modelValue.id"
      v-model="assetsDialogVisible"
      :assets="modelValue.assets"
      @update:assets="updateAssets"
      v-model:asset-groups="modelValue.assetGroups"
      :agent-id="modelValue.id"
      :agent-name="modelValue.displayName || modelValue.name"
    />
    <ApprovalSettingsDialog v-model="approvalDialogVisible" />
  </div>
</template>
<style scoped>
.agent-editor {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--text-color);
  container-type: inline-size;
}
.editor-header {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border-color);
  flex-shrink: 0;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
}
.search-input {
  width: 100%;
  max-width: 440px;
}
.editor-main {
  flex: 1;
  min-height: 0;
  display: flex;
}
.editor-sidebar {
  width: 216px;
  box-sizing: border-box;
  flex-shrink: 0;
  padding: 16px 10px;
  border-right: 1px solid var(--border-color);
  overflow-y: auto;
  background: var(--sidebar-bg);
}
.workspace-group + .workspace-group {
  margin-top: 6px;
}
.workspace-button,
.section-button {
  width: 100%;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-color-secondary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.15s,
    color 0.15s;
}
.workspace-button {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px;
  font-weight: 500;
}
.workspace-button span {
  flex: 1;
}
.workspace-chevron {
  transform: rotate(-90deg);
}
.workspace-chevron.expanded {
  transform: none;
}
.workspace-button.active {
  color: var(--text-color);
}
.section-links {
  padding: 2px 0 8px 27px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.section-button {
  padding: 9px 10px;
}
.section-button.active {
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary), transparent 90%);
  font-weight: 500;
}
.workspace-button:hover,
.section-button:hover {
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary), transparent 94%);
}
.workspace-button:focus-visible,
.section-button:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
}
.editor-body {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.section-heading {
  padding: 18px 28px 14px;
  border-bottom: 1px solid var(--border-color);
}
.section-heading > span {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.section-heading h2 {
  font-size: 18px;
  font-weight: 600;
  margin: 5px 0 0;
}
.prompt-tabs {
  margin-top: 12px;
}
.editor-form {
  flex: 1;
  min-height: 0;
  display: flex;
}
.editor-section-content {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  padding: 24px 28px;
}
.editor-section-content[data-active-section^="abilities."] {
  padding: 16px 20px;
}
.editor-section-content[hidden] {
  display: none;
}
.compact-mode .editor-sidebar {
  width: 176px;
  padding: 12px 6px;
}
.compact-mode .section-links {
  padding-left: 20px;
}
.compact-navigation {
  position: relative;
  z-index: 1;
  display: flex;
  gap: 8px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border-color);
}
.compact-navigation > * {
  flex: 1;
  min-width: 0;
}
.mobile-mode .editor-header {
  padding: 10px 16px;
}
.mobile-mode .section-heading {
  padding: 12px 16px;
}
.mobile-mode .editor-section-content {
  padding: 16px;
}
:deep([data-setting-id]) {
  scroll-margin: 16px;
}
:deep(.setting-highlight) {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--el-color-primary), transparent 92%);
}
:deep(.form-hint),
:deep(.setting-hint) {
  font-size: 12px;
  color: var(--text-color-secondary);
  line-height: 1.6;
  margin: 6px 0 12px;
}
:deep(.form-hint-with-action) {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  font-size: 12px;
  color: var(--text-color-secondary);
}
</style>
