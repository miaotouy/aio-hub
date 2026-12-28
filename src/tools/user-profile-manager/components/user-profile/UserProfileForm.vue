<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<template>
  <el-form
    :model="formData"
    label-position="top"
    class="profile-form"
    @submit.prevent
  >
    <el-tabs
      v-model="tab"
      class="profile-tabs"
      :class="{ 'embedded-header': embeddedHeader }"
    >
      <el-tab-pane label="基本信息" name="basic" class="basic-pane">
        <template #label><UserRound :size="16" />基本信息</template>
        <div class="basic-layout" :class="{ 'focus-description': expanded }">
          <aside v-show="!expanded" class="identity">
            <AvatarSelector
              menu
              :key="profileId"
              :model-value="formData.icon || ''"
              :avatar-history="formData.avatarHistory"
              :entity-id="profileId"
              :storage-subdirectory="profileStorageSubdirectory"
              :resolve-avatar-src="resolveAvatarSrc"
              :file-draft="avatarFiles"
              :name-for-fallback="formData.displayName || formData.name"
              @update:model-value="updateIcon"
              @update:avatar-history="updateHistory"
            >
              <template v-if="profileId" #menu>
                <el-dropdown-item :icon="Images" @click="chooseAsset('avatar')"
                  >从我的资产选择</el-dropdown-item
                >
                <el-dropdown-item
                  v-if="avatarOriginal"
                  :icon="Crop"
                  @click="cropping = avatarOriginal"
                  >重新裁剪</el-dropdown-item
                >
              </template>
            </AvatarSelector>
            <el-form-item label="显示名称">
              <el-input
                :model-value="formData.displayName"
                placeholder="默认使用聊天称呼"
                maxlength="50"
                @update:model-value="patch({ displayName: $event })"
              />
            </el-form-item>
            <el-form-item label="聊天称呼" required>
              <el-input
                :model-value="formData.name"
                placeholder="例如：小林"
                maxlength="50"
                @update:model-value="patch({ name: $event })"
                @keydown.enter="submitNewProfile"
              />
            </el-form-item>

            <div v-if="profileId" class="portrait">
              <div class="portrait-heading">
                <span>默认立绘</span>
                <el-button
                  link
                  type="primary"
                  @click="chooseAsset('portrait')"
                  >{{ portraitAssigned ? "更换" : "从我的资产选择" }}</el-button
                >
                <el-button v-if="portraitAssigned" link @click="setPortrait()"
                  >清除</el-button
                >
              </div>
              <button
                v-if="portrait && !portraitPreviewFailed"
                type="button"
                class="portrait-thumb"
                aria-label="预览默认立绘"
                :title="portraitLabel"
                @click="viewer.show(portrait.src)"
              >
                <img
                  :src="portrait.src"
                  :alt="portraitLabel"
                  @error="portraitPreviewFailed = true"
                />
              </button>
              <button
                v-else
                type="button"
                class="portrait-thumb empty"
                :title="portraitLabel"
                :aria-label="portraitLabel + '，从我的资产选择'"
                @click="chooseAsset('portrait')"
              >
                <ImagePlus :size="24" />{{ portraitLabel }}
              </button>
              <el-button
                v-if="portrait"
                link
                class="locate"
                :title="portraitLabel"
                @click="locatePortrait"
                >在库中定位</el-button
              >
            </div>
          </aside>
          <section class="description">
            <div class="description-toolbar">
              <label :for="preview ? undefined : descriptionId">身份描述</label>
              <el-button
                text
                size="small"
                :icon="preview ? Pencil : Eye"
                :aria-pressed="preview"
                @click="toggleDescription('preview')"
                >{{ preview ? "编辑" : "预览" }}</el-button
              >
              <el-button
                text
                circle
                :icon="expanded ? Shrink : Expand"
                :aria-label="expanded ? '还原编辑区' : '展开编辑区'"
                :title="expanded ? '还原编辑区' : '展开编辑区'"
                @click="toggleDescription('expanded')"
              />
            </div>
            <el-input
              v-show="!preview"
              :id="descriptionId"
              ref="descriptionInput"
              :autofocus="autofocusDescription"
              class="description-input"
              aria-label="身份描述"
              :model-value="formData.content"
              type="textarea"
              :rows="descriptionRows"
              resize="none"
              placeholder="写给 AI 的身份、偏好或对话设定"
              maxlength="20000"
              @update:model-value="patch({ content: $event })"
            />
            <div v-if="preview" class="description-preview" tabindex="0">
              {{ previewText || "暂无身份描述" }}
            </div>
            <div class="hint">
              <span
                ><code>{{ userMacro }}</code> →
                <b>{{ formData.name.trim() || "聊天称呼" }}</b></span
              ><span>{{ formData.content?.length ?? 0 }} / 20000</span>
            </div>
          </section>
        </div>
      </el-tab-pane>
      <el-tab-pane label="我的资产" name="assets" lazy>
        <template #label><Images :size="16" />我的资产</template>
        <ProfileAssetsPanel
          v-if="profileId"
          :key="profileId"
          :profile-id="profileId"
          :data="library"
          :loading="libraryLoading"
          :failed="libraryFailed"
          :portrait="portrait"
          :portrait-entry-bound="!!formData.portraitEntryId"
          :focus-asset="focusedAsset"
          :avatar-uses="avatarUses"
          :picking="picking"
          @refresh="refreshLibrary"
          @cancel-pick="picking = undefined"
          @avatar="cropping = $event"
          @portrait="setPortrait"
        />
        <div v-else class="library-placeholder">
          <p>创建档案后即可导入立绘、表情和参考图。</p>
          <el-button
            type="primary"
            :disabled="!formData.name.trim()"
            @click="emit('save-and-add')"
            >保存并添加素材</el-button
          >
        </div>
      </el-tab-pane>

      <el-tab-pane label="消息外观" name="appearance" lazy>
        <template #label><MessageSquare :size="16" />消息外观</template>
        <el-form-item label="消息样式">
          <el-radio-group
            :model-value="formData.richTextStyleBehavior || 'follow_agent'"
            @change="
              patch({
                richTextStyleBehavior:
                  $event === 'custom' ? 'custom' : 'follow_agent',
              })
            "
          >
            <el-radio-button value="follow_agent">跟随智能体</el-radio-button>
            <el-radio-button value="custom">自定义</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <div
          v-if="formData.richTextStyleBehavior === 'custom'"
          class="style-editor"
        >
          <MarkdownStyleEditor
            scope="user"
            :model-value="formData.richTextStyleOptions ?? {}"
            @update:model-value="patch({ richTextStyleOptions: $event })"
          />
        </div>
      </el-tab-pane>

      <el-tab-pane label="关联配置" name="related" lazy>
        <template #label><SlidersHorizontal :size="16" />关联配置</template>
        <el-form-item label="关联世界书">
          <WorldbookSelector
            :model-value="formData.worldbookIds ?? []"
            @update:model-value="patch({ worldbookIds: $event })"
          />
          <el-button type="primary" link @click="worldbookManagerVisible = true"
            >管理世界书</el-button
          >
        </el-form-item>
        <el-form-item label="快捷操作">
          <QuickActionSelector
            :model-value="formData.quickActionSetIds ?? []"
            @update:model-value="patch({ quickActionSetIds: $event })"
          />
          <el-button
            type="primary"
            link
            @click="quickActionManagerVisible = true"
            >管理快捷操作</el-button
          >
        </el-form-item>
        <el-collapse>
          <el-collapse-item title="文本替换规则" name="regexConfig">
            <ChatRegexEditor
              :model-value="formData.regexConfig || { presets: [] }"
              @update:model-value="patch({ regexConfig: $event })"
            />
          </el-collapse-item>
        </el-collapse>
      </el-tab-pane>
    </el-tabs>
    <span v-if="saveState" class="save-state" role="status">{{
      saveState
    }}</span>
  </el-form>

  <WorldbookManagerDialog
    v-if="worldbookManagerVisible"
    v-model:visible="worldbookManagerVisible"
  />
  <QuickActionManagerDialog
    v-if="quickActionManagerVisible"
    v-model:visible="quickActionManagerVisible"
  />
  <ProfileAvatarCropDialog
    v-if="cropping"
    :asset="cropping"
    :initial-crop="initialCrop"
    :save="saveCroppedAvatar"
    @close="cropping = undefined"
  />
