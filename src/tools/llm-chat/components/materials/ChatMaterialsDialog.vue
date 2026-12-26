<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch, onScopeDispose } from "vue";
import { Grid2X2, ImagePlus, RefreshCw, Search, ZoomIn } from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import { showOpenDialog } from "@/platform/modules/dialog";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  openLocalSheet,
  sheetSource,
  type SheetProfile,
} from "@/composables/useStickerSheet";
import { useUserProfileStore } from "@/tools/user-profile-manager/stores/userProfileStore";
import { customMessage } from "@/utils/customMessage";
import { useImageViewer } from "@/composables/useImageViewer";
import {
  imageFilters,
  importMaterials,
  listMaterials,
  removeMaterials,
  openLibraryTrash,
  listenImageLibraryChanges,
  processTrash,
  ownerId,
  type Library,
  type Material,
} from "@/services/imageLibrary";
import { listAgentImages, useMaterialOwners } from "./chatMaterials";
const emit = defineEmits<{
  close: [];
  "update:portraitAsset": [name: string];
}>();
const props = defineProps<{
  attach?: (paths: string[]) => Promise<void>;
  managedProfile?: SheetProfile;
  portraitAsset?: string;
}>();
const { agent, profile: chatProfile } = useMaterialOwners();
const profile = computed(() => props.managedProfile ?? chatProfile.value);
const profiles = useUserProfileStore();
const viewer = useImageViewer();
const errors = createModuleErrorHandler("ChatMaterials");
const tab = ref<"profile" | "public" | "agent">(
  profile.value ? "profile" : "public"
);
const sheetOrigin = computed(() =>
  tab.value === "agent"
    ? { kind: "agent" as const, id: agent.value?.id ?? "" }
    : owner.value
);
const owner = computed<Library | undefined>(() =>
  tab.value === "profile" && profile.value
    ? { kind: "profile", id: profile.value.id }
    : tab.value === "public"
      ? { kind: "public" }
      : undefined
);
type Source = typeof tab.value;
const queries = ref({ profile: "", public: "", agent: "" });
const query = computed({
  get: () => queries.value[tab.value],
  set: (v: string) => (queries.value[tab.value] = v),
});
const sourceNames = {
  profile: "用户资产",
  public: "Chat 公共",
  agent: "当前角色",
};
const selection = ref(new Map<string, { source: Source; image: Material }>());
const selected = computed(() => Array.from(selection.value.keys()));
const localPaths = computed(() =>
  selected.value.filter(
    (path) => selection.value.get(path)?.source === tab.value
  )
);
function toggle(image: Material) {
  if (!selection.value.delete(image.path))
    selection.value.set(image.path, { source: tab.value, image });
}
function clearSource(source: Source) {
  for (const [path, entry] of selection.value)
    if (entry.source === source) selection.value.delete(path);
  queries.value[source] = "";
}
const items = ref<Material[]>([]),
  busy = ref(false),
  loading = ref(false),
  failure = ref("");
