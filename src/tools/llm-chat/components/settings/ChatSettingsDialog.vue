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

<template>
  <BaseDialog
    :model-value="props.visible"
    @update:model-value="(val: any) => emit('update:visible', val)"
    title="聊天设置"
    :width="dialogWidth"
    height="calc(100vh - clamp(64px, 13vh, 100px))"
    :close-on-backdrop-click="false"
    :before-close="beforeClose"
    dialog-class="chat-settings-dialog"
    @close="handleClosed"
  >
    <template #header>
      <div class="settings-header" :inert="closing || isLoadingSettings">
        <button
          ref="navigationToggle"
          type="button"
          class="settings-navigation-toggle"
          aria-label="设置分页"
          aria-controls="chat-settings-navigation"
          :aria-expanded="navigationOpen"
          @click="toggleNavigation"
        >
          <Menu :size="20" />
        </button>
        <h3 class="settings-title">聊天设置</h3>
        <div
          class="settings-search"
          @focusout="onSearchBlur"
          @keydown="onSearchKey"
        >
          <el-icon><Search /></el-icon>
          <input
            v-model="searchQuery"
            placeholder="搜索设置项"
            aria-label="搜索设置项"
            role="combobox"
            aria-controls="chat-setting-results"
            :aria-expanded="showResults"
            :aria-activedescendant="
              showResults && results.length
                ? 'setting-hit-' + selected
                : undefined
            "
            @focus="openSearch"
            @input="
              searchOpen = true;
              selected = 0;
            "
          />
          <button
            v-if="searchQuery"
            type="button"
            aria-label="清空搜索"
            @click="searchQuery = ''"
          >
            ×
          </button>
          <div
            v-if="showResults"
            class="results"
            role="listbox"
            id="chat-setting-results"
            ref="resultsRef"
          >
            <div v-if="!results.length" class="no-results">没有匹配的设置</div>
            <button
              v-for="(entry, i) in results"
              :key="i"
              :id="'setting-hit-' + i"
              role="option"
              :aria-selected="i === selected"
              tabindex="-1"
              @mousedown.prevent
              @click="reveal(entry)"
            >
              <strong>{{ entry.label }}</strong
              ><span>{{ entry.path }}</span
              ><span v-if="entry.hint" class="condition">{{ entry.hint }}</span>
            </button>
          </div>
        </div>
      </div>
    </template>

    <template #content>
      <div
        class="settings-container"
        :class="{ 'navigation-open': navigationOpen }"
        :inert="closing || isLoadingSettings"
      >
        <div
          v-if="navigationOpen"
          class="settings-navigation-backdrop"
          aria-hidden="true"
          @click="closeNavigation(true)"
        />
        <aside class="settings-sidebar">
          <nav
            id="chat-settings-navigation"
            ref="navigation"
            aria-label="聊天设置分页"
            @keydown.esc="onNavigationEscape"
          >
            <section v-for="group in groups" :key="group.title">
              <h3>{{ group.title }}</h3>
              <button
                v-for="page in group.pages"
                :key="pageId(page)"
                type="button"
                :aria-label="page.title"
                :title="page.title"
                :aria-current="pageId(page) === activeTab ? 'page' : undefined"
                @click="selectPage(pageId(page))"
              >
                <el-icon><component :is="page.icon" /></el-icon>
                <span>{{ page.title }}</span>
              </button>
            </section>
          </nav>
        </aside>
        <main
          v-if="activePage"
          ref="scrollContainerRef"
          class="settings-content"
          :data-section-id="pageId(activePage)"
        >
          <h2>{{ activePage.title }}</h2>
          <MessageAppearancePreview
            v-if="activeTab === '消息外观'"
            :prefs="localSettings.uiPreferences"
            class="message-example"
          />
          <el-form :model="localSettings" label-position="left" @submit.prevent>
            <SettingListRenderer
              :key="activeTab"
              ref="renderer"
              paired
              :items="activePage.items"
              :settings="localSettings"
              v-model:active-groups="activeGroupCollapses"
              :highlighted-item-id="highlightedItemId"
              @update:settings="handleSettingsUpdate"
              @action="handleAction"
            />
          </el-form>
        </main>
      </div>
    </template>

    <template #footer>
      <div
        class="settings-footer-content"
        :inert="closing || isLoadingSettings"
      >
        <el-button @click="handleReset">
          <el-icon><RefreshLeft /></el-icon>
          恢复默认
        </el-button>
        <div class="footer-actions">
          <span class="auto-save-indicator" :class="saveStatus">
            <template v-if="saveStatus === 'saving'">
              <el-icon class="is-loading"><Loading /></el-icon>
              <span>自动保存中...</span>
            </template>
            <template v-else-if="saveStatus === 'success' && lastSaveTime">
              <el-icon><SuccessFilled /></el-icon>
              <span>已于 {{ lastSaveTime }} 保存</span>
            </template>
            <template v-else-if="saveStatus === 'error'">
              <el-icon><CircleClose /></el-icon>
              <span>{{ saveError || "保存失败，请保留当前编辑并重试" }}</span>
            </template>
          </span>
          <el-button
            v-if="saveStatus === 'error'"
            @click="
              autoSave();
              autoSave.flush();
            "
            >重试保存</el-button
          >
          <el-button @click="reloadSettings">重新加载</el-button>
          <el-button @click="handleClose">关闭</el-button>
        </div>
      </div>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { ref, watch, nextTick, computed, onUnmounted } from "vue";