</template>

<script setup lang="ts">
import {
  UserRound,
  Images,
  MessageSquare,
  SlidersHorizontal,
  ImagePlus,
  Expand,
  Shrink,
  Eye,
  Pencil,
  Crop,
} from "lucide-vue-next";
import {
  computed,
  defineAsyncComponent,
  nextTick,
  useId,
  onMounted,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
} from "vue";
import {
  addMaterial,
  getImageLibrary,
  listenImageLibraryChanges,
  type Material,
} from "@/services/imageLibrary";
import type { InputInstance } from "element-plus";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useImageViewer } from "@/composables/useImageViewer";
import { invoke, getBasename } from "@/platform";
import { readFile, stat } from "@/platform/native/fs";
import { AGENT_ASSET_MAX_BYTES } from "@/shared/runtime/agent-assets";
import AvatarSelector from "@/components/common/AvatarSelector.vue";
import WorldbookSelector from "@/tools/st-worldbook-manager/components/WorldbookSelector.vue";
import QuickActionSelector from "@/tools/llm-chat/components/quick-action/QuickActionSelector.vue";
import type {
  ProfileAvatarCrop,
  ProfileAvatarSource,
  UserProfile,
} from "@/shared/user-profiles/types";
import { inferMimeTypeFromExtension } from "@/utils/fileTypeMetadata";
import {
  getProfileStorageSubdirectory,
  resolveProfileAvatarPath,
} from "../../utils/profileAssetUtils";
import ProfileAssetsPanel from "./ProfileAssetsPanel.vue";
import ProfileAvatarCropDialog from "./ProfileAvatarCropDialog.vue";

