<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import InputPanelHeader from "@/components/common/input-panel/InputPanelHeader.vue";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  ElDropdown,
  ElDropdownItem,
  ElDropdownMenu,
  ElTooltip,
} from "element-plus";
import { History, Images, MoreHorizontal, Plus, Search } from "lucide-vue-next";
import { listenImageLibraryChanges } from "@/services/imageLibrary";
import { profileLibrary, PUBLIC_LIBRARY } from "@/shared/agents/library";
import type { ProfileStickerPack } from "@/shared/user-profiles/types";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  useMaterialOwners,
  type ChatMaterial,
} from "../materials/chatMaterials";
import {
  editStickerPacks,
  loadStickerGroups,
  stickerPackKey,
} from "../materials/stickerPacks";
import StickerPackDialog from "../materials/StickerPackDialog.vue";

interface Sticker extends ChatMaterial {
  key: string;
}
interface StickerGroup {
  key: string;
  name: string;
  images: Sticker[];
  cover?: Sticker;
  pack?: ProfileStickerPack;
  missing?: boolean;
}

const props = defineProps<{
  selectImage: (image: ChatMaterial) => Promise<string | undefined>;
  openMaterials: () => void;
  saveSelection: () => void;
  returnToEditor: () => void;
}>();
const { agent, profile } = useMaterialOwners();
const errors = createModuleErrorHandler("StickerInputPanel");
const groups = ref<StickerGroup[]>([]);
const recent = ref<string[]>([]);
const activeGroup = ref("recent");
const query = ref("");
const loading = ref(false);
const sourceError = ref(false);
const insertionError = ref("");
const grid = ref<HTMLElement>();
const packDialog = ref<{
  profileId: string;
  mode: "add" | "replace" | "cover";
  pack?: ProfileStickerPack;
}>();
const updatingPacks = ref(false);
let revision = 0;
let selectionRevision = 0;
let unmounted = false;
let stopChanges: (() => void) | undefined;
const recentKey = computed(
  () => `llm-chat:recent-stickers:${profile.value?.id ?? "global"}`
);

function readRecent(key: string): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(stored))
      return stored.filter((id): id is string => typeof id === "string");
  } catch (error) {
    errors.handle(error, { showToUser: false });
  }
  return [];
}

function recordRecent(key: string, id: string) {
  const next = [id, ...readRecent(key).filter((item) => item !== id)].slice(
    0,
    30
  );
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch (error) {
    errors.handle(error, { showToUser: false });
  }
}

const allImages = computed(() => groups.value.flatMap((group) => group.images));
const currentGroup = computed(() =>
  groups.value.find((group) => group.key === activeGroup.value)
);
const visibleImages = computed(() => {
  const term = query.value.trim().toLowerCase();
  if (term)
    return allImages.value.filter((image) =>
      [image.name, image.description, image.group].some((value) =>
        value?.toLowerCase().includes(term)
      )
    );
  if (activeGroup.value !== "recent") return currentGroup.value?.images ?? [];
  const byKey = new Map(allImages.value.map((image) => [image.key, image]));
  const available = recent.value.flatMap((key) => {
    const image = byKey.get(key);
    return image ? [image] : [];
  });
  return available.length ? available : allImages.value;
});

async function refresh() {
  const request = ++revision;
  const currentProfile = profile.value;
  const currentAgent = agent.value;
  const pinned = currentProfile?.stickerPacks ?? [];
  loading.value = true;
  sourceError.value = false;
  const defaults = new Map<string, string>();
  if (currentProfile)
    defaults.set(profileLibrary(currentProfile.id), "我的素材");
  defaults.set(PUBLIC_LIBRARY, "公共素材");
  if (currentAgent) defaults.set(currentAgent.id, "角色素材");

  const requests = new Map<string, Set<string> | undefined>(
    [...defaults.keys()].map((id) => [id, undefined])
  );
  for (const pack of pinned) {
    if (defaults.has(pack.libraryId)) continue;
    const selected = requests.get(pack.libraryId) ?? new Set();
    selected.add(pack.groupUid);
    requests.set(pack.libraryId, selected);
  }
  const libraryIds = [...requests.keys()];
  const results = await Promise.allSettled(
    libraryIds.map((id) => loadStickerGroups(id, requests.get(id)))
  );
  if (request !== revision) return;

  const current = new Map<string, StickerGroup>();
  for (const [index, result] of results.entries()) {
    if (result.status === "rejected") {
      sourceError.value = true;
      errors.handle(result.reason, { showToUser: false });
      continue;
    }
    sourceError.value ||= result.value.failed > 0;
    const libraryId = libraryIds[index];
    for (const group of result.value.groups) {
      const key = stickerPackKey({ libraryId, groupUid: group.uid });
      current.set(key, {
        key,
        name:
          group.uid === "default"
            ? (defaults.get(libraryId) ?? group.name)
            : group.name,
        images: group.images.map((image) => ({
          ...image,
          name: image.handle || image.name,
          key: JSON.stringify([libraryId, image.entryId ?? image.path]),
        })),
      });
    }
  }
  const fixed = pinned.map((pack): StickerGroup => {
    const key = stickerPackKey(pack);
    const group = current.get(key);
    current.delete(key);
    if (!group)
      return { key, name: pack.name, images: [], pack, missing: true };
    return {
      ...group,
      pack,
      cover:
        group.images.find((image) => image.entryId === pack.coverEntryId) ??
        group.images[0],
    };
  });
  groups.value = [
    ...fixed,
    ...Array.from(current.values())
      .filter((item) => item.images.length)
      .map((item) => ({
        ...item,
        cover: item.images[0],
      })),
  ];
  if (!groups.value.some((group) => group.key === activeGroup.value))
    activeGroup.value = "recent";
  loading.value = false;
}

