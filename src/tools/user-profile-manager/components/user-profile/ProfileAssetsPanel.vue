<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, reactive, ref, watch, nextTick } from "vue";
import { ElMessageBox } from "element-plus";
import {
  Folder,
  Images,
  Upload,
  FolderPlus,
  MoreHorizontal,
  Search,
  Trash2,
} from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import DropZone from "@/components/common/DropZone.vue";
import { useImageViewer } from "@/composables/useImageViewer";
import { showOpenDialog, writeClipboardText } from "@/platform";
import {
  editImageLibrary,
  imageFilters,
  importMaterials,
  openLibraryTrash,
  processTrash,
  type Material,
  type getImageLibrary,
} from "@/services/imageLibrary";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import PinStickerGroup from "@/tools/llm-chat/components/materials/PinStickerGroup.vue";

type LibraryData = Awaited<ReturnType<typeof getImageLibrary>>;
type Change = Parameters<typeof editImageLibrary>[1];
const props = defineProps<{
  profileId: string;
  picking?: "avatar" | "portrait";
  data?: LibraryData;
  loading: boolean;
  failed: boolean;
  portrait?: Material;
  portraitEntryBound: boolean;
  focusAsset?: Material;
  avatarUses: Record<string, string[]>;
}>();
const emit = defineEmits<{
  refresh: [];
  cancelPick: [];
  avatar: [image: Material];
  portrait: [image: Material];
}>();

const errors = createModuleErrorHandler("ProfileAssets");
const viewer = useImageViewer();
const all = "/";
const group = ref(all);
const search = ref("");
const selected = ref(new Set<string>());
const busy = ref(false);
const grid = ref<HTMLElement>();
const assetEdit = ref<Material>();
const groupEdit = ref<LibraryData["groups"][number] | "new">();
const editing = reactive({ name: "", description: "", replacementPath: "" });
const moving = ref(false);
const latestRemoval = ref<{ id: string; library: string; message: string }>();
const destination = ref("");
const groups = computed(() => props.data?.groups ?? []);
const groupDetails = computed(() =>
  groups.value.find(({ id }) => id === group.value)
);
const extensions = imageFilters.flatMap(({ extensions }) =>
  extensions.map((ext) => `.${ext}`)
);
const items = computed(() => {
  const query = search.value.trim().toLowerCase();
  return (props.data?.items ?? []).filter(
    (image) =>
      (group.value === all || (image.group || "") === group.value) &&
      (!query ||
        [image.handle, image.name, image.description].some((text) =>
          text?.toLowerCase().includes(query)
        ))
  );
});
const avatarUses = (image: Material) =>
  props.avatarUses[image.entryId || ""] ?? [];
const isPortrait = (image: Material) => props.portrait?.path === image.path;
const imageLabel = (image: Material) => image.handle || image.name;
const owner = () => ({ kind: "profile" as const, id: props.profileId });

watch(
  () => props.data,
  (value) => {
    if (!value) return;
    if (
      group.value &&
      group.value !== all &&
      !value.groups.some(({ id }) => id === group.value)
    )
      group.value = all;
    selected.value = new Set(
      value.items.flatMap(({ entryId }) =>
        entryId && selected.value.has(entryId) ? [entryId] : []
      )
    );
  }
);
watch(
  () => props.focusAsset,
  async (image) => {
    if (!image) return;
    group.value = image.group || "";
    search.value = "";
    await nextTick();
    const item = Array.from(
      grid.value?.querySelectorAll<HTMLElement>("[data-path]") ?? []
    ).find((element) => element.dataset.path === image.path);
    item?.focus();
    item?.scrollIntoView({ block: "nearest" });
  },
  { immediate: true, flush: "post" }
);

async function run(message: string, execute: () => Promise<unknown>) {
  if (busy.value) return false;
  busy.value = true;
  try {
    await execute();
    return true;
  } catch (error) {
    errors.error(
      error,
      error instanceof Error ? `${message} · ${error.message}` : message
    );
    return false;
  } finally {
    busy.value = false;
    emit("refresh");
  }
}

async function chooseImages() {
  try {
    const paths = await showOpenDialog({
      multiple: true,
      filters: imageFilters,
    });
    if (paths?.length)
      await importImages(Array.isArray(paths) ? paths : [paths]);
  } catch (error) {
    errors.error(error, "选择图片失败");
  }
}
function importImages(paths: string[]) {
  const library = owner();
  const into = group.value === all ? undefined : group.value;
  return run("导入图片失败", () => importMaterials(library, paths, into));
}