type Section = "basic" | "assets" | "appearance" | "related";
type FormData = Pick<UserProfile, "name" | "content"> & Partial<UserProfile>;
const props = withDefaults(
  defineProps<{
    modelValue: FormData;
    profileId?: string;
    descriptionRows?: number;
    autofocusDescription?: boolean;
    embeddedHeader?: boolean;
    initialSection?: Section;
    saveState?: string;
  }>(),
  { descriptionRows: 10, initialSection: "basic" }
);
const emit = defineEmits<{
  "update:modelValue": [value: FormData];
  "save-and-add": [];
  submit: [];
}>();

const errors = createModuleErrorHandler("UserProfileForm");
const viewer = useImageViewer();
const userMacro = "{{user}}";
const tab = ref<Section>(props.initialSection);
const formData = computed(() => props.modelValue);
const expanded = ref(false);
const preview = ref(false);
const descriptionId = useId();
const descriptionInput = ref<InputInstance>();
async function toggleDescription(action: "preview" | "expanded") {
  if (action === "preview") preview.value = !preview.value;
  else expanded.value = !expanded.value;
  if (preview.value) return;
  await nextTick();
  descriptionInput.value?.focus();
}
const previewText = computed(() =>
  (formData.value.content || "").replace(
    /\{\{user\}\}/gi,
    () => formData.value.name.trim() || userMacro
  )
);
const picking = ref<"avatar" | "portrait">();
watch(tab, (section) => {
  if (section !== "assets") picking.value = undefined;
});
function chooseAsset(target: "avatar" | "portrait") {
  focusedAsset.value = undefined;
  picking.value = target;
  tab.value = "assets";
}
const selectedLibrary = computed(() =>
  props.profileId ? `profile:${props.profileId}` : ""
);
const library = shallowRef<Awaited<ReturnType<typeof getImageLibrary>>>();
const libraryLoading = ref(false);
const libraryFailed = ref(false);
const focusedAsset = shallowRef<Material>();
const cropping = shallowRef<Material>();
const worldbookManagerVisible = ref(false);
const quickActionManagerVisible = ref(false);
const MarkdownStyleEditor = defineAsyncComponent(
  () =>
    import("@/tools/rich-text-renderer/components/style-editor/MarkdownStyleEditor.vue")
);
const ChatRegexEditor = defineAsyncComponent(
  () => import("@/tools/llm-chat/components/common/ChatRegexEditor.vue")
);
const WorldbookManagerDialog = defineAsyncComponent(
  () =>
    import("@/tools/st-worldbook-manager/components/WorldbookManagerDialog.vue")
);
const QuickActionManagerDialog = defineAsyncComponent(
  () =>
    import("@/tools/llm-chat/components/quick-action/QuickActionManagerDialog.vue")
);

