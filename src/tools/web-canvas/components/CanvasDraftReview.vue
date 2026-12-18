<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { listen } from "@/platform/native/events";
import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";
import type { CanvasDraft, CanvasFileState } from "@/shared/canvas/files";
import { customMessage } from "@/utils/customMessage";
import { canvasDraftClient } from "../services/canvasDraftClient";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  Maximize2,
  Minimize2,
  RefreshCw,
} from "lucide-vue-next";
import { useResizable } from "@/composables/useResizable";
import { compareCanvasWindows } from "../composables/useCanvasWindowManager";
import CanvasReviewStage from "./CanvasReviewStage.vue";
const RichCodeEditor = defineAsyncComponent(
  () => import("@/components/common/RichCodeEditor.vue")
);
const props = defineProps<{ canvasId: string; draftId: string }>();
const open = defineModel<boolean>({ required: true });
const state = shallowRef<CanvasFileState>();
const draft = computed(() =>
  state.value?.draft?.id === props.draftId ? state.value.draft : undefined
);
const details = shallowRef<CanvasDraft>();
const mode = ref<"project" | "both" | "draft">("draft");
const viewport = ref(0);
const fullscreen = ref(false);
const opening = ref(false);
const showFiles = ref(false);
const sideBySide = ref(false);
const filesHeight = ref(250);
const { startResize, isResizing } = useResizable({
  size: filesHeight,
  direction: "bottom",
  minSize: 100,
  maxSize: 1600,
});
const selected = ref("");
const change = computed(() =>
  details.value?.changes.find((file) => file.path === selected.value)
);
const error = ref("");
const actionError = ref("");
const loading = ref(false);
const busy = ref(false);
const rendered = ref(false);
const retry = ref(0);
function reload() {
  rendered.value = false;
  retry.value++;
  void refresh();
}
let generation = 0;
let lifetime = 0;
const canAccept = computed(
  () =>
    draft.value?.status === "ready" &&
    !draft.value.conflicts.length &&
    !busy.value &&
    !loading.value &&
    !error.value &&
    mode.value !== "project" &&
    (rendered.value || (showFiles.value && !!change.value))
);