async function select(image: Sticker) {
  const request = ++selectionRevision;
  const key = recentKey.value;
  insertionError.value = "";
  const failure = await props.selectImage(image);
  if (request === selectionRevision && failure) insertionError.value = failure;
  if (!failure) recordRecent(key, image.key);
}

function switchGroup(key: string) {
  if (key === "recent") recent.value = readRecent(recentKey.value);
  activeGroup.value = key;
  query.value = "";
}

function openPackDialog(
  mode: "add" | "replace" | "cover",
  pack?: ProfileStickerPack
) {
  if (!profile.value) return;
  packDialog.value = { mode, pack, profileId: profile.value.id };
}

async function changePack(command: string, pack: ProfileStickerPack) {
  if (command === "cover" || command === "replace") {
    openPackDialog(command, pack);
    return;
  }
  const profileId = profile.value?.id;
  if (!profileId || updatingPacks.value) return;
  const key = stickerPackKey(pack);
  updatingPacks.value = true;
  try {
    await editStickerPacks(profileId, (packs) => {
      const index = packs.findIndex((entry) => stickerPackKey(entry) === key);
      if (index < 0) return packs;
      if (command === "unpin") return packs.filter((_, pos) => pos !== index);
      const next = index + (command === "before" ? -1 : 1);
      if (next >= 0 && next < packs.length)
        [packs[index], packs[next]] = [packs[next], packs[index]];
      return packs;
    });
  } catch (error) {
    errors.error(error, "表情分组保存失败，请重试");
  } finally {
    updatingPacks.value = false;
  }
}

watch(
  recentKey,
  (key) => {
    recent.value = readRecent(key);
  },
  { immediate: true }
);
watch(
  [
    () => profile.value?.id,
    () => profile.value?.stickerPacks,
    () => agent.value?.id,
  ],
  refresh,
  { immediate: true }
);
watch([activeGroup, query], () => grid.value?.scrollTo(0, 0));
onMounted(async () => {
  try {
    const stop = await listenImageLibraryChanges(refresh);
    if (unmounted) stop();
    else stopChanges = stop;
  } catch (error) {
    errors.handle(error, { showToUser: false });
  }
});
onBeforeUnmount(() => {
  unmounted = true;
  revision++;
  stopChanges?.();
});
</script>