function patch(fields: Partial<FormData>) {
  emit("update:modelValue", { ...formData.value, ...fields });
}

function submitNewProfile(event: KeyboardEvent) {
  if (props.profileId || event.isComposing) return;
  event.preventDefault();
  emit("submit");
}

let generation = 0;
let disposed = false;
let unlisten: (() => void) | undefined;

async function refreshLibrary() {
  const id = props.profileId;
  const request = ++generation;
  if (!id) return;
  libraryLoading.value = true;
  try {
    const data = await getImageLibrary({ kind: "profile", id });
    if (!disposed && request === generation) {
      library.value = data;
      libraryFailed.value = false;
    }
  } catch (error) {
    if (!disposed && request === generation) libraryFailed.value = true;
    errors.handle(error, { showToUser: false });
  } finally {
    if (!disposed && request === generation) libraryLoading.value = false;
  }
}
watch(
  () => props.profileId,
  () => {
    tab.value = props.initialSection;
    expanded.value = preview.value = false;
    picking.value = undefined;
    focusedAsset.value = cropping.value = undefined;
    library.value = undefined;
    libraryFailed.value = libraryLoading.value = false;
    void refreshLibrary();
  },
  { immediate: true }
);
onMounted(async () => {
  if (!props.profileId) return;
  try {
    const stop = await listenImageLibraryChanges(refreshLibrary);
    if (disposed) stop();
    else {
      unlisten = stop;
      void refreshLibrary();
    }
  } catch (error) {
    errors.handle(error, { showToUser: false });
  }
});
onScopeDispose(() => {
  disposed = true;
  unlisten?.();
});

const portraitAssigned = computed(
  () => !!(formData.value.portraitEntryId || formData.value.portraitAsset)
);
const portraitPreviewFailed = ref(false);
const portrait = computed(() => {
  const { portraitEntryId, portraitAsset } = formData.value;
  if (!portraitAssigned.value) return;
  return library.value?.items.find((item) =>
    portraitEntryId
      ? item.entryId === portraitEntryId
      : item.name === portraitAsset
  );
});
const portraitLabel = computed(() => {
  if (portraitPreviewFailed.value) return "立绘图片已失效";
  if (portrait.value) return portrait.value.handle || portrait.value.name;
  if (!portraitAssigned.value) return "未设置立绘";
  if (libraryLoading.value) return "正在读取立绘…";
  return libraryFailed.value ? "立绘读取失败" : "立绘图片已失效";
});
watch(
  () => portrait.value?.src,
  () => {
    portraitPreviewFailed.value = false;
  }
);
function setPortrait(image?: Material) {
  if (picking.value === "portrait" && image) tab.value = "basic";
  patch({ portraitAsset: image?.name || "", portraitEntryId: image?.entryId });
}
function locatePortrait() {
  tab.value = "assets";
  focusedAsset.value = portrait.value ? { ...portrait.value } : undefined;
}