function change(value: Change, error: string) {
  const library = owner();
  return run(error, async () => {
    const result = await editImageLibrary(library, value);
    if (result.trash) {
      latestRemoval.value = {
        id: result.trash.batch_id,
        library: `profile:${library.id}`,
        message: value.replacementPath
          ? "旧图已移至最近删除"
          : value.action === "deleteGroup"
            ? "分组已移至最近删除"
            : "图片已移至最近删除",
      };
    }
  });
}

function trash() {
  openLibraryTrash(`profile:${props.profileId}`);
}

async function undoRemoval() {
  const removal = latestRemoval.value;
  if (!removal) return;
  await run("撤销失败", async () => {
    const result = await processTrash(removal);
    if (result.count) customMessage.success(`已恢复 ${result.count} 项`);
    if (result.remaining || result.errors.length) {
      openLibraryTrash(removal.library, removal.id);
      if (result.errors.length) customMessage.warning(result.errors[0]!.reason);
    }
    if (!result.remaining) latestRemoval.value = undefined;
  });
}

function toggle(id: string, checked: boolean) {
  if (checked) selected.value.add(id);
  else selected.value.delete(id);
}

function startGroup(value: typeof groupEdit.value) {
  editing.name = value && value !== "new" ? value.displayName : "";
  groupEdit.value = value;
}

async function saveGroup() {
  const value = groupEdit.value;
  const name = editing.name.trim();
  if (!value || !name) return;
  if (
    await change(
      value === "new"
        ? { action: "createGroup", name }
        : { action: "updateGroup", group: value.id, name },
      "保存分组失败"
    )
  )
    groupEdit.value = undefined;
}

async function removeGroup() {
  const details = groupDetails.value;
  if (!details) return;
  try {
    await ElMessageBox.confirm(
      `删除「${details.displayName}」？组内图片将移到未分组。`,
      "删除分组",
      { type: "warning", lockScroll: false }
    );
    if (
      await change({ action: "deleteGroup", group: details.id }, "删除分组失败")
    )
      group.value = all;
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      errors.error(error, "删除分组失败");
  }
}

function startEdit(image: Material) {
  Object.assign(editing, {
    name: imageLabel(image),
    description: image.description || "",
    replacementPath: "",
  });
  assetEdit.value = image;
}

async function chooseReplacement() {
  try {
    const path = await showOpenDialog({
      multiple: false,
      filters: imageFilters,
    });
    if (typeof path === "string") editing.replacementPath = path;
  } catch (error) {
    errors.error(error, "选择替代图片失败");
  }
}

async function saveAsset() {
  const image = assetEdit.value;
  const name = editing.name.trim();
  if (!image?.entryId || !name) return;
  if (
    await change(
      {
        action: "update",
        entryIds: [image.entryId],
        name: name === imageLabel(image) ? undefined : name,
        description: editing.description,
        replacementPath: editing.replacementPath || undefined,
      },
      "保存素材失败"
    )
  )
    assetEdit.value = undefined;
}

async function copyReference(image: Material) {
  if (!image.ref) return;
  try {
    await writeClipboardText(image.ref);
    customMessage.success("已复制图片引用");
  } catch (error) {
    errors.error(error, "复制引用失败");
  }
}

async function removeImages(entryIds: string[]) {
  const chosen = (props.data?.items ?? []).filter(
    ({ entryId }) => entryId && entryIds.includes(entryId)
  );
  const affected = chosen.flatMap((image) => [
    ...(isPortrait(image) ? [`${imageLabel(image)}（默认立绘）`] : []),
    ...(avatarUses(image).length
      ? [`${imageLabel(image)}（${avatarUses(image).join("、")}）`]
      : []),
  ]);
  const label =
    chosen.length === 1
      ? `「${imageLabel(chosen[0]!)}」`
      : `${chosen.length} 张图片`;
  const prompt = affected.length
    ? `${affected.join("、")}正在使用中。请先更换立绘或头像来源，再删除原图。`
    : `将${label}移至最近删除？`;
  try {
    if (affected.length) {
      await ElMessageBox.alert(prompt, "素材正在使用", {
        type: "warning",
        lockScroll: false,
      });
      return;
    }
    await ElMessageBox.confirm(prompt, "删除图片", {
      type: "warning",
      lockScroll: false,
    });
    await change({ action: "delete", entryIds }, "删除素材失败");
  } catch (error) {
    if (error !== "cancel" && error !== "close")
      errors.error(error, "删除素材失败");
  }
}

