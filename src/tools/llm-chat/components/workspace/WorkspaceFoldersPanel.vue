<!-- Copyright 2026 miaotouy(Github@miaotouy) -->
<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  ref,
  shallowRef,
  watch,
} from "vue";
import { ElDropdown, ElDropdownItem, ElDropdownMenu } from "element-plus";
import {
  ArrowUp,
  ChevronRight,
  Copy,
  Folder,
  FolderOpen,
  FolderSearch,
  MoreHorizontal,
  RefreshCw,
  Search,
  X,
} from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import FileIcon from "@/components/common/FileIcon.vue";
import { useAudioViewer } from "@/composables/useAudioViewer";
import { useImageViewer } from "@/composables/useImageViewer";
import { useVideoViewer } from "@/composables/useVideoViewer";
import { toLocalAssetUrl } from "@/platform/modules/assets";
import { writeText } from "@/platform/native/clipboard";
import { exists, lstat, readDir, type DirEntry } from "@/platform/native/fs";
import { openPath, revealItemInDir } from "@/platform/native/opener";
import { join } from "@/platform/native/path";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import { customMessage } from "@/utils/customMessage";
import {
  isOpenDocumentTextMime,
  isWordDocumentAssetLike,
} from "@/utils/document-types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  inferMimeTypeFromExtension,
  isTextMimeType,
} from "@/utils/fileTypeMetadata";
import { useLlmChatStore } from "../../stores/llmChatStore";

const DocumentViewer = defineAsyncComponent(
  () => import("@/components/common/DocumentViewer.vue")
);
const chat = useLlmChatStore();
const errors = createModuleErrorHandler("llm-chat/workspace");
const images = useImageViewer();
const { previewAudio } = useAudioViewer();
const { previewVideo } = useVideoViewer();
const globalScope = ref(false);
const savedSessionId = computed(() =>
  chat.currentSessionId === chat.newSessionDraft?.index.id
    ? null
    : chat.currentSessionId
);
const sessionId = computed(() =>
  globalScope.value ? undefined : (savedSessionId.value ?? undefined)
);
const folders = ref<string[]>([]);
const directory = ref("");
type WorkspaceEntry = { name: string; kind: ReturnType<typeof entryKind> };
const entries = shallowRef<WorkspaceEntry[]>([]);
const query = ref("");
const filtering = ref(false);
const filterInput = ref<HTMLInputElement>();
const filterButton = ref<HTMLButtonElement>();
const refresh = ref(0);
const loading = ref(false);
const failed = ref(false);
const preview = ref<{ path: string; name: string } | null>(null);
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const filtered = computed(() => {
  const term = query.value.trim().toLowerCase();
  return term
    ? entries.value.filter((entry) => entry.name.toLowerCase().includes(term))
    : entries.value;
});

watch(sessionId, () => {
  folders.value = [];
});
watch(folders, () => {
  filtering.value = false;
  query.value = "";
});

async function toggleFilter() {
  filtering.value = !filtering.value;
  if (!filtering.value) query.value = "";
  await nextTick();
  (filtering.value ? filterInput : filterButton).value?.focus();
}

watch(
  [sessionId, folders, refresh],
  async ([id, parts], _, onCleanup) => {
    let current = true;
    onCleanup(() => (current = false));
    directory.value = "";
    entries.value = [];
    preview.value = null;
    failed.value = false;
    loading.value = true;
    try {
      const root = await backendSessionsClient.workspace(id, false);
      if (!current) return;
      const path = parts.length ? await join(root, ...parts) : root;
      if (!current) return;
      directory.value = path;
      // A workspace can be browsed before its first file has been created.
      if (!parts.length && !(await exists(root))) return;
      const items = await readDir(path);
      if (current)
        entries.value = items
          .sort(
            (a, b) =>
              Number(b.isDirectory) - Number(a.isDirectory) ||
              collator.compare(a.name, b.name)
          )
          .map((entry) => ({ name: entry.name, kind: entryKind(entry) }));
    } catch (error) {
      if (!current) return;
      failed.value = true;
      errors.handle(error, { showToUser: false });
    } finally {
      if (current) loading.value = false;
    }
  },
  { immediate: true }
);

async function openDirectory() {
  try {
    const path = folders.value.length
      ? directory.value
      : await backendSessionsClient.workspace(sessionId.value, true);
    if (folders.value.length && !(await lstat(path)).isDirectory) {
      throw new Error("目录已变化");
    }
    await openPath(path);
  } catch (error) {
    errors.handle(error, {
      userMessage: "打开工作区目录失败",
      showToUser: true,
    });
  }
}