const avatarUses = computed<Record<string, string[]>>(() => {
  const uses: Record<string, string[]> = {};
  for (const [name, source] of Object.entries(
    formData.value.avatarSources ?? {}
  )) {
    if (source.library !== selectedLibrary.value) continue;
    const role = name === formData.value.icon ? "当前头像" : "历史头像";
    const labels = uses[source.entryId] ?? (uses[source.entryId] = []);
    if (!labels.includes(role)) labels.push(role);
  }
  return uses;
});
const avatarOriginal = computed(() => {
  const source = formData.value.avatarSources?.[formData.value.icon || ""];
  if (source && source.library === selectedLibrary.value)
    return library.value?.items.find(
      (image) => image.entryId === source.entryId
    );
});
const initialCrop = computed(() => {
  const source = formData.value.avatarSources?.[formData.value.icon || ""];
  return source?.entryId === cropping.value?.entryId ? source?.crop : undefined;
});
const profileStorageSubdirectory = computed(() =>
  props.profileId ? getProfileStorageSubdirectory(props.profileId) : ""
);
const resolveAvatarSrc = (icon: string) =>
  props.profileId
    ? (resolveProfileAvatarPath({ id: props.profileId, icon }) ?? icon)
    : icon;

const pendingSources = new Map<string, ProfileAvatarSource>();
function updateHistory(history: string[]) {
  // The shared selector emits the selected avatar immediately before updating history.
  const sources = Object.fromEntries(
    history.flatMap((name) => {
      const source =
        pendingSources.get(name) ?? formData.value.avatarSources?.[name];
      pendingSources.delete(name);
      return source ? [[name, source]] : [];
    })
  );
  // Preserve the preceding icon update if both shared selector events ran in one tick.
  patch({
    icon: selectedAvatar.value ?? formData.value.icon,
    avatarHistory: history,
    avatarSources: sources,
  });
  selectedAvatar.value = undefined;
}
const selectedAvatar = ref<string>();
function updateIcon(icon: string) {
  selectedAvatar.value = icon;
  patch({ icon });
  queueMicrotask(() => {
    if (selectedAvatar.value === icon) selectedAvatar.value = undefined;
  });
}

async function writeAvatar(id: string, bytes: Uint8Array, extension: string) {
  const filename = `avatar-${crypto.randomUUID()}.${extension}`;
  await invoke("save_uploaded_file", {
    fileData: Array.from(bytes),
    filename,
    subdirectory: getProfileStorageSubdirectory(id),
  });
  return filename;
}

const avatarFiles = computed(() => {
  const id = props.profileId;
  if (!id) return;
  return {
    async stage(input: string | Blob, extension: string) {
      const size =
        typeof input === "string" ? (await stat(input)).size : input.size;
      if (!size || size > AGENT_ASSET_MAX_BYTES)
        throw new Error("请选择 256 MiB 以内的有效头像图片");
      const original =
        typeof input === "string"
          ? await readFile(input)
          : new Uint8Array(await input.arrayBuffer());
      const ext = extension.replace(/^\./, "").toLowerCase() || "png";
      const name =
        typeof input === "string"
          ? await getBasename(input)
          : `头像.${ext}`;
      if (!original.length || original.length > AGENT_ASSET_MAX_BYTES)
        throw new Error("请选择 256 MiB 以内的有效头像图片");
      if (disposed || props.profileId !== id)
        throw new Error("档案已切换，请重新选择图片");
      const originalBlob = new Blob([original], {
        type: inferMimeTypeFromExtension(name),
      });
      const url = URL.createObjectURL(originalBlob);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        let bytes = original;
        let format = ext;
        if (ext === "svg" || ext === "ico") {
          const canvas = document.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("图像处理不可用");
          context.drawImage(image, 0, 0);
          const raster = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob(
              (blob) =>
                blob ? resolve(blob) : reject(new Error("头像导出失败")),
              "image/png"
            )
          );
          bytes = new Uint8Array(await raster.arrayBuffer());
          format = "png";
        }
        const stem = name.replace(/\.[^.]+$/, "") || "头像";
        const libraryName = `${stem}.${format}`;
        const source = await addMaterial(
          { kind: "profile", id },
          libraryName,
          bytes,
          "头像",
          { renameOnConflict: true }
        );
        const filename = await writeAvatar(id, bytes, format);
        if (source.entryId && !disposed && props.profileId === id)
          pendingSources.set(filename, {
            library: `profile:${id}`,
            entryId: source.entryId,
            crop: {
              x: 0,
              y: 0,
              width: image.naturalWidth,
              height: image.naturalHeight,
            },
          });
        return filename;
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    // The finished image remains available to previous versions and existing consumers.
    async markRemoval() {},
    preview() {
      return undefined;
    },
  };
});

