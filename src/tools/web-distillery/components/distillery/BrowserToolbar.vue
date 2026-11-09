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
import { ref, computed, watch, onDeactivated, onUnmounted } from "vue";
import {
  RotateCw,
  Globe,
  Zap,
  Scan,
  Cloud,
  Square,
  FileUp,
  ClipboardPaste,
  Cookie,
} from "lucide-vue-next";
import {
  fetchEngineCatalog,
  type FetchEngineId,
} from "../../core/engines/catalog";
import {
  useCookieCatalog,
  useCookieMutation,
  reloadCookieOperation,
} from "../../composables/useCookieProfiles";
import CookieOperationStatus from "../cookie/CookieOperationStatus.vue";
import { customMessage } from "@/utils/customMessage";
import { createModuleLogger } from "@/utils/logger";
import { cookieProfileStore } from "../../core/cookie-profile-store";

const logger = createModuleLogger("web-distillery/toolbar");

interface Props {
  modelValue: string;
  loading?: boolean;
  active?: boolean;
  stopping?: boolean;
  activeMode?: FetchEngineId;
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  active: true,
  activeMode: "fast",
});
const emit = defineEmits<{
  "update:modelValue": [url: string];
  fetch: [mode: FetchEngineId];
  stop: [];
  refresh: [];
  pasteText: [];
  upload: [payload: { content: string; fileName: string }];
}>();

const urlInputRef = ref<HTMLInputElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const isEditing = ref(false);
const localUrl = ref(props.modelValue);
const modeOptions = fetchEngineCatalog.map((engine) => ({
  label: engine.name,
  value: engine.id,
  desc: engine.description,
  identity: engine.identity,
  icon: engine.cloud ? Cloud : engine.browser ? Scan : Zap,
}));

const selectedMode = ref<FetchEngineId>(props.activeMode ?? "fast");
const currentModeOption = computed(
  () =>
    modeOptions.find((o) => o.value === selectedMode.value) || modeOptions[0]
);

watch(
  () => props.activeMode,
  (newMode: FetchEngineId | undefined) => {
    if (newMode !== undefined) {
      selectedMode.value = newMode;
    }
  }
);

watch(
  () => props.modelValue,
  (newUrl) => {
    localUrl.value = newUrl;
  }
);

function onUrlKeydown(e: KeyboardEvent) {
  if (e.key === "Enter") triggerFetch();
  else if (e.key === "Escape") {
    localUrl.value = props.modelValue;
    isEditing.value = false;
    urlInputRef.value?.blur();
  }
}