<template>
  <div class="sticker-panel" @keydown.esc.stop.prevent="returnToEditor">
    <InputPanelHeader
      ><div class="sticker-search" @keydown.esc.stop.prevent="returnToEditor">
        <Search :size="15" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          aria-label="搜索表情"
          placeholder="搜索表情"
          @pointerdown="saveSelection"
        />
        <button type="button" class="sticker-library" @click="openMaterials">
          <Images :size="15" aria-hidden="true" />
          全部素材…
        </button>
      </div></InputPanelHeader
    >
    <div v-if="sourceError" class="sticker-status" role="status">
      部分素材读取失败 <button type="button" @click="refresh">重试</button>
    </div>
    <div v-if="insertionError" class="sticker-status" role="alert">
      {{ insertionError }}
    </div>
    <div ref="grid" class="sticker-grid" data-testid="chat-sticker-grid">
      <template v-if="visibleImages.length">
        <el-tooltip
          v-for="image in visibleImages"
          :key="image.key"
          placement="top"
          :show-after="450"
        >
          <template #content>
            <div class="sticker-preview">
              <img :src="image.src" alt="" />
              <span>{{ image.name }}</span>
            </div>
          </template>
          <button
            type="button"
            class="sticker-tile"
            :aria-label="image.name"
            @mousedown.prevent
            @click="select(image)"
          >
            <img :src="image.src" alt="" loading="lazy" draggable="false" />
          </button>
        </el-tooltip>
      </template>
      <div v-else class="sticker-empty" role="status">
        <span v-if="loading">正在读取素材…</span>
        <span v-else-if="query.trim()">没有匹配的表情</span>
        <span v-else-if="currentGroup?.missing"
          >该表情分组找不到了，可在分组菜单中重新选择。</span
        >
        <span v-else-if="currentGroup">分组中暂无图片</span>
        <template v-else>
          暂无表情
          <button type="button" @click="openMaterials">添加素材</button>
        </template>
      </div>
    </div>
    <div class="sticker-groups" role="group" aria-label="表情分组">
      <button
        type="button"
        :aria-pressed="activeGroup === 'recent'"
        @mousedown.prevent
        @click="switchGroup('recent')"
      >
        <History :size="16" aria-hidden="true" /> 最近
      </button>
      <div v-for="group in groups" :key="group.key" class="sticker-group">
        <button
          type="button"
          :aria-pressed="activeGroup === group.key"
          :title="group.name"
          @mousedown.prevent
          @click="switchGroup(group.key)"
        >
          <img
            v-if="group.cover"
            :src="group.cover.src"
            alt=""
            loading="lazy"
          />
          {{ group.name }}
        </button>
        <el-dropdown
          v-if="group.pack && activeGroup === group.key"
          trigger="click"
          :disabled="updatingPacks"
          @command="changePack($event, group.pack!)"
        >
          <button
            type="button"
            :aria-label="`${group.name}的分组操作`"
            title="分组操作"
          >
            <MoreHorizontal :size="15" aria-hidden="true" />
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="cover" :disabled="group.missing"
                >设置封面</el-dropdown-item
              >
              <el-dropdown-item command="replace">重新选择</el-dropdown-item>
              <el-dropdown-item command="before">向前移动</el-dropdown-item>
              <el-dropdown-item command="after">向后移动</el-dropdown-item>
              <el-dropdown-item command="unpin" divided
                >取消固定</el-dropdown-item
              >
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
      <button
        type="button"
        aria-label="固定表情分组"
        :title="profile ? '固定表情分组' : '请先选择用户档案'"
        :disabled="!profile"
        @click="openPackDialog('add')"
      >
        <Plus :size="16" aria-hidden="true" />
      </button>
    </div>
    <StickerPackDialog
      v-if="packDialog"
      v-bind="packDialog"
      @close="packDialog = undefined"
    />
  </div>
</template>

<style scoped>
.sticker-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: 6px;
  padding: 6px 8px;
}
.sticker-library,
.sticker-panel button {
  border: 1px solid transparent;
  background-color: transparent;
  border-radius: 5px;
  color: var(--text-color);
  font: inherit;
  cursor: pointer;
}
.sticker-library:hover,
.sticker-panel button:hover,
.sticker-panel button[aria-pressed="true"] {
  background-color: color-mix(in srgb, var(--primary-color) 14%, transparent);
  border-color: color-mix(in srgb, var(--primary-color) 50%, transparent);
}
.sticker-search {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-color-secondary);
}
.sticker-search input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 7px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  color: var(--text-color);
  background: var(--input-bg);
}
.sticker-library,
.sticker-groups button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  padding: 4px 6px;
  white-space: nowrap;
}
.sticker-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
  grid-auto-rows: 44px;
  gap: 4px;
  min-height: 44px;
  overflow-y: auto;
}
.sticker-tile {
  display: grid;
  place-items: center;
  min-width: 0;
  padding: 3px;
}
.sticker-tile img {
  width: 100%;
  height: 36px;
  object-fit: contain;
}
.sticker-groups {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
  overflow-x: auto;
}
.sticker-groups img {
  width: 20px;
  height: 20px;
  object-fit: contain;
}
.sticker-group {
  display: flex;
  flex: none;
  gap: 2px;
}
.sticker-panel button:disabled {
  opacity: 0.5;
  cursor: default;
}
.sticker-preview {
  display: grid;
  gap: 4px;
  max-width: 180px;
  overflow-wrap: anywhere;
}
.sticker-preview img {
  max-width: 100%;
  max-height: 160px;
  object-fit: contain;
}
.sticker-empty,
.sticker-status {
  grid-column: 1 / -1;
  color: var(--text-color-secondary);
  font-size: 12px;
  padding: 3px 2px;
}
</style>