async function moveSelection() {
  if (
    await change(
      {
        action: "move",
        entryIds: [...selected.value],
        group: destination.value,
      },
      "移动素材失败"
    )
  ) {
    selected.value.clear();
    moving.value = false;
  }
}
</script>

<template>
  <section class="library" :aria-busy="busy || loading">
    <div class="library-toolbar">
      <template v-if="picking">
        <strong>{{
          picking === "avatar" ? "选择图片裁剪头像" : "选择默认立绘"
        }}</strong>
        <el-button link @click="emit('cancelPick')">取消选择</el-button>
      </template>
      <el-input
        v-model="search"
        aria-label="搜索资产"
        :prefix-icon="Search"
        placeholder="搜索名称或描述"
        clearable
      />
      <el-button
        type="primary"
        plain
        :icon="Upload"
        :disabled="busy || failed"
        @click="chooseImages"
        >导入图片</el-button
      >
      <el-button
        :icon="FolderPlus"
        :disabled="busy || failed"
        @click="startGroup('new')"
        >新建分组</el-button
      >
      <el-button :icon="Trash2" @click="trash">最近删除</el-button>
    </div>
    <div v-if="latestRemoval" class="library-removal">
      <span role="status">{{ latestRemoval.message }}</span>
      <el-button type="primary" link :disabled="busy" @click="undoRemoval"
        >撤销</el-button
      >
      <el-button
        link
        @click="openLibraryTrash(latestRemoval.library, latestRemoval.id)"
        >查看详情</el-button
      >
      <el-button link @click="latestRemoval = undefined">关闭提示</el-button>
    </div>
    <div class="library-layout">
      <nav aria-label="资产分组" class="group-list">
        <button
          type="button"
          :aria-pressed="group === all"
          @click="group = all"
        >
          <Images :size="16" />全部图片
          <small>{{ data?.items.length || 0 }}</small>
        </button>
        <button
          v-for="item in groups"
          :key="item.uid"
          type="button"
          :aria-pressed="group === item.id"
          :title="item.displayName"
          @click="group = item.id"
        >
          <Folder :size="16" /><span>{{ item.displayName }}</span>
        </button>
        <button type="button" :aria-pressed="group === ''" @click="group = ''">
          <Folder :size="16" />未分组
        </button>
      </nav>
      <div class="library-main">
        <div
          class="library-groups"
          :class="{ 'only-selector': !groupDetails && !selected.size }"
        >
          <el-select
            v-model="group"
            aria-label="筛选资产分组"
            class="group-select"
          >
            <el-option :value="all" label="全部图片" />
            <el-option value="" label="未分组" />
            <el-option
              v-for="item in groups"
              :key="item.uid"
              :value="item.id"
              :label="item.displayName"
            />
          </el-select>
          <el-dropdown
            v-if="groupDetails"
            trigger="click"
            :disabled="busy"
            @command="
              (value: string) =>
                value === 'edit' ? startGroup(groupDetails) : removeGroup()
            "
          >
            <el-button :icon="MoreHorizontal" aria-label="分组操作" />
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="edit">重命名分组</el-dropdown-item>
                <el-dropdown-item command="delete" divided
                  >删除分组</el-dropdown-item
                >
              </el-dropdown-menu>
            </template>
          </el-dropdown>
          <PinStickerGroup
            v-if="groupDetails"
            :profile-id="profileId"
            :library-id="'profile:' + profileId"
            :group="groupDetails"
          />
          <template v-if="selected.size">
            <el-button
              :disabled="busy"
              @click="
                destination = '';
                moving = true;
              "
              >移动 {{ selected.size }} 张</el-button
            >
            <el-button :disabled="busy" @click="removeImages([...selected])"
              >删除</el-button
            >
            <el-button link @click="selected.clear()">取消选择</el-button>
          </template>
        </div>
        <div class="asset-workspace">
          <div class="asset-grid-wrap">
            <div v-if="failed" class="library-empty" role="alert">
              素材加载失败
              <el-button link type="primary" @click="emit('refresh')"
                >重试</el-button
              >
            </div>
            <p v-else-if="loading && !data" class="library-empty">
              正在加载图片…
            </p>
            <p v-else-if="!items.length" class="library-empty">
              {{ search.trim() ? "没有匹配的图片" : "此分组还没有图片" }}
            </p>
            <div v-else ref="grid" class="assets-grid">
              <article
                v-for="image in items"
                :key="image.entryId || image.path"
                :data-path="image.path"
                class="asset-card"
                :class="{
                  selected: image.entryId && selected.has(image.entryId),
                }"
                tabindex="-1"
              >
                <button
                  type="button"
                  class="preview"
                  :aria-label="`预览${imageLabel(image)}`"
                  @click="viewer.show(image.src)"
                >
                  <img
                    :src="image.src"
                    :alt="imageLabel(image)"
                    loading="lazy"
                  />
                </button>
                <el-button
                  v-if="picking && image.entryId"
                  class="pick"
                  text
                  type="primary"
                  size="small"
                  :disabled="busy"
                  @click="
                    picking === 'avatar'
                      ? emit('avatar', image)
                      : emit('portrait', image)
                  "
                  >{{
                    picking === "avatar" ? "裁剪头像" : "设为默认立绘"
                  }}</el-button
                >
                <div class="asset-info">
                  <span :title="imageLabel(image)" class="asset-name">{{
                    imageLabel(image)
                  }}</span>
                  <el-dropdown
                    trigger="click"
                    :disabled="!image.entryId || busy"
                  >
                    <el-button
                      :icon="MoreHorizontal"
                      text
                      size="small"
                      :aria-label="`${imageLabel(image)}图片操作`"
                    />
                    <template #dropdown>
                      <el-dropdown-menu>
                        <el-dropdown-item @click="emit('avatar', image)"
                          >裁剪头像</el-dropdown-item
                        >
                        <el-dropdown-item
                          :disabled="isPortrait(image) && portraitEntryBound"
                          @click="emit('portrait', image)"
                          >设为默认立绘</el-dropdown-item
                        >
                        <el-dropdown-item
                          :disabled="!image.ref"
                          @click="copyReference(image)"
                          >复制引用</el-dropdown-item
                        >
                        <el-dropdown-item @click="startEdit(image)"
                          >编辑信息和换图</el-dropdown-item
                        >
                        <el-dropdown-item
                          divided
                          @click="removeImages([image.entryId!])"
                          >删除</el-dropdown-item
                        >
                      </el-dropdown-menu>
                    </template>
                  </el-dropdown>
                </div>
                <div
                  v-if="image.description"
                  class="asset-description"
                  :title="image.description"
                >
                  {{ image.description }}
                </div>
                <div
                  v-if="isPortrait(image) || avatarUses(image).length"
                  class="asset-uses"
                >
                  <span v-if="isPortrait(image)">默认立绘</span>
                  <span v-for="use in avatarUses(image)" :key="use">{{
                    use
                  }}</span>
                </div>
                <el-checkbox
                  v-if="image.entryId"
                  class="asset-check"
                  :model-value="selected.has(image.entryId)"
                  :aria-label="`选择${imageLabel(image)}`"
                  @change="
                    (value: unknown) => toggle(image.entryId!, value === true)
                  "
                />
              </article>
            </div>
          </div>
          <DropZone
            overlay
            hide-content
            file-only
            multiple
            :disabled="busy || failed"
            :show-overlay-on-drag="true"
            :accept="extensions"
            @drop="importImages"
          />
        </div>
      </div>
    </div>
    <p class="library-hint">
      可将图片拖入当前分组。素材操作立即生效，头像和立绘随档案保存。
    </p>

    <BaseDialog
      :model-value="!!groupEdit"
      :title="groupEdit === 'new' ? '新建分组' : '重命名分组'"
      width="400px"
      :before-close="() => !busy"
      @update:model-value="groupEdit = undefined"
    >
      <template #content
        ><el-input
          v-model="editing.name"
          aria-label="分组名称"
          placeholder="输入分组名称"
          @keydown.enter.prevent="saveGroup"
      /></template>
      <template #footer>
        <el-button :disabled="busy" @click="groupEdit = undefined"
          >取消</el-button
        >
        <el-button
          type="primary"
          :loading="busy"
          :disabled="!editing.name.trim()"
          @click="saveGroup"
          >保存</el-button
        >
      </template>
    </BaseDialog>

    <BaseDialog
      :model-value="!!assetEdit"
      title="编辑图片"
      width="460px"
      :before-close="() => !busy"
      @update:model-value="assetEdit = undefined"
    >
      <template #content>
        <el-form label-position="top" @submit.prevent="saveAsset">
          <el-form-item label="名称"
            ><el-input v-model="editing.name"
          /></el-form-item>
          <el-form-item label="描述"
            ><el-input v-model="editing.description" type="textarea" :rows="3"
          /></el-form-item>
          <el-form-item label="替换原图">
            <el-button @click="chooseReplacement">选择图片</el-button>
            <el-button
              v-if="editing.replacementPath"
              link
              @click="editing.replacementPath = ''"
              >清除选择</el-button
            >
            <div v-if="editing.replacementPath" class="replacement">
              {{ editing.replacementPath }}
            </div>
            <div v-if="assetEdit && isPortrait(assetEdit)">
              默认立绘将使用替换后的图片。
            </div>
            <div v-if="assetEdit && avatarUses(assetEdit).length">
              关联{{
                avatarUses(assetEdit).join("、")
              }}保留现有裁剪，可从新图重新裁剪。
            </div>
          </el-form-item>
        </el-form>
      </template>
      <template #footer>
        <el-button :disabled="busy" @click="assetEdit = undefined"
          >取消</el-button
        >
        <el-button
          type="primary"
          :loading="busy"
          :disabled="!editing.name.trim()"
          @click="saveAsset"
          >保存</el-button
        >
      </template>
    </BaseDialog>

    <BaseDialog
      v-model="moving"
      title="移动图片"
      width="400px"
      :before-close="() => !busy"
    >
      <template #content>
        <el-select v-model="destination" aria-label="目标分组">
          <el-option value="" label="未分组" />
          <el-option
            v-for="item in groups"
            :key="item.uid"
            :value="item.id"
            :label="item.displayName"
          />
        </el-select>
      </template>
      <template #footer>
        <el-button :disabled="busy" @click="moving = false">取消</el-button>
        <el-button type="primary" :loading="busy" @click="moveSelection"
          >移动</el-button
        >
      </template>
    </BaseDialog>
  </section>