async function refresh() {
  const { canvasId, draftId } = props;
  const request = ++generation;
  loading.value = true;
  error.value = "";
  try {
    const snapshot = await backendCanvasFilesClient.state(canvasId);
    if (request !== generation) return;
    if (state.value?.revision !== snapshot.revision) rendered.value = false;
    state.value = snapshot;
    if (!draft.value) {
      details.value = undefined;
      return;
    }
    if (!draft.value.paths.includes(selected.value))
      selected.value = draft.value.paths[0];
    if (details.value?.revision !== draft.value.revision)
      details.value = undefined;
    if (!showFiles.value || details.value) return;
    const detail = await canvasDraftClient.read(canvasId, draftId);
    if (request !== generation) return;
    if (detail.id !== draftId || detail.revision !== draft.value.revision)
      throw new Error("工作稿已更新，请刷新差异");
    details.value = detail;
  } catch (failure) {
    if (request === generation)
      error.value =
        failure instanceof Error ? failure.message : "工作稿读取失败，请重试";
  } finally {
    if (request === generation) loading.value = false;
  }
}
watch(
  [open, () => props.canvasId, () => props.draftId],
  async ([visible], _, cleanup) => {
    const instance = ++lifetime;
    let stop: (() => void) | undefined;
    cleanup(() => {
      ++generation;
      ++lifetime;
      stop?.();
    });
    state.value = undefined;
    details.value = undefined;
    rendered.value = busy.value = false;
    mode.value = "draft";
    viewport.value = 0;
    fullscreen.value = showFiles.value = opening.value = false;
    actionError.value = error.value = selected.value = "";
    if (!visible) return;
    loading.value = true;
    try {
      stop = await listen("canvas-files://changed", () => void refresh());
      if (instance !== lifetime) {
        stop();
        return;
      }
    } catch {
      if (instance !== lifetime) return;
      actionError.value = "自动更新连接失败，请手动刷新工作稿。";
    }
    await refresh();
  },
  { immediate: true }
);
function toggleFiles() {
  showFiles.value = !showFiles.value;
  if (showFiles.value && !details.value) void refresh();
}
async function compare() {
  if (!state.value || opening.value) return;
  const instance = lifetime;
  opening.value = true;
  actionError.value = "";
  try {
    await compareCanvasWindows(props.canvasId, state.value.metadata.name);
    if (instance === lifetime) open.value = false;
  } catch (failure) {
    if (instance === lifetime)
      actionError.value =
        failure instanceof Error
          ? failure.message
          : "双窗口对照打开失败，请重试";
  } finally {
    if (instance === lifetime) opening.value = false;
  }
}
async function decide(accept: boolean) {
  const reviewed = draft.value;
  if (
    !reviewed ||
    busy.value ||
    loading.value ||
    error.value ||
    (accept && !canAccept.value)
  )
    return;
  const instance = lifetime;
  const input = {
    canvasId: props.canvasId,
    draftId: reviewed.id,
    expectedRevision: reviewed.revision,
  };
  busy.value = true;
  actionError.value = "";
  try {
    if (!accept) {
      try {
        await ElMessageBox.confirm(
          `放弃工作稿中 ${reviewed.paths.length} 个文件的改动？项目文件会保留。`,
          "放弃工作稿",
          {
            lockScroll: false,
            confirmButtonText: "放弃改动",
            cancelButtonText: "保留工作稿",
            type: "warning",
          }
        );
      } catch {
        return;
      }
      if (instance !== lifetime) return;
      if (draft.value?.revision !== reviewed.revision)
        throw new Error("工作稿已更新，请查看最新改动后再放弃。");
      await canvasDraftClient.discard(input);
    } else await canvasDraftClient.accept(input);
    if (instance !== lifetime) return;
    customMessage.success(accept ? "已将整批改动保存到项目" : "已放弃工作稿");
    open.value = false;
  } catch (failure) {
    if (instance !== lifetime) return;
    actionError.value =
      failure instanceof Error
        ? failure.message
        : "处理失败，请查看最新工作稿后重试";
    await refresh();
  } finally {
    if (instance === lifetime) busy.value = false;
  }
}
</script>
<template>
  <el-dialog
    v-model="open"
    append-to-body
    destroy-on-close
    :lock-scroll="false"
    class="canvas-review-dialog"
    width="min(1440px, 96vw)"
    top="4vh"
    :fullscreen="fullscreen"
    :title="state ? `预览改动 · ${state.metadata.name}` : '预览改动'"
  >
    <div v-if="actionError || error" class="review-warning" role="alert">
      {{ actionError || error }}
      <el-button link @click="reload">刷新</el-button>
    </div>
    <section
      v-if="open && draft && state"
      class="review"
      :class="{ resizing: isResizing }"
    >
      <div class="toolbar">
        <nav aria-label="预览版本">
          <button :aria-pressed="mode === 'project'" @click="mode = 'project'">
            已保存
          </button>
          <button :aria-pressed="mode === 'draft'" @click="mode = 'draft'">
            工作稿
          </button>
          <button :aria-pressed="mode === 'both'" @click="mode = 'both'">
            <Columns2 :size="15" />并排对照
          </button>
        </nav>
        <div class="tools">
          <select v-model="viewport" aria-label="预览宽度">
            <option :value="0">自适应</option>
            <option :value="1440">桌面 · 1440 px</option>
            <option :value="768">平板 · 768 px</option>
            <option :value="390">手机 · 390 px</option>
          </select>
          <button :disabled="opening" @click="compare">
            <Copy :size="15" />双窗口
          </button>
          <button
            aria-label="刷新预览"
            title="刷新预览"
            :disabled="loading"
            @click="reload"
          >
            <RefreshCw :size="15" />
          </button>
          <button
            :aria-label="fullscreen ? '退出全屏' : '全屏预览'"
            :title="fullscreen ? '退出全屏' : '全屏预览'"
            @click="fullscreen = !fullscreen"
          >
            <Minimize2 v-if="fullscreen" :size="15" /><Maximize2
              v-else
              :size="15"
            />
          </button>
        </div>
      </div>
      <p v-if="draft.conflicts.length" class="review-warning" role="alert">
        {{ draft.conflicts.length }}
        个文件的原件有变化，请让智能体合并后再接受。
      </p>
      <CanvasReviewStage
        :key="retry"
        :canvas-id="canvasId"
        :state="state"
        :mode="mode"
        :viewport="viewport"
        @paintable="rendered = true"
        @failed="rendered = false"
      />
      <div class="files-bar">
        <div v-if="showFiles" class="resize" @mousedown.left="startResize" />
        <button :aria-expanded="showFiles" @click="toggleFiles">
          <ChevronDown v-if="showFiles" :size="15" /><ChevronRight
            v-else
            :size="15"
          />
          文件改动 · {{ draft.paths.length }}
        </button>
        <span v-if="draft.status === 'editing'">编辑中</span>
        <button
          v-if="showFiles"
          class="diff-mode"
          :aria-pressed="sideBySide"
          @click="sideBySide = !sideBySide"
        >
          <Columns2 :size="14" />左右差异
        </button>
      </div>
      <div
        v-if="showFiles"
        class="changes"
        :style="{ height: `${filesHeight}px` }"
      >
        <aside>
          <button
            v-for="path in draft.paths"
            :key="path"
            :aria-pressed="selected === path"
            @click="selected = path"
          >
            <span>{{ path }}</span
            ><small v-if="draft.conflicts.includes(path)">冲突</small>
          </button>
        </aside>
        <RichCodeEditor
          v-if="change"
          :key="draft.revision + change.path + sideBySide"
          diff
          read-only
          :language="change.path.split('.').pop()"
          :original="change.before.content ?? ''"
          :modified="change.after"
          :options="{
            renderSideBySide: sideBySide,
            useInlineViewWhenSpaceIsLimited: false,
            minimap: { enabled: false },
            wordWrap: 'on',
          }"
        />
        <p v-else-if="loading">正在读取差异…</p>
      </div>
    </section>
    <p v-else-if="!error">
      {{ loading ? "正在读取工作稿…" : "这批改动已结束。" }}
    </p>
    <template #footer>
      <el-button
        v-if="draft"
        type="danger"
        link
        :disabled="busy || loading || !!error"
        @click="decide(false)"
        >放弃改动</el-button
      >
      <el-button @click="open = false">{{
        draft ? "稍后处理" : "关闭"
      }}</el-button>
      <el-button
        v-if="draft"
        type="primary"
        :disabled="!canAccept"
        @click="decide(true)"
        >接受全部</el-button
      >
    </template>
  </el-dialog>
