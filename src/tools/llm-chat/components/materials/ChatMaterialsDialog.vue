<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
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
const shown = computed(() =>
  items.value.filter((m) =>
    (m.name + " " + (m.group ?? ""))
      .toLowerCase()
      .includes(query.value.trim().toLowerCase())
  )
);
watch(sheetSource, (source) => {
  if (!source) void refresh();
});
let revision = 0;
async function refresh() {
  const version = ++revision;
  items.value = [];
  selected.value = [];
  failure.value = "";
  loading.value = true;
  try {
    const result = owner.value
      ? await listMaterials(owner.value)
      : tab.value === "agent" && agent.value
        ? await listAgentImages(agent.value)
        : [];
    if (version === revision) items.value = result;
  } catch (error) {
    if (version === revision) failure.value = "读取图片失败，请刷新重试。";
    errors.handle(error, { showToUser: false });
  } finally {
    if (version === revision) loading.value = false;
  }
}
watch(
  [
    tab,
    () => profile.value?.id,
    () => agent.value?.id,
    () => agent.value?.assets,
  ],
  () => {
    query.value = "";
    void refresh();
  },
  { immediate: true }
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
    width="780px"
    height="min(660px, 84vh)"
    :before-close="() => !busy"
    @update:model-value="emit('close')"
  >
    <template #content>
      <div class="library">
        <div class="library-toolbar">
          <el-radio-group v-model="tab" :disabled="busy"
            ><el-radio-button value="public">Chat 公共</el-radio-button
            ><el-radio-button value="profile" :disabled="!profile"
              >用户档案</el-radio-button
            ><el-radio-button value="agent" :disabled="!agent"
              >当前角色</el-radio-button
            ></el-radio-group
          >
          <el-input v-model="query" placeholder="搜索图片" clearable />
          <el-button v-if="owner" :disabled="busy" @click="manage('add')"
            >导入图片</el-button
          >
        </div>
        <div class="summary">
          <el-button
            link
            type="primary"
            :disabled="busy"
            @click="openLocalSheet"
            >切分本地拼图</el-button
          >
          <span
            >{{
              tab === "agent"
                ? agent?.name
                : tab === "profile"
                  ? profile?.displayName || profile?.name
                  : "所有身份共用"
            }}
            · {{ shown.length }} 张</span
          ><el-button link :disabled="busy || loading" @click="refresh"
            >刷新</el-button
          >
        </div>
        <div v-loading="loading" class="material-grid">
          <span v-if="!loading && !shown.length" class="empty">{{
            failure ||
            (query
              ? "没有匹配的图片"
              : tab === "agent"
                ? "在智能体资产中添加图片后可在这里选用。"
                : "点击「导入图片」添加常用素材。")
          }}</span>
          <label
            v-for="image in shown"
            :key="image.path"
            :class="{ selected: selected.includes(image.path) }"
          >
            <img :src="image.src" alt="" loading="lazy" />
            <input
              type="checkbox"
              :value="image.path"
              v-model="selected"
              :disabled="busy"
            />
            <span :title="image.name"
              >{{ image.group ? image.group + " / " : ""
              }}{{ image.name }}</span
            >
            <button type="button" @click.prevent="viewer.show(image.path)">
              预览
            </button>
          </label>
        </div>
      </div>
    </template>
    <template #footer>
      <el-button
        v-if="owner"
        link
        type="danger"
        :disabled="busy || !selected.length"
        @click="manage('remove')"
        >移除所选</el-button
      >
      <span style="flex: 1" />
      <el-button :disabled="busy" @click="emit('close')">取消</el-button>
      <el-button
        type="primary"
        :loading="busy"
        :disabled="!selected.length"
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
.summary {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.library-toolbar .el-input {
  flex: 1;
  min-width: 140px;
}
.summary {
  justify-content: space-between;
  color: var(--text-color-secondary);
  font-size: 13px;
}
.material-grid {
  flex: 1;
  overflow-y: auto;
  display: grid;
  align-content: start;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 10px;
}
.material-grid label {
  position: relative;
  overflow: hidden;
  padding: 6px;
  border-radius: 8px;
  text-align: center;
  border: 1px solid var(--border-color);
  background: var(--card-bg);
  cursor: pointer;
}
.material-grid label:hover,
.material-grid label.selected {
  border-color: var(--el-color-primary);
}
.material-grid img {
  display: block;
  width: 100%;
  aspect-ratio: 1;
  object-fit: contain;
}
.material-grid span {
  display: block;
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  margin-top: 5px;
}
.material-grid input {
  position: absolute;
  top: 6px;
  left: 6px;
  accent-color: var(--el-color-primary);
}
.material-grid button {
  position: absolute;
  right: 6px;
  top: 6px;
  font-size: 12px;
  padding: 3px 6px;
  background: var(--floating-card-bg);
  color: var(--text-color);
  cursor: pointer;
  border: 1px solid var(--border-color);
  border-radius: 5px;
}
.empty {
  grid-column: 1/-1;
  text-align: center;
  color: var(--text-color-secondary);
  padding: 56px 0;
}
</style>