import { ElMessageBox, ElForm, ElButton, ElIcon } from "element-plus";
import { Menu } from "lucide-vue-next";
import { set, debounce } from "lodash-es";
import {
  RefreshLeft,
  Loading,
  Search,
  SuccessFilled,
  CircleClose,
} from "@element-plus/icons-vue";

import { open } from "@/platform/native/dialog";
import { invoke } from "@/platform/native/core";

import BaseDialog from "@/components/common/BaseDialog.vue";
import SettingListRenderer from "@/components/common/SettingListRenderer.vue";
import { customMessage } from "@/utils/customMessage";
import { useChatSettings } from "../../composables/settings/useChatSettings";
import { type ChatSettings } from "../../../../shared/chat/types/settings";
import { DEFAULT_SETTINGS } from "../../../../shared/chat/default-settings";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { INHERIT_TOOL_DISPLAY, settingsConfig } from "./settingsConfig";
import { getPluginSettingsSections } from "../../composables/settings/usePluginSettings";
import { groupPages, pageId, searchSettings } from "./settingsNavigation";
import MessageAppearancePreview from "./MessageAppearancePreview.vue";

const errorHandler = createModuleErrorHandler("ChatSettingsDialog");
// 合并静态配置与插件配置
const dialogWidth = "min(1120px, 96vw)";

interface Props {
  visible: boolean;
}