async function saveCroppedAvatar(blob: Blob, crop: ProfileAvatarCrop) {
  const id = props.profileId;
  const asset = cropping.value;
  if (!id || !asset?.entryId) return;
  const filename = await writeAvatar(
    id,
    new Uint8Array(await blob.arrayBuffer()),
    "png"
  );
  if (disposed || props.profileId !== id || cropping.value !== asset) return;
  if (picking.value === "avatar") tab.value = "basic";
  patch({
    icon: filename,
    avatarHistory: [filename, ...(formData.value.avatarHistory ?? [])],
    avatarSources: {
      ...formData.value.avatarSources,
      [filename]: { library: `profile:${id}`, entryId: asset.entryId, crop },
    },
  });
}
</script>

<style scoped>
.profile-form {
  container-type: inline-size;
  height: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  --space: clamp(16px, 2.2cqw, 32px);
  --line: 1px solid color-mix(in srgb, var(--text-color) 11%, transparent);
}
.profile-tabs {
  min-width: 0;
  min-height: 0;
  flex: 1 1 auto;
}
.profile-tabs :deep(> .el-tabs__header) {
  margin: 0;
  flex-shrink: 0;
}
.profile-tabs :deep(> .el-tabs__header .el-tabs__item) {
  gap: 8px;
  padding: 0 clamp(8px, 1.65cqw, 23px);
  height: 48px;
}
.profile-tabs :deep(> .el-tabs__header .el-tabs__nav-wrap::after) {
  height: 1px;
}
.profile-tabs :deep(> .el-tabs__content) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.profile-tabs :deep(> .el-tabs__content > .el-tab-pane:not(.basic-pane)) {
  padding: var(--space);
  height: 100%;
  overflow: auto;
  box-sizing: border-box;
}
.basic-pane {
  height: 100%;
  container-type: size;
  overflow: auto;
}
.basic-layout {
  display: grid;
  grid-template-columns: clamp(246px, 28%, 350px) minmax(0, 1fr);
  min-height: 100%;
  height: 100%;
}
.basic-layout.focus-description {
  grid-template-columns: minmax(0, 1fr);
}
.identity,
.description {
  display: flex;
  flex-direction: column;
  min-width: 0;
  box-sizing: border-box;
  padding: var(--space);
  gap: clamp(12px, 2vh, 22px);
}
.identity {
  background:
    linear-gradient(
      155deg,
      color-mix(in srgb, var(--primary-color) 7%, transparent),
      transparent 55%
    ),
    var(--sidebar-bg);
  border-right: var(--line);
  overflow: auto;
}
.identity > * {
  flex-shrink: 0;
  min-width: 0;
}
.identity :deep(.el-form-item) {
  margin-bottom: 0;
}
.identity :deep(.el-input__wrapper) {
  min-height: 36px;
}
.portrait {
  flex: 1 0 auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  border-top: var(--line);
  padding-top: 14px;
}
.portrait-heading,
.hint,
.description-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.portrait-heading {
  flex-wrap: wrap;
  font-size: 14px;
}
.portrait-heading span,
.description-toolbar label {
  margin-right: auto;
}
.portrait .el-button,
.description-toolbar .el-button {
  margin: 0;
  font-size: 13px;
}
.portrait-thumb {
  flex: 1;
  position: relative;
  min-height: 90px;
  padding: 0;
  border: 0;
  background: none;
  cursor: zoom-in;
  border-radius: 9px;
}
.portrait-thumb img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.portrait-thumb.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 9px;
  cursor: pointer;
  color: var(--text-color-secondary);
  border: 1px dashed color-mix(in srgb, var(--text-color) 22%, transparent);
  max-height: 210px;
}
.portrait-thumb:hover {
  background: color-mix(in srgb, var(--primary-color) 7%, transparent);
  color: var(--primary-color);
}
.description {
  gap: 12px;
  min-height: 230px;
}
.description-toolbar label[for] {
  cursor: text;
}
.description-toolbar label {
  font-size: 16px;
  font-weight: 600;
}
.description-input,
.description-preview {
  flex: 1;
  min-height: 0;
}
.description-input :deep(textarea),
.description-preview {
  height: 100%;
  line-height: 1.8;
  font-size: 15px;
  padding: 16px 20px;
  border-radius: 8px;
  background: var(--input-bg);
  color: var(--text-color);
  box-sizing: border-box;
}
.description-preview {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow: auto;
  border: var(--line);
  user-select: text;
}
.hint,
.save-state,
.library-placeholder {
  color: var(--text-color-secondary);
  font-size: 13px;
}
.hint {
  justify-content: space-between;
}
.hint span:first-child {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.hint span:last-child {
  flex: none;
}
.hint code {
  padding: 2px 5px;
  background: var(--card-bg);
  border-radius: 4px;
}
.hint b {
  color: var(--primary-color);
  font-weight: 500;
}
.save-state {
  padding: 8px 0 0;
}
.style-editor {
  height: calc(100% - 92px);
  min-height: 440px;
}
@media (min-width: 840px) {
  .embedded-header :deep(> .el-tabs__header .el-tabs__nav-wrap) {
    padding-inline: 142px;
  }
  .embedded-header :deep(> .el-tabs__header .el-tabs__nav-scroll) {
    display: flex;
    justify-content: safe center;
  }
  .embedded-header :deep(> .el-tabs__header .el-tabs__item) {
    height: 60px;
    font-size: 15px;
  }
}
@container (min-width:741px) and (max-height:660px) {
  .identity {
    padding-block: 16px;
    gap: 12px;
    --profile-avatar-size: clamp(108px, calc(40cqh - 90px), 144px);
  }
  .portrait {
    padding-top: 10px;
    gap: 6px;
  }
  .identity :deep(.el-form-item__label) {
    margin-bottom: 4px;
  }
}
@container (min-width:741px) and (max-height:510px) {
  .identity {
    padding-block: 12px;
    gap: 9px;
  }
  .portrait-thumb {
    min-height: 64px;
  }
}
@container (max-width:740px) {
  .basic-layout {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(230px, 1fr);
  }
  .basic-layout.focus-description {
    grid-template-rows: minmax(230px, 1fr);
  }
  .identity {
    display: grid;
    grid-template-columns: minmax(128px, 30%) minmax(0, 1fr);
    --profile-avatar-size: clamp(92px, 20cqw, 120px);
    gap: 10px 16px;
    border: 0;
    border-bottom: var(--line);
    overflow: visible;
    align-items: center;
  }
  .identity :deep(.avatar-actions .el-button) {
    padding-inline: 5px;
  }
  .identity .avatar-selector-root {
    grid-row: 1/3;
  }
  .portrait {
    grid-column: 1/-1;
    flex-direction: row;
    align-items: center;
    padding-top: 10px;
    flex-wrap: wrap;
  }
  .portrait-heading {
    flex: 1;
    gap: 6px;
  }
  .portrait-thumb,
  .portrait-thumb.empty {
    flex: 0 0 48px;
    height: 48px;
    min-height: 0;
    font-size: 0;
    gap: 0;
  }
  .description {
    padding: 14px;
    gap: 8px;
  }
  .description-input :deep(textarea),
  .description-preview {
    padding: 12px 14px;
  }
}
@container (max-width:510px) {
  .profile-tabs :deep(> .el-tabs__header .el-tabs__item svg) {
    display: none;
  }
  .profile-tabs :deep(> .el-tabs__header .el-tabs__item) {
    font-size: 13px;
    padding: 0 8px;
  }
  .identity {
    gap: 10px;
    padding: 12px;
  }
}
@container (max-width:288px) {
  .identity {
    grid-template-columns: minmax(0, 1fr);
  }
  .identity .avatar-selector-root {
    grid-row: auto;
  }
}
</style>