const portrait = computed(() =>
  tab.value === "profile"
    ? props.managedProfile
      ? props.portraitAsset
      : chatProfile.value?.portraitAsset
    : undefined
);
const singleImage = computed(() =>
  selected.value.length === 1
    ? items.value.find((image) => image.path === selected.value[0])
    : undefined
);
const grid = ref<HTMLElement>();
const selectedOnly = ref(false);
const libraryName = computed(() =>
  tab.value === "agent"
    ? agent.value?.name
    : tab.value === "profile"
      ? profile.value?.displayName || profile.value?.name
      : "所有身份共用"
);
const shown = computed(() => {
  if (selectedOnly.value) {
    return Array.from(selection.value.values(), (entry) => entry.image);
  }
  const term = query.value.trim().toLowerCase();
  return items.value.filter((image) =>
    [image.handle || image.name, image.group, image.description]
      .join(" ")
      .toLowerCase()
      .includes(term)
  );
});
watch([query, selectedOnly], () => grid.value?.scrollTo(0, 0));
watch(
  () => selected.value.length,
  (count) => {
    if (!count) selectedOnly.value = false;
  }
);
watch(sheetSource, (source) => {
  if (!source) void refresh();
});
const removed = ref<{ id: string; library: string }>();
async function undoRemoval() {
  const batch = removed.value;
  if (!batch || busy.value) return;
  busy.value = true;
  try {
    const result = await processTrash(batch);
    if (result.remaining) openLibraryTrash(batch.library, batch.id);
    if (result.errors.length) customMessage.warning(result.errors[0].reason);
    removed.value = undefined;
    await refresh();
  } catch (error) {
    errors.error(error, "请在最近删除中查看素材状态");
  } finally {
    busy.value = false;
  }
}
const changes = listenImageLibraryChanges(() => {
  if (!busy.value) void refresh();
}).catch((error) => errors.handle(error, { showToUser: false }));
onScopeDispose(() => {
  void changes.then((stop) => {
    if (typeof stop === "function") stop();
  });
});
let revision = 0;
async function refresh() {
  const version = ++revision;
  failure.value = "";
  loading.value = true;
  try {
    const { images, failed } =
      tab.value === "agent" && agent.value
        ? await listAgentImages(agent.value)
        : {
            images: owner.value ? await listMaterials(owner.value) : [],
            failed: 0,
          };
    if (version !== revision) return;
    if (failed)
      failure.value = `${failed} 张图片读取失败，请检查角色资产后刷新。`;
    items.value = images;
    const available = new Map(images.map((image) => [image.path, image]));
    for (const path of localPaths.value) {
      const image = available.get(path);
      if (image) selection.value.set(path, { source: tab.value, image });
      else selection.value.delete(path);
    }
  } catch (error) {
    if (version === revision) {
      items.value = [];
      clearSource(tab.value);
      failure.value = "读取图片失败，请刷新重试。";
    }
    errors.handle(error, { showToUser: false });
  } finally {
    if (version === revision) loading.value = false;
  }
}
watch(
  () => profile.value?.id,
  (id) => {
    clearSource("profile");
    if (!id && tab.value === "profile") tab.value = "public";
  }
);
watch(
  () => agent.value?.id,
  (id) => {
    clearSource("agent");
    if (!id && tab.value === "agent") tab.value = "public";
  }
);
watch(
  [
    tab,
    () =>
      tab.value === "profile"
        ? profile.value?.id
        : tab.value === "agent"
          ? agent.value?.id
          : undefined,
  ],
  () => {
    items.value = [];
    selectedOnly.value = false;
    grid.value?.scrollTo(0, 0);
    void refresh();
  },
  { immediate: true }
);
watch(
  () => agent.value?.assets,
  () => {
    if (tab.value === "agent" && !sheetSource.value) void refresh();
  }
);
async function manage(action: "add" | "remove" | "attach") {
  const target = owner.value,
    paths = action === "remove" ? localPaths.value : selected.value;
  busy.value = true;
  try {
    if (action === "attach") {
      if (!props.attach) return;
      await props.attach(paths);
      emit("close");
      return;
    }
    if (!target) return;
    if (action === "add") {
      const chosen = await showOpenDialog({
        multiple: true,
        filters: imageFilters,
      });
      if (!chosen) return;
      await importMaterials(target, Array.isArray(chosen) ? chosen : [chosen]);
    } else {
      if (target.kind === "profile") {
        const saved = profiles.getProfileById(target.id)?.portraitAsset;
        if (
          items.value.some(
            (image) =>
              (image.name === saved || image.name === portrait.value) &&
              paths.includes(image.path)
          )
        ) {
          customMessage.warning(
            "请先在用户档案中更换或清除默认立绘并保存，再移除图片。"
          );
          return;
        }
      }
      await ElMessageBox.confirm(
        "从「" +
          sourceNames[tab.value] +
          "」移除所选的 " +
          paths.length +
          " 张图片？已导入聊天的附件会保留。",
        "移除素材",
        { lockScroll: false, type: "warning" }
      );
      const result = await removeMaterials(
        target,
        items.value.filter((image) => paths.includes(image.path))
      );
      if (result?.trash)
        removed.value = { id: result.trash.batch_id, library: ownerId(target) };
    }
    await refresh();
  } catch (error) {
    if (error !== "cancel" && error !== "close") {
      errors.error(error, "操作失败，请刷新后查看已完成的图片");
      await refresh();
    }
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <BaseDialog
    :model-value="true"
    :title="managedProfile ? '用户资产' : '聊天素材'"
    width="840px"
    height="min(760px, 90vh)"
    :before-close="() => !busy"
    @update:model-value="emit('close')"
  >
    <template #content>
      <div class="library">
        <div class="library-toolbar">
          <el-radio-group
            v-if="!managedProfile"
            v-model="tab"
            @click="selectedOnly = false"
            :disabled="busy"
            aria-label="素材来源"
          >
            <el-radio-button value="public">Chat 公共</el-radio-button>
            <el-radio-button value="profile" :disabled="!profile"
              >用户资产</el-radio-button
            >
            <el-radio-button value="agent" :disabled="!agent"
              >当前角色</el-radio-button
            >
          </el-radio-group>
          <el-input
            v-model="query"
            :prefix-icon="Search"
            placeholder="搜索图片"
            clearable
            @input="selectedOnly = false"
          />
        </div>
        <div class="summary">
          <span class="library-name" :title="libraryName">{{
            selectedOnly ? "已选图片" : libraryName
          }}</span>
          <span class="count"
            >{{ shown.length
            }}<template v-if="!selectedOnly && query.trim()">
              / {{ items.length }}</template
            >
            张</span
          >
          <el-button
            v-if="owner && !selectedOnly"
            link
            type="primary"
            :icon="ImagePlus"
            :disabled="busy || loading"
            @click="manage('add')"
            >导入图片</el-button
          >
          <el-button
            link
            :icon="Grid2X2"
            :disabled="busy"
            @click="openLocalSheet(managedProfile, sheetOrigin)"
            >切分本地拼图</el-button
          >
          <el-button
            link
            :icon="RefreshCw"
            :disabled="busy || loading"
            @click="refresh"
            >刷新</el-button
          >
        </div>
        <small v-if="failure && items.length" role="alert">{{ failure }}</small>
        <div ref="grid" v-loading="loading" class="material-grid">
          <div v-if="!loading && !shown.length" class="empty">
            {{
              failure ||
              (query.trim()
                ? "没有匹配的图片"
                : tab === "agent"
                  ? "在智能体资产中添加图片后可在这里选用。"
                  : managedProfile
                    ? "点击「导入图片」添加立绘、表情或参考图。"
                    : "点击「导入图片」添加常用素材。")
            }}
          </div>
          <div
            v-for="image in shown"
            :key="image.path"
            class="material-card"
            :class="{ selected: selection.has(image.path) }"
          >
            <label>
              <img :src="image.src" alt="" loading="lazy" />
              <input
                :checked="selection.has(image.path)"
                @change="toggle(image)"
                type="checkbox"
                :value="image.path"
                :disabled="busy || loading"
              />
              <span
                v-if="
                  image.name === portrait &&
                  (!selectedOnly ||
                    selection.get(image.path)?.source === 'profile')
                "
                class="portrait-label"
                >默认立绘</span
              >
              <span
                class="caption"
                :title="
                  image.group ? image.group + ' / ' + image.name : image.name
                "
              >
                <span v-if="selectedOnly && !managedProfile" class="group"
                  >{{ sourceNames[selection.get(image.path)!.source] }} / </span
                ><span v-else-if="image.group" class="group"
                  >{{ image.group }} / </span
                >{{ image.handle || image.name }}
              </span>
            </label>
            <button
              type="button"
              class="preview"
              :aria-label="'预览 ' + image.name"
              title="预览"
              @click="
                viewer.show(image.path, 0, {
                  stickerSheet: { managedProfile, origin: sheetOrigin },
                })
              "
            >
              <ZoomIn :size="16" />
            </button>
          </div>
        </div>
      </div>
    </template>
    <template #footer>
      <div class="selection">
        <el-button
          v-if="owner"
          link
          :disabled="busy"
          @click="openLibraryTrash(ownerId(owner))"
          >最近删除</el-button
        >
        <el-button
          v-if="owner && removed?.library === ownerId(owner)"
          link
          type="primary"
          :disabled="busy"
          @click="undoRemoval"
          >撤销移除</el-button
        >
        <span v-if="managedProfile && !selected.length" class="asset-hint">
          选中一张图片可设为默认立绘。导入和移除图片即时生效。
        </span>
        <template v-if="selected.length">
          <el-button
            link
            type="primary"
            :disabled="busy"
            :aria-pressed="selectedOnly"
            @click="selectedOnly = !selectedOnly"
            >{{ selectedOnly ? "返回图库" : "查看已选" }}</el-button
          >
          <el-button link :disabled="busy" @click="selection.clear()"
            >清空选择</el-button
          >
          <el-button
            v-if="
              owner && localPaths.length && (!selectedOnly || managedProfile)
            "
            link
            type="danger"
            :disabled="busy || loading"
            @click="manage('remove')"
            >移除本库 {{ localPaths.length }} 张</el-button
          >
        </template>
      </div>
      <el-button
        v-if="managedProfile && singleImage"
        type="primary"
        :disabled="busy || loading"
        @click="
          emit(
            'update:portraitAsset',
            singleImage.name === portrait ? '' : singleImage.name
          )
        "
        >{{
          singleImage.name === portrait ? "清除立绘" : "设为默认立绘"
        }}</el-button
      >
      <el-button :disabled="busy" @click="emit('close')">{{
        managedProfile ? "关闭" : "取消"
      }}</el-button>
      <el-button
        v-if="attach"
        type="primary"
        :loading="busy"
        :disabled="loading || !selected.length"
        @click="manage('attach')"
        >添加到输入框{{
          selected.length ? " · " + selected.length : ""
        }}</el-button
      >
    </template>
  </BaseDialog>
</template>
<style scoped>
.library {
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 12px;
}
.library-toolbar,
.summary,
.selection {
  display: flex;
  align-items: center;
  gap: 10px;
}
.library-toolbar,
.selection {
  flex-wrap: wrap;
}
.library-toolbar .el-input {
  flex: 1;
  min-width: 140px;
}
.selection {
  flex: 1;
}
.summary {
  color: var(--text-color-secondary);
  font-size: 13px;
}
.summary .el-button,
.selection .el-button {
  margin: 0;
}
.library-name,
.caption {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.count {
  flex-shrink: 0;
  margin-right: auto;
  font-variant-numeric: tabular-nums;
}
.material-grid {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: grid;
  align-content: start;
  grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
  grid-auto-rows: max-content;
  gap: 10px;
  scrollbar-gutter: stable;
  padding-right: 5px;
}
.material-card {
  position: relative;
  min-width: 0;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  background: var(--card-bg);
}
.material-card label {
  display: block;
  padding: 5px;
  text-align: center;
  cursor: pointer;
}
.material-card:hover,
.material-card.selected {
  border-color: var(--el-color-primary);
}
.material-card.selected {
  box-shadow: inset 0 0 0 1px var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 14%, transparent);
}
.material-card:has(input:focus-visible) {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
}
.material-card img {
  display: block;
  width: 100%;
  aspect-ratio: 1;
  object-fit: contain;
  border-radius: 5px;
}
.caption {
  display: block;
  font-size: 12px;
  line-height: 18px;
  margin-top: 5px;
}
.asset-hint {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.portrait-label {
  position: absolute;
  left: 8px;
  bottom: 31px;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 12px;
  line-height: 16px;
  background: var(--floating-card-bg);
  color: var(--text-color);
  border: 1px solid var(--el-color-primary);
}
.group {
  display: inline-block;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: bottom;
  color: var(--text-color-secondary);
}
.material-card input {
  position: absolute;
  top: 8px;
  left: 8px;
  margin: 0;
  width: 16px;
  height: 16px;
  cursor: pointer;
  accent-color: var(--el-color-primary);
}
.preview {
  position: absolute;
  right: 5px;
  top: 5px;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  background: var(--floating-card-bg);
  color: var(--text-color);
  cursor: pointer;
  border: 1px solid var(--border-color);
  border-radius: 6px;
}
.preview:hover {
  color: var(--el-color-primary);
}
@media (hover: hover) {
  .material-card:not(:hover, :focus-within) .preview {
    opacity: 0;
    pointer-events: none;
  }
}
.empty {
  grid-column: 1/-1;
  text-align: center;
  color: var(--text-color-secondary);
  padding: 56px 0;
}
</style>