async function copyPath() {
  try {
    await writeText(directory.value);
    customMessage.success("已复制目录路径");
  } catch (error) {
    errors.handle(error, {
      userMessage: "复制路径失败，请检查剪贴板后重试",
      showToUser: true,
    });
  }
}

function entryKind(entry: DirEntry) {
  if (entry.isSymlink) return "locate";
  if (entry.isDirectory) return "folder";
  if (!entry.isFile) return "locate";
  const mimeType = inferMimeTypeFromExtension(entry.name);
  if (typeof mimeType !== "string") return "locate";
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  if (
    isTextMimeType(mimeType) ||
    mimeType === "application/pdf" ||
    isOpenDocumentTextMime(mimeType) ||
    isWordDocumentAssetLike({ mimeType })
  )
    return "document";
  return "locate";
}

async function openEntry({ name, kind }: WorkspaceEntry, reveal = false) {
  if (!reveal && kind === "folder") {
    folders.value = [...folders.value, name];
    return;
  }
  const parent = directory.value;
  try {
    const path = await join(parent, name);
    if (reveal || kind === "locate") return await revealItemInDir(path);
    const info = await lstat(path);
    if (parent !== directory.value) return;
    if (!info.isFile || info.isSymlink) {
      refresh.value++;
      return;
    }
    if (kind === "document") {
      // DocumentViewer reads the entire file into the renderer, unlike media URLs.
      if (info.size > 32 * 1024 * 1024) {
        customMessage.info("文档超过 32 MB，请在文件管理器中查看");
        return;
      }
      preview.value = { path, name };
      return;
    }
    const url = toLocalAssetUrl(path);
    if (kind === "image") await images.show(url);
    else if (kind === "audio") await previewAudio(url, { title: name });
    else await previewVideo(url, { title: name });
  } catch (error) {
    errors.handle(error, {
      userMessage: "打开失败，请刷新文件列表后重试",
      showToUser: true,
    });
  }
}
</script>

<template>
  <div class="workspace-folders">
    <div class="scopes" role="group" aria-label="工作区">
      <button
        type="button"
        :aria-pressed="!!sessionId"
        :disabled="!savedSessionId"
        :title="
          savedSessionId
            ? '当前会话工作区'
            : '选择已有会话或发送第一条消息后查看'
        "
        @click="globalScope = false"
      >
        当前会话
      </button>
      <button
        type="button"
        :aria-pressed="!sessionId"
        @click="globalScope = true"
      >
        全局工作区
      </button>
    </div>
    <div class="navigation">
      <button
        type="button"
        :disabled="!folders.length"
        title="返回上一级"
        aria-label="返回上一级"
        @click="folders = folders.slice(0, -1)"
      >
        <ArrowUp :size="16" />
      </button>
      <div v-if="filtering" class="search-bar">
        <Search :size="15" />
        <input
          ref="filterInput"
          v-model="query"
          placeholder="筛选当前目录"
          aria-label="筛选当前目录"
          @keydown.esc.stop="toggleFilter"
        />
      </div>
      <div v-else class="location" :title="directory">
        <template v-if="folders.length">
          <button type="button" title="返回根目录" @click="folders = []">
            根目录
          </button>
          <ChevronRight :size="13" />
        </template>
        <span class="name">{{ folders.at(-1) ?? "根目录" }}</span>
      </div>
      <span v-if="!failed && !loading" class="count"
        >{{ filtered.length }} 项</span
      >
      <button
        ref="filterButton"
        type="button"
        :title="filtering ? '关闭筛选' : '筛选当前目录'"
        :aria-label="filtering ? '关闭筛选' : '筛选当前目录'"
        :aria-expanded="filtering"
        @click="toggleFilter"
      >
        <X v-if="filtering" :size="16" />
        <Search v-else :size="15" />
      </button>
      <button
        type="button"
        :disabled="loading"
        title="刷新"
        aria-label="刷新"
        @click="refresh++"
      >
        <RefreshCw :size="15" />
      </button>
      <ElDropdown
        :key="directory"
        trigger="click"
        placement="bottom-end"
        :persistent="false"
        :disabled="!directory"
      >
        <button
          type="button"
          title="更多目录操作"
          aria-label="更多目录操作"
          :disabled="!directory"
        >
          <MoreHorizontal :size="17" />
        </button>
        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem :icon="Copy" @click="copyPath"
              >复制路径</ElDropdownItem
            >
            <ElDropdownItem :icon="FolderOpen" @click="openDirectory"
              >在文件管理器中打开</ElDropdownItem
            >
          </ElDropdownMenu>
        </template>
      </ElDropdown>
    </div>
    <p v-if="loading" role="status">正在读取目录…</p>
    <p v-else-if="failed" role="alert">
      读取目录失败，请检查目录位置和访问权限后刷新。
    </p>
    <p v-else-if="!filtered.length" role="status">
      {{ query.trim() ? "没有匹配的文件或文件夹" : "此目录为空" }}
    </p>
    <ul v-else class="files">
      <li v-for="entry in filtered" :key="entry.name">
        <button
          type="button"
          class="entry"
          :title="
            entry.kind !== 'locate'
              ? entry.name
              : `在文件管理器中定位 ${entry.name}`
          "
          @click="openEntry(entry)"
        >
          <Folder v-if="entry.kind === 'folder'" :size="18" class="folder" />
          <FileIcon
            v-else
            :file-name="entry.name"
            :size="18"
            aria-hidden="true"
          />
          <span class="name">{{ entry.name }}</span>
          <ChevronRight v-if="entry.kind === 'folder'" :size="14" />
          <span v-else-if="entry.kind === 'locate'" class="hint">定位</span>
        </button>
        <button
          type="button"
          v-if="entry.kind !== 'locate'"
          class="reveal"
          title="在文件管理器中定位"
          :aria-label="`在文件管理器中定位 ${entry.name}`"
          @click="openEntry(entry, true)"
        >
          <FolderSearch :size="15" />
        </button>
      </li>
    </ul>
    <BaseDialog
      v-if="preview"
      :model-value="true"
      :title="preview.name"
      width="80vw"
      height="80vh"
      show-close-button
      close-on-backdrop-click
      @update:model-value="preview = null"
    >
      <DocumentViewer :file-path="preview.path" :file-name="preview.name" />
    </BaseDialog>
  </div>