</template>

<style scoped>
.library-layout {
  display: grid;
  grid-template-columns: clamp(148px, 19%, 230px) minmax(0, 1fr);
  gap: 18px;
  flex: 1 0 210px;
  min-height: 0;
}
.group-list {
  overflow: auto;
  padding-right: 12px;
  border-right: 1px solid color-mix(in srgb, var(--text-color) 12%, transparent);
}
.group-list button {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-color);
  font: inherit;
  cursor: pointer;
}
.group-list span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.group-list svg {
  flex-shrink: 0;
}
.group-list small {
  margin-left: auto;
}
.group-list button:hover {
  background: var(--card-bg);
}
.group-list button[aria-pressed="true"] {
  color: var(--primary-color);
  background: color-mix(in srgb, var(--primary-color) 14%, transparent);
}
.library-main {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  gap: 12px;
}
@container (min-width:741px) {
  .library-main .group-select,
  .library-main .only-selector {
    display: none;
  }
}
@container (max-width:740px) {
  .library-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .group-list {
    display: none;
  }
}
.pick {
  width: 100%;
}
.library {
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 12px;
  min-width: 0;
}
.library-toolbar,
.library-groups,
.library-removal {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.library-toolbar .el-input {
  flex: 1 1 190px;
}
.library-toolbar .el-button,
.library-groups .el-button,
.library-removal .el-button {
  margin: 0;
}
.library-removal {
  color: var(--text-color-secondary);
  font-size: 12px;
}
.group-select {
  width: min(100%, 210px);
}
.library-hint,
.library-empty {
  margin: 0;
  color: var(--text-color-secondary);
  font-size: 12px;
}
.library-empty {
  padding: 28px 10px;
  text-align: center;
}
.asset-workspace {
  flex: 1;
  min-height: 96px;
  position: relative;
  min-width: 0;
}
.asset-grid-wrap {
  height: 100%;
  overflow: auto;
}
.assets-grid {
  padding: 2px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 135px), 1fr));
  gap: 10px;
}
.asset-card {
  position: relative;
  min-width: 0;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
  background: var(--card-bg);
}
.asset-card:hover,
.asset-card:focus-within {
  border-color: var(--el-color-primary);
}
.asset-card.selected {
  box-shadow: inset 0 0 0 1px var(--el-color-primary);
  border-color: var(--el-color-primary);
}
.preview {
  width: 100%;
  aspect-ratio: 1.18;
  display: block;
  border: 0;
  padding: 0;
  background: var(--input-bg);
  cursor: zoom-in;
}
.preview img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.asset-info {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 3px 6px 3px 9px;
}
.asset-name,
.asset-description {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.asset-name {
  font-size: 13px;
}
.asset-description {
  padding: 0 9px 6px;
  font-size: 11px;
  color: var(--text-color-secondary);
}
.asset-uses {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0 9px 6px;
  color: var(--el-color-primary);
  font-size: 11px;
}
.asset-check {
  position: absolute;
  top: 4px;
  left: 7px;
  height: 24px;
}
.replacement {
  width: 100%;
  overflow-wrap: anywhere;
  color: var(--text-color-secondary);
}
</style>