interface Emits {
  (e: "update:visible", value: boolean): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();

const { settings, revision, loadSettings, saveDraft, resetSettings, isLoaded } =
  useChatSettings();

const localSettings = ref<ChatSettings>(
  JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
);

const isLoadingSettings = ref(false);
const closing = ref(false);
const draftRevision = ref<string | null>(null);
const saveError = ref("");
let editorWrites: Promise<unknown> = Promise.resolve();
let editorEpoch = 0;
const activeGroupCollapses = ref<string[]>([]);
const saveStatus = ref<"idle" | "saving" | "success" | "error">("idle");
const lastSaveTime = ref("");
const highlightedItemId = ref("");

const loadLocalSettings = async () => {
  isLoadingSettings.value = true;
  try {
    if (!isLoaded.value) {
      await loadSettings();
    }
    localSettings.value = JSON.parse(JSON.stringify(settings.value));
    draftRevision.value = revision.value;
    saveError.value = "";
    editorEpoch++;
  } catch (error) {
    saveError.value =
      error instanceof Error ? error.message : "聊天设置加载失败，请重新加载";
    saveStatus.value = "error";
    errorHandler.error(error as Error, "聊天设置加载失败");
  } finally {
    await nextTick();
    isLoadingSettings.value = false;
  }
};

const handleSettingsUpdate = (newSettings: ChatSettings) => {
  const display = newSettings.uiPreferences.toolDisplay;
  if (display) {
    for (const key of ["tool", "record", "failure"] as const) {
      const selection: unknown = display[key];
      if (selection === INHERIT_TOOL_DISPLAY) delete display[key];
    }
  }
  localSettings.value = newSettings;
};

watch(
  () => localSettings.value.shortcuts.send,
  (sendKey) => {
    localSettings.value.shortcuts.newLine =
      sendKey === "ctrl+enter" ? "enter" : "shift+enter";
  }
);

const autoSave = debounce(async () => {
  if (isLoadingSettings.value) return;
  const input: ChatSettings = JSON.parse(JSON.stringify(localSettings.value));
  const epoch = editorEpoch;
  const task = editorWrites
    .catch(() => {})
    .then(async () => {
      if (epoch !== editorEpoch) return;
      saveStatus.value = "saving";
      if (!draftRevision.value)
        throw new Error("聊天设置尚未加载，请重新加载后保存");
      const receipt = await saveDraft(input, draftRevision.value);
      if (epoch !== editorEpoch) return;
      draftRevision.value = receipt.revision;
      saveError.value = "";
      saveStatus.value = "success";
      lastSaveTime.value = new Date().toLocaleTimeString();
    });
  editorWrites = task;
  try {
    await task;
  } catch (error) {
    if (epoch !== editorEpoch) return;
    errorHandler.error(error as Error, "自动保存设置失败");
    saveError.value =
      error instanceof Error ? error.message : "保存失败，请保留当前编辑并重试";
    saveStatus.value = "error";
  }
}, 500);

const reloadSettings = async () => {
  try {
    await ElMessageBox.confirm(
      "重新加载会替换当前编辑内容，是否继续？",
      "重新加载聊天设置",
      { lockScroll: false }
    );
    isLoadingSettings.value = true;
    autoSave.cancel();
    await editorWrites.catch(() => {});
    editorEpoch++;
    await loadSettings(true);
    await loadLocalSettings();
    saveStatus.value = "idle";
  } catch (error) {
    if (error instanceof Error) {
      errorHandler.error(error, "重新加载聊天设置失败");
      saveError.value = error.message;
      saveStatus.value = "error";
    }
  } finally {
    isLoadingSettings.value = false;
  }
};

watch(
  localSettings,
  () => {
    if (isLoadingSettings.value) return;
    if (saveStatus.value === "success" || saveStatus.value === "error") {
      saveStatus.value = "idle";
    }
    autoSave();
  },
  { deep: true }
);

// 所有关闭入口先提交最后一次修改，避免重开时用旧配置覆盖草稿。
async function beforeClose() {
  if (closing.value || isLoadingSettings.value) return false;
  closing.value = true;
  try {
    await nextTick();
    await autoSave.flush();
    if (saveStatus.value !== "error") return true;
    return await ElMessageBox.confirm(
      "当前修改尚未保存，放弃修改并关闭？",
      "保存失败",
      {
        confirmButtonText: "放弃修改",
        cancelButtonText: "继续编辑",
        lockScroll: false,
        type: "warning",
      }
    ).then(
      () => true,
      () => false
    );
  } finally {
    closing.value = false;
  }
}
async function handleClose() {
  if (await beforeClose()) emit("update:visible", false);
}

const handleReset = async () => {
  try {
    await ElMessageBox.confirm("确定要恢复默认设置吗？", "确认", {
      confirmButtonText: "确定",
      cancelButtonText: "取消",
      type: "warning",
      lockScroll: false,
    });

    isLoadingSettings.value = true;
    autoSave.cancel();
    await editorWrites.catch(() => {});
    editorEpoch++;
    await resetSettings(draftRevision.value ?? undefined);

    await loadLocalSettings();
    saveStatus.value = "idle";
    customMessage.success("已恢复默认设置");
  } catch (error) {
    if (error instanceof Error) {
      errorHandler.error(error, "恢复默认设置失败");
      saveError.value = error.message;
      saveStatus.value = "error";
    }
  } finally {
    isLoadingSettings.value = false;
  }
};

// --- Action Handlers ---
const handleSelectFFmpegPath = async () => {
  try {
    const selected = await open({
      multiple: false,
      title: "选择 FFmpeg 可执行文件",
      filters: [
        {
          name: "FFmpeg Executable",
          extensions: ["exe", "bin", "*"], // Windows exe, others
        },
      ],
    });

    if (selected && typeof selected === "string") {
      // 验证路径
      const isValid = await invoke("check_ffmpeg_availability", {
        path: selected,
      });
      if (isValid) {
        set(localSettings.value, "transcription.ffmpegPath", selected);
        customMessage.success("FFmpeg 路径设置成功");
      } else {
        customMessage.error("无效的 FFmpeg 可执行文件，请检查路径");
      }
    }
  } catch (error) {
    errorHandler.error(error as Error, "选择 FFmpeg 路径失败");
  }
};

const actionRegistry: Record<string, () => void> = {
  selectFFmpegPath: handleSelectFFmpegPath,
};

const handleAction = (actionName: string) => {
  if (actionRegistry[actionName]) {
    actionRegistry[actionName]();
  }
};

const handleClosed = () => {
  saveStatus.value = "idle";
};

const groups = computed(() =>
  groupPages(settingsConfig, getPluginSettingsSections().value)
);
const pages = computed(() => groups.value.flatMap((group) => group.pages));
const activeTab = ref("消息外观");
const activePage = computed(() =>
  pages.value.find((section) => pageId(section) === activeTab.value)
);
const navigationOpen = ref(false);
const navigation = ref<HTMLElement>();
const navigationToggle = ref<HTMLButtonElement>();
const scrollContainerRef = ref<HTMLElement>();
const renderer = ref<InstanceType<typeof SettingListRenderer>>();
const searchQuery = ref("");
const searchOpen = ref(false);
const resultsRef = ref<HTMLElement>();
const results = computed(() =>
  searchSettings(groups.value, localSettings.value, searchQuery.value)
);
const selected = ref(0);
const showResults = computed(
  () => searchOpen.value && !!searchQuery.value.trim()
);
let highlightTimer: ReturnType<typeof setTimeout> | undefined;
let highlightedField: HTMLElement | undefined;
function clearHighlight() {
  clearTimeout(highlightTimer);
  highlightedItemId.value = "";
  highlightedField?.classList.remove("search-highlight");
  highlightedField = undefined;
}
function goTo(id: string) {
  activeTab.value = id;
  clearHighlight();
  searchOpen.value = false;
  if (scrollContainerRef.value) scrollContainerRef.value.scrollTop = 0;
}
function closeNavigation(restoreFocus = false) {
  if (!navigationOpen.value) return;
  navigationOpen.value = false;
  if (restoreFocus && navigationToggle.value?.getClientRects().length)
    navigationToggle.value.focus();
}
async function toggleNavigation() {
  if (navigationOpen.value) {
    closeNavigation(true);
    return;
  }
  searchOpen.value = false;
  navigationOpen.value = true;
  await nextTick();
  navigation.value
    ?.querySelector<HTMLButtonElement>('[aria-current="page"]')
    ?.focus();
}
function onNavigationEscape(event: KeyboardEvent) {
  if (!navigationOpen.value) return;
  event.stopPropagation();
  closeNavigation(true);
}
function selectPage(id: string) {
  goTo(id);
  closeNavigation(true);
}
function openSearch() {
  closeNavigation();
  searchOpen.value = true;
}
async function reveal(entry: ReturnType<typeof searchSettings>[number]) {
  const term = searchQuery.value.replace(/\s/g, "");
  goTo(entry.page);
  searchQuery.value = "";
  await nextTick();
  navigation.value
    ?.querySelector('[aria-current="page"]')
    ?.scrollIntoView({ block: "nearest" });
  await renderer.value?.revealSetting(entry.id);
  await nextTick();
  if (activeTab.value !== entry.page) return;
  const root = scrollContainerRef.value;
  const row = root?.querySelector<HTMLElement>(
    '[data-setting-id="' + CSS.escape(entry.id) + '"]'
  );
  if (!root || !row) return;
  // 等折叠区展开后再取坐标，避免滚动被折叠时的高度截断。
  await new Promise(requestAnimationFrame);
  const panel = row.closest(".el-collapse-item__wrap");
  if (panel)
    await Promise.allSettled(
      panel.getAnimations().map((animation) => animation.finished)
    );
  if (!row.isConnected || activeTab.value !== entry.page) return;
  const field =
    entry.id === "sidebarPortraits"
      ? Array.from(
          row.querySelectorAll<HTMLElement>("[data-portrait-field]")
        ).find((el) => el.dataset.portraitField?.includes(term))
      : undefined;
  const target = field ?? row;
  const top =
    target.getBoundingClientRect().top -
    root.getBoundingClientRect().top +
    root.scrollTop;
  const preview = root.querySelector(
    ".message-example, .portrait-settings .preview-column"
  );
  const offset =
    preview &&
    getComputedStyle(preview).position === "sticky" &&
    (preview.matches(".message-example") ||
      preview.clientWidth > root.clientWidth * 0.7)
      ? preview.clientHeight
      : 0;
  root.scrollTop =
    top -
    Math.max(
      (field || entry.id !== "sidebarPortraits" ? offset : 0) + 12,
      (root.clientHeight + offset - target.clientHeight) / 2
    );
  clearHighlight();
  if (field) {
    highlightedField = field;
    field.classList.add("search-highlight");
  } else highlightedItemId.value = entry.id;
  highlightTimer = setTimeout(clearHighlight, 1800);
}
function onSearchBlur(e: FocusEvent) {
  if (
    !(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)
  )
    searchOpen.value = false;
}
function onSearchKey(e: KeyboardEvent) {
  if (e.isComposing || !showResults.value) return;
  if (e.key === "Escape") {
    e.stopPropagation();
    e.preventDefault();
    searchOpen.value = false;
    return;
  }
  if (!results.value.length) return;
  if (e.key === "Enter") {
    e.preventDefault();
    void reveal(results.value[selected.value] ?? results.value[0]);
    return;
  }
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  e.preventDefault();
  selected.value =
    (selected.value + (e.key === "ArrowDown" ? 1 : -1) + results.value.length) %
    results.value.length;
  nextTick(() =>
    resultsRef.value
      ?.querySelector("[aria-selected=true]")
      ?.scrollIntoView({ block: "nearest" })
  );
}
watch(activePage, (page) => {
  if (!page) goTo("消息外观");
});
onUnmounted(() => {
  clearHighlight();
  void autoSave.flush();
});
watch(
  () => props.visible,
  async (visible) => {
    if (visible) {
      isLoadingSettings.value = true;
      saveStatus.value = "idle";
      searchQuery.value = "";
      closeNavigation();
      goTo("消息外观");
      await editorWrites.catch(() => {});
      await loadLocalSettings();
    }
  },
  { immediate: true }
);
</script>
<style scoped>
:global(.chat-settings-dialog) {
  container: chat-settings / inline-size;
}
:global(.chat-settings-dialog > .dialog-header) {
  gap: 12px;
  position: relative;
  z-index: 7;
}
:global(.chat-settings-dialog > .dialog-header > .dialog-close-btn) {
  flex-shrink: 0;
}
:global(.chat-settings-dialog > .dialog-content) {
  overflow: hidden;
}
.settings-container {
  display: grid;
  grid-template-columns: clamp(172px, 22%, 240px) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  position: relative;
  height: 100%;
  min-height: 0;
  color: var(--text-color);
}
.settings-header {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 16px;
}
.settings-title {
  margin: 0;
  color: var(--text-color);
  font-size: 18px;
  font-weight: 500;
  white-space: nowrap;
}
.settings-navigation-toggle,
.settings-navigation-backdrop {
  display: none;
}
.settings-sidebar {
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-color);
  padding-right: 14px;
}
.settings-search {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 0;
  padding: 0 10px;
  background: var(--input-bg);
  border: 1px solid var(--border-color);
  border-radius: 7px;
  min-height: 34px;
  color: var(--text-color-secondary);
}
.settings-search:focus-within {
  border-color: var(--el-color-primary);
}
.settings-search input,
.settings-search button,
.settings-navigation-toggle,
.settings-sidebar button {
  color: inherit;
  background: transparent;
  font: inherit;
  border: 0;
}
.settings-search input {
  width: 100%;
  outline: 0;
  min-width: 0;
  font-size: 13px;
}
.settings-sidebar nav,
.settings-content,
.results {
  overflow-y: auto;
  scrollbar-gutter: stable;
}
.settings-sidebar button,
.settings-search button,
.settings-navigation-toggle {
  cursor: pointer;
  padding: 0;
}
.settings-sidebar h3 {
  font-size: 12px;
  color: var(--text-color-secondary);
  font-weight: 500;
  margin: 14px 10px 5px;
}
.settings-sidebar nav button,
.results button {
  display: flex;
  align-items: center;
  gap: 10px;
  text-align: left;
  font-size: 14px;
  width: 100%;
  padding: 8px 10px;
  border-radius: 6px;
  overflow-wrap: anywhere;
}
.settings-sidebar button:hover,
.settings-navigation-toggle:hover {
  background: color-mix(in srgb, var(--el-color-primary) 8%, transparent);
}
.settings-sidebar button[aria-current],
.results button[aria-selected="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 14%, transparent);
  color: var(--el-color-primary);
}
.results {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  padding: 6px;
  z-index: 10;
  background: var(--floating-container-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: 1px solid var(--border-color);
  border-radius: 8px;
  width: 100%;
  box-sizing: border-box;
  max-height: 48vh;
  box-shadow: var(--el-box-shadow-light);
}
.results button {
  display: grid;
  gap: 3px;
  line-height: 1.5;
  color: var(--text-color);
}
.results span,
.no-results {
  font-size: 12px;
  color: var(--text-color-secondary);
}
.results .condition {
  color: var(--el-color-primary);
}
.no-results {
  padding: 10px;
}
.settings-content {
  padding: 0 14px 18px 24px;
  min-height: 0;
  container: settings-page / inline-size;
}
.settings-content h2 {
  margin: 2px 6px 14px;
  font-size: 19px;
  font-weight: 600;
}
@media (min-height: 540px) {
  .message-example {
    position: sticky;
    top: 0;
    z-index: 4;
    backdrop-filter: blur(var(--ui-blur));
    background: var(--floating-card-bg);
  }
}
@container chat-settings (max-width: 780px) {
  :global(.chat-settings-dialog > .dialog-header),
  :global(.chat-settings-dialog > .dialog-content),
  :global(.chat-settings-dialog > .dialog-footer) {
    padding: 12px;
  }
  .settings-header {
    gap: 8px;
  }
  .settings-content {
    padding-inline: 8px;
  }
}
@container chat-settings (580px < width <= 780px) {
  .settings-container {
    grid-template-columns: 52px minmax(0, 1fr);
  }
  .settings-sidebar {
    padding-right: 4px;
  }
  .settings-sidebar h3,
  .settings-sidebar nav button span {
    display: none;
  }
  .settings-sidebar section + section {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--border-color);
  }
  .settings-sidebar nav button {
    justify-content: center;
    height: 36px;
    padding: 0;
    font-size: 17px;
  }
}
@container chat-settings (max-width: 580px) {
  .settings-container {
    grid-template-columns: minmax(0, 1fr);
  }
  .settings-navigation-toggle {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    border-radius: 4px;
  }
  .settings-sidebar {
    display: none;
    position: absolute;
    inset: 0 auto 0 0;
    width: min(252px, 85%);
    box-sizing: border-box;
    padding: 6px 8px;
    background: var(--floating-container-bg);
    backdrop-filter: blur(var(--ui-blur));
    z-index: 6;
  }
  .navigation-open .settings-sidebar {
    display: flex;
  }
  .settings-navigation-backdrop {
    display: block;
    position: absolute;
    inset: 0;
    z-index: 5;
    background: rgba(var(--backdrop-bg-rgb), 0.22);
  }
  .settings-footer-content,
  .footer-actions {
    flex-wrap: wrap;
    gap: 4px;
  }
}
.settings-footer-content {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
}

.footer-actions {
  display: flex;
  gap: 12px;
  align-items: center;
}

.auto-save-indicator {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text-color-secondary);
  transition: color 0.3s ease;
  min-width: 160px;
  justify-content: flex-start;
}

.auto-save-indicator.success {
  color: var(--el-color-success);
}

.auto-save-indicator.error {
  color: var(--el-color-error);
}

.auto-save-indicator .el-icon {
  font-size: 14px;
}

.footer-actions {
  flex-wrap: wrap;
}
</style>