function triggerFetch() {
  if (props.loading) return;
  let url = localUrl.value.trim();
  if (!url) return;

  // 移除可能存在的引号（拖拽路径有时会带引号）
  url = url.replace(/^["']|["']$/g, "");

  let finalUrl = url;
  // 判断是否为本地绝对路径 (Windows: C:\... 或 Unix: /...)
  const isAbsolutePath = /^[a-zA-Z]:[\\/]/.test(url) || url.startsWith("/");
  const isFileUrl = url.startsWith("file://");

  if (!isAbsolutePath && !isFileUrl && !url.startsWith("http")) {
    finalUrl = `https://${url}`;
  }

  localUrl.value = finalUrl;
  logger.debug("Triggering fetch", { url: finalUrl, mode: selectedMode.value });
  emit("update:modelValue", finalUrl);

  emit("fetch", selectedMode.value as FetchEngineId);

  urlInputRef.value?.blur();
}

function handleModeCommand(mode: FetchEngineId) {
  selectedMode.value = mode;
}

function triggerFileUpload() {
  fileInputRef.value?.click();
}

let fileReadRevision = 0;
const detachFileRead = () => {
  fileReadRevision++;
};
watch(
  () => props.active && !props.loading,
  (available) => {
    if (!available) detachFileRead();
  },
  { flush: "sync" }
);
onDeactivated(detachFileRead);
onUnmounted(detachFileRead);
async function handleFileChange(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  if (!file || !props.active || props.loading) return;
  const revision = ++fileReadRevision;
  const current = () =>
    revision === fileReadRevision && props.active && !props.loading;
  try {
    const content = await file.text();
    if (!current()) return;
    logger.info("File loaded", { name: file.name, size: file.size });
    emit("upload", { content, fileName: file.name });
  } catch (err) {
    if (!current()) return;
    logger.error("Failed to read file", err);
    customMessage.error("文件读取失败");
  } finally {
    if (revision === fileReadRevision) target.value = "";
  }
}
// =========== 身份快捷切换 ===========

const {
  profiles: matchedProfiles,
  active: activeProfile,
  error: identityReadError,
  refresh: refreshIdentityState,
} = useCookieCatalog(() => props.modelValue);
let switchingUrl = "";
const identityOperations = useCookieMutation(async () => {
  await refreshIdentityState();
  if (switchingUrl !== props.modelValue || props.loading) return;
  emit("refresh");
});
const {
  pending: identityPending,
  busy: identityBusy,
  error: identityError,
  retry: retryIdentity,
} = identityOperations;
const reloadIdentity = () =>
  reloadCookieOperation(identityOperations, refreshIdentityState);
async function handleIdentitySwitch(profileId: string | null) {
  if (props.loading || identityBusy.value || identityPending.value) return;
  const target =
    profileId === null
      ? activeProfile.value
      : matchedProfiles.value.find((p) => p.id === profileId);
  if (!target) return;
  switchingUrl = props.modelValue;
  await identityOperations.run(
    cookieProfileStore.activationCommand(target, profileId !== null)
  );
}
</script>

<template>
  <CookieOperationStatus
    :error="identityError || identityReadError"
    :pending="!!identityPending"
    :busy="identityBusy"
    @retry="retryIdentity"
    @reload="reloadIdentity"
  />
  <div class="browser-toolbar" @click.stop>
    <!-- 隐藏的文件输入 -->
    <input
      ref="fileInputRef"
      type="file"
      accept=".html,.htm,.txt,.md,.xml,.rss"
      style="display: none"
      @change="handleFileChange"
    />

    <div class="nav-group">
      <button
        class="toolbar-btn"
        :disabled="loading"
        title="刷新"
        @click="emit('refresh')"
      >
        <RotateCw :size="15" :class="{ spin: loading }" />
      </button>
      <button
        class="toolbar-btn"
        :disabled="loading"
        title="上传文件"
        @click="triggerFileUpload"
      >
        <FileUp :size="15" />
      </button>
    </div>

    <button class="toolbar-btn" :disabled="loading" @click="emit('pasteText')">
      <ClipboardPaste :size="15" />
      粘贴文本
    </button>

    <!-- 地址栏 -->
    <div class="url-bar" :class="{ 'is-focused': isEditing }">
      <Globe :size="14" class="url-globe" />
      <input
        ref="urlInputRef"
        v-model="localUrl"
        :disabled="loading"
        class="url-input"
        placeholder="输入 URL，回车蒸馏 (如 https://example.com)"
        spellcheck="false"
        @focus="isEditing = true"
        @blur="isEditing = false"
        @keydown="onUrlKeydown"
      />
    </div>

    <!-- 身份快捷切换 -->
    <el-dropdown
      v-if="currentModeOption.identity && matchedProfiles.length > 0"
      trigger="click"
      @command="handleIdentitySwitch"
    >
      <div class="identity-selector-wrap">
        <button
          class="toolbar-btn identity-btn"
          :class="{ 'has-identity': !!activeProfile }"
        >
          <Cookie :size="14" />
          <span class="identity-name">{{
            activeProfile?.name || "无身份"
          }}</span>
          <i-ep-arrow-down class="mode-arrow" />
        </button>
      </div>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item
            v-for="p in matchedProfiles"
            :key="p.id"
            :command="p.id"
            :disabled="loading || identityBusy || !!identityPending"
          >
            <span class="identity-radio">{{ p.isActive ? "◉" : "○" }}</span>
            <span>{{ p.name }}</span>
          </el-dropdown-item>
          <el-dropdown-item
            divided
            :command="null"
            :disabled="loading || identityBusy || !!identityPending"
          >
            <span class="identity-radio">{{ !activeProfile ? "◉" : "○" }}</span>
            <span>无身份</span>
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>

    <!-- 模式选择器 -->
    <el-dropdown trigger="click" @command="handleModeCommand">
      <div class="mode-selector-wrap">
        <button class="toolbar-btn mode-btn" :disabled="loading">
          <component :is="currentModeOption.icon" :size="14" />
          <span>{{ currentModeOption.label }}</span>
          <i-ep-arrow-down class="mode-arrow" />
        </button>
      </div>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item
            v-for="opt in modeOptions"
            :key="opt.value"
            :command="opt.value"
            :class="{ 'mode-item-active': selectedMode === opt.value }"
          >
            <div
              class="mode-item"
              :class="{ 'is-active': selectedMode === opt.value }"
            >
              <component :is="opt.icon" :size="15" class="mode-item-icon" />
              <div class="mode-item-info">
                <span class="mode-item-name">{{ opt.label }}</span>
                <span class="mode-item-desc">{{ opt.desc }}</span>
              </div>
            </div>
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>

    <el-button
      v-if="loading"
      :disabled="stopping"
      :icon="Square"
      @click="emit('stop')"
      >{{ stopping ? "正在停止" : "停止" }}</el-button
    >

    <!-- 蒸馏按钮 -->
    <el-button
      type="primary"
      :loading="loading"
      :disabled="!localUrl.trim()"
      @click="triggerFetch"
    >
      蒸馏
    </el-button>
  </div>
</template>

<style scoped>
.browser-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background-color: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border-bottom: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
}

/* 导航按钮组 */
.nav-group {
  display: flex;
  gap: 2px;
}

.toolbar-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 8px;
  height: 32px;
  background: transparent;
  border: var(--border-width) solid var(--border-color);
  border-radius: 4px;
  color: var(--text-color-light);
  cursor: pointer;
  font-size: 13px;
  transition: all 0.15s;
  white-space: nowrap;
}
.toolbar-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--primary-color) 8%, transparent);
  border-color: var(--primary-color);
  color: var(--text-color);
}
.toolbar-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* 旋转动画 */
.spin {
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* 地址栏 */
.url-bar {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 10px;
  background-color: var(--input-bg);
  border: var(--border-width) solid var(--border-color);
  border-radius: 4px;
  transition: border-color 0.2s;
  backdrop-filter: blur(var(--ui-blur));
}
.url-bar.is-focused {
  border-color: var(--primary-color);
}
.url-globe {
  color: var(--text-color-light);
  flex-shrink: 0;
}
.url-input {
  flex: 1;
  background: transparent;
  border: none;
  outline: none;
  font-size: 13px;
  color: var(--text-color);
  font-family: inherit;
}
.url-input::placeholder {
  color: var(--text-color-light);
}

/* 身份快捷切换 */
.identity-selector-wrap {
  flex-shrink: 0;
  outline: none;
}

.identity-btn {
  max-width: 160px;
}

.identity-btn.has-identity {
  border-color: var(--primary-color);
  color: var(--primary-color);
}

.identity-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100px;
}

.identity-radio {
  margin-right: 6px;
  color: var(--primary-color);
}

/* 模式选择器 */
.mode-selector-wrap {
  flex-shrink: 0;
  outline: none;
}

.mode-btn {
  min-width: 110px;
}

.mode-arrow {
  font-size: 12px;
  transition: transform 0.2s;
  margin-left: 2px;
}

.mode-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 200px;
}

:deep(.el-dropdown-menu__item.mode-item-active) {
  background: color-mix(in srgb, var(--primary-color) 12%, transparent);
}

.mode-item.is-active {
  color: var(--primary-color);
}

.mode-item-icon {
  flex-shrink: 0;
  color: var(--text-color-light);
}

.mode-item.is-active .mode-item-icon {
  color: var(--primary-color);
}

.mode-item-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.2;
}

.mode-item-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-color);
}

.mode-item.is-active .mode-item-name {
  color: var(--primary-color);
}

.mode-item-desc {
  font-size: 11px;
  color: var(--text-color-light);
  white-space: normal;
}
</style>