</template>
<style scoped>
:global(.el-dialog.canvas-review-dialog) {
  display: flex;
  flex-direction: column;
  height: 92vh;
  min-height: min(340px, 100vh);
  margin-bottom: 0;
}
:global(.el-dialog.canvas-review-dialog.is-fullscreen) {
  height: 100vh;
}
:global(.canvas-review-dialog .el-dialog__body) {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
:global(.canvas-review-dialog .el-dialog__title) {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.review {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  font-size: 13px;
}
.toolbar,
nav,
.tools,
.files-bar,
button:not(.el-button) {
  display: flex;
  align-items: center;
  gap: 5px;
}
.toolbar,
.files-bar {
  padding: 5px 8px;
  flex-wrap: wrap;
}
.toolbar {
  justify-content: space-between;
  border-bottom: 1px solid var(--border-color);
}
.tools {
  margin-left: auto;
  flex-wrap: wrap;
}
select,
button:not(.el-button) {
  padding: 6px 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
select {
  background: var(--input-bg);
  border: 1px solid var(--border-color);
}
option {
  background: var(--el-bg-color);
  color: var(--text-primary);
}
button:not(.el-button):hover,
button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
}
.files-bar {
  position: relative;
  border-top: 1px solid var(--border-color);
  color: var(--text-secondary);
  padding-block: 2px;
}
.diff-mode {
  margin-left: auto;
}
.resize {
  position: absolute;
  inset: -4px 0 auto;
  height: 7px;
  cursor: row-resize;
  z-index: 1;
}
.resize:hover,
.resizing .resize {
  background: color-mix(in srgb, var(--el-color-primary) 30%, transparent);
}
.resizing :deep(iframe) {
  pointer-events: none;
}
.changes {
  display: grid;
  grid-template-columns: clamp(104px, 20%, 250px) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  max-height: min(65%, max(90px, 100% - 190px));
  flex-shrink: 0;
  border-top: 1px solid var(--border-color);
  overflow: hidden;
}
aside {
  padding: 6px;
  background: var(--sidebar-bg);
  overflow: auto;
  border-right: 1px solid var(--border-color);
}
aside button {
  width: 100%;
  text-align: left;
  overflow-wrap: anywhere;
  justify-content: space-between;
}
small {
  flex: none;
}
small,
.review-warning {
  color: var(--el-color-warning);
}
.review-warning {
  margin: 6px 10px;
  overflow-wrap: anywhere;
}
@media (max-height: 470px) {
  :global(.el-dialog.canvas-review-dialog) {
    margin-top: 0;
    height: 100vh;
    padding: 8px;
  }
  :global(.canvas-review-dialog .el-dialog__header) {
    padding-bottom: 4px;
  }
  :global(.canvas-review-dialog .el-dialog__footer) {
    padding-top: 4px;
  }
  .review {
    overflow: auto;
  }
  .review :deep(.stage) {
    min-height: 130px;
  }
}
@media (max-width: 520px) {
  .toolbar,
  .tools,
  nav {
    gap: 2px;
  }
  .tools {
    margin-left: 0;
  }
  .tools button:not(.el-button) {
    padding: 6px;
  }
  select {
    max-width: 105px;
  }
}
</style>