</template>

<style scoped>
.workspace-folders {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: auto;
  gap: 10px;
  padding: 14px;
  color: var(--text-color);
  font-size: 13px;
}
.scopes,
.location,
.search-bar,
.navigation,
li,
button {
  display: flex;
  align-items: center;
  gap: 4px;
}
button {
  flex: none;
  justify-content: center;
  min-width: 28px;
  min-height: 28px;
  padding: 4px;
  color: var(--text-color-light);
  font: inherit;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 5px;
}
button:enabled:hover,
button[aria-haspopup="menu"][aria-expanded="true"],
li:hover,
li:focus-within {
  background: var(--hover-bg);
}
button:enabled:hover,
.folder {
  color: var(--primary-color);
}
button:focus-visible,
.search-bar:focus-within {
  outline: 2px solid var(--primary-color);
  outline-offset: -2px;
}
button:disabled {
  cursor: default;
}
.scopes,
.search-bar {
  border: var(--border-width) solid var(--border-color);
  border-radius: 7px;
  padding: 3px;
  background: var(--input-bg);
}
.scopes button {
  flex: 1;
  color: var(--text-color);
}
.scopes button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--primary-color) 14%, transparent);
  color: var(--primary-color);
  font-weight: 600;
}
.scopes button:disabled,
button:disabled:has(svg) {
  opacity: 0.5;
}
input {
  flex: 1;
  min-width: 0;
  border: 0;
  padding: 0;
  color: var(--text-color);
  font: inherit;
  background: transparent;
  user-select: text;
  outline: none;
}
.navigation {
  gap: 2px;
  min-height: 30px;
  color: var(--text-color-light);
}
.location,
.search-bar {
  flex: 1;
  min-width: 0;
}
.location {
  gap: 1px;
  font-size: 12px;
}
.location .name {
  padding-left: 4px;
  color: var(--text-color);
}
.search-bar {
  padding: 0 8px;
  gap: 6px;
  height: 28px;
}
.count,
.hint {
  flex: none;
  font-size: 12px;
}
.count {
  margin: 0 5px;
}
.hint,
p {
  color: var(--text-color-light);
}
.files {
  margin: -6px 0 0;
  padding: 4px 0 0;
  list-style: none;
  border-top: var(--border-width) solid var(--border-color);
  overflow: auto;
  min-height: 40px;
  overscroll-behavior: contain;
}
li {
  border-radius: 6px;
}
.entry {
  flex: 1;
  min-width: 0;
  min-height: 35px;
  padding: 6px 8px;
  gap: 9px;
  color: var(--text-color);
  text-align: left;
}
.entry:enabled:hover {
  background: transparent;
}
svg {
  flex-shrink: 0;
}
.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.reveal {
  margin-right: 4px;
}
li:not(:hover, :focus-within) .reveal {
  opacity: 0;
}
p {
  text-align: center;
  margin: 18px 0;
}
</style>
