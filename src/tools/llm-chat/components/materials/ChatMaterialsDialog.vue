<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Grid2X2, ImagePlus, RefreshCw, Search, ZoomIn } from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import { showOpenDialog } from "@/platform/modules/dialog";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { openLocalSheet, sheetSource } from "@/composables/useStickerSheet";
import { useImageViewer } from "@/composables/useImageViewer";
import {
  imageFilters,
  importMaterials,
  listAgentImages,
  listMaterials,
  removeMaterial,
  useMaterialOwners,
  type Library,
  type Material,
} from "./chatMaterials";
const emit = defineEmits<{ close: [] }>();
const props = defineProps<{ attach: (paths: string[]) => Promise<void> }>();
const { agent, profile } = useMaterialOwners();
const viewer = useImageViewer();
const errors = createModuleErrorHandler("ChatMaterials");
const tab = ref<"profile" | "public" | "agent">(
  profile.value ? "profile" : "public"
);
const owner = computed<Library | undefined>(() =>
  tab.value === "profile" && profile.value
    ? { kind: "profile", id: profile.value.id }
    : tab.value === "public"
      ? { kind: "public" }
      : undefined
);
const items = ref<Material[]>([]),
  query = ref(""),
  selected = ref<string[]>([]),
  busy = ref(false),
  loading = ref(false),
  failure = ref("");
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
    const byPath = new Map(items.value.map((image) => [image.path, image]));
    return selected.value
      .map((path) => byPath.get(path))
      .filter((image) => image !== undefined);
  }
  const term = query.value.trim().toLowerCase();
  return items.value.filter((image) =>
    (image.name + " " + (image.group ?? "")).toLowerCase().includes(term)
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
let revision = 0;
async function refresh() {
  const version = ++revision;
  failure.value = "";
  loading.value = true;
  try {
    const result = owner.value
      ? await listMaterials(owner.value)
      : tab.value === "agent" && agent.value
        ? await listAgentImages(agent.value)
        : [];
    if (version !== revision) return;
    items.value = result;
    const available = new Set(result.map((item) => item.path));
    selected.value = selected.value.filter((path) => available.has(path));
  } catch (error) {
    if (version === revision) {
      items.value = [];
      selected.value = [];
      failure.value = "读取图片失败，请刷新重试。";
    }
    errors.handle(error, { showToUser: false });
  } finally {
    if (version === revision) loading.value = false;
  }
}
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
    selected.value = [];
    query.value = "";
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
    paths = selected.value.slice();
  busy.value = true;
  try {
    if (action === "attach") {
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
      await ElMessageBox.confirm(
        "从图库移除所选的 " +
          paths.length +
          " 张图片？已导入聊天的附件会保留。",
        "移除素材",
        { lockScroll: false, type: "warning" }
      );
      for (const path of paths) await removeMaterial(target, path);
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
    title="聊天素材"
    width="840px"
    height="min(760px, 90vh)"
    :before-close="() => !busy"
    @update:model-value="emit('close')"
  >
    <template #content>
      <div class="library">
        <div class="library-toolbar">
          <el-radio-group v-model="tab" :disabled="busy" aria-label="素材来源">
            <el-radio-button value="public">Chat 公共</el-radio-button>
            <el-radio-button value="profile" :disabled="!profile"
              >用户档案</el-radio-button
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
            libraryName
          }}</span>
          <span class="count"
            >{{ shown.length
            }}<template v-if="selectedOnly || query.trim()">
              / {{ items.length }}</template
            >
            张</span
          >
          <el-button
            v-if="owner"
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
            @click="openLocalSheet"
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
        <div ref="grid" v-loading="loading" class="material-grid">
          <div v-if="!loading && !shown.length" class="empty">
            {{
              failure ||
              (query.trim()
                ? "没有匹配的图片"
                : tab === "agent"
                  ? "在智能体资产中添加图片后可在这里选用。"
                  : "点击「导入图片」添加常用素材。")
            }}
          </div>
          <div
            v-for="image in shown"
            :key="image.path"
            class="material-card"
            :class="{ selected: selected.includes(image.path) }"
          >
            <label>
              <img :src="image.src" alt="" loading="lazy" />
              <input
                v-model="selected"
                type="checkbox"
                :value="image.path"
                :disabled="busy || loading"
              />
              <span
                class="caption"
                :title="
                  image.group ? image.group + ' / ' + image.name : image.name
                "
              >
                <span v-if="image.group" class="group"
                  >{{ image.group }} / </span
                >{{ image.name }}
              </span>
            </label>
            <button
              type="button"
              class="preview"
              :aria-label="'预览 ' + image.name"
              title="预览"
              @click="viewer.show(image.path)"
            >
              <ZoomIn :size="16" />
            </button>
          </div>
        </div>
      </div>
    </template>
    <template #footer>
      <div class="selection">
        <template v-if="selected.length">
          <el-button
            link
            type="primary"
            :disabled="busy"
            :aria-pressed="selectedOnly"
            @click="
              selectedOnly = !selectedOnly;
              query = '';
            "
            >{{ selectedOnly ? "返回图库" : "查看已选" }}</el-button
          >
          <el-button link :disabled="busy" @click="selected = []"
            >清空选择</el-button
          >
          <el-button
            v-if="owner"
            link
            type="danger"
            :disabled="busy || loading"
            @click="manage('remove')"
            >从图库移除</el-button
          >
        </template>
      </div>
      <el-button :disabled="busy" @click="emit('close')">取消</el-button>
      <el-button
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
