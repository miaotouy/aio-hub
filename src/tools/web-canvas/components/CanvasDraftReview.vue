<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, ref, shallowRef, watch } from "vue";
import { ElMessageBox } from "element-plus";
import { listen } from "@/platform/native/events";
import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";
import type { CanvasDraft, CanvasFileState } from "@/shared/canvas/files";
import { customMessage } from "@/utils/customMessage";
import { canvasDraftClient } from "../services/canvasDraftClient";
import CanvasRevisionFrame from "./CanvasRevisionFrame.vue";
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
const tab = ref<"preview" | "diff" | "project">("preview");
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
    (tab.value === "preview"
      ? rendered.value
      : tab.value === "diff" && !!change.value)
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
    if (tab.value !== "diff" || details.value) return;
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
    tab.value = "preview";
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
function show(next: typeof tab.value, path?: string) {
  if (next !== tab.value) rendered.value = false;
  tab.value = next;
  if (path) selected.value = path;
  if (next === "diff" && !details.value) void refresh();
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
    width="min(1160px, 95vw)"
    top="6vh"
    :title="state ? `审查工作稿 · ${state.metadata.name}` : '审查工作稿'"
  >
    <div v-if="actionError || error" class="review-warning" role="alert">
      {{ actionError || error }}
      <el-button link @click="reload">刷新</el-button>
    </div>
    <section v-if="open && draft && state" class="review">
      <aside>
        <strong
          >{{ draft.status === "editing" ? "编辑中" : "待审查" }} ·
          {{ draft.paths.length }} 个文件</strong
        >
        <p v-if="draft.conflicts.length" class="review-warning">
          项目原件已变化，请让智能体先合并标记的文件。
        </p>
        <button
          v-for="path in draft.paths"
          :key="path"
          :aria-pressed="tab === 'diff' && selected === path"
          @click="show('diff', path)"
        >
          <span>{{ path }}</span
          ><small v-if="draft.conflicts.includes(path)">冲突</small>
        </button>
      </aside>
      <main>
        <nav>
          <button :aria-pressed="tab === 'preview'" @click="show('preview')">
            工作稿预览
          </button>
          <button :aria-pressed="tab === 'diff'" @click="show('diff')">
            文件差异
          </button>
          <button :aria-pressed="tab === 'project'" @click="show('project')">
            已保存项目
          </button>
          <el-button link :loading="loading" @click="reload">刷新</el-button>
        </nav>
        <div class="surface">
          <CanvasRevisionFrame
            v-if="tab !== 'diff'"
            :key="state.revision + tab + retry"
            :state="state"
            :canvas-id="canvasId"
            :revision="state.revision"
            :project="tab === 'project'"
            @paintable="rendered = true"
            @failed="rendered = false"
          />
          <RichCodeEditor
            v-else-if="change"
            :key="draft.revision + change.path"
            diff
            read-only
            :language="change.path.split('.').pop()"
            :original="change.before.content ?? ''"
            :modified="change.after"
            :options="{
              renderSideBySide: false,
              minimap: { enabled: false },
              wordWrap: 'on',
            }"
          />
          <p v-else-if="loading">正在读取差异…</p>
        </div>
      </main>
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
.review {
  display: grid;
  grid-template-columns: clamp(144px, 22%, 270px) minmax(0, 1fr);
  height: min(66vh, 800px);
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  font-size: 13px;
}
aside {
  padding: 12px 8px;
  background: var(--sidebar-bg);
  overflow: auto;
  border-right: 1px solid var(--border-color);
}
strong {
  display: block;
  margin: 0 8px 12px;
}
button:not(.el-button) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
button:not(.el-button):hover,
button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  color: var(--el-color-primary);
}
aside button {
  width: 100%;
  text-align: left;
  overflow-wrap: anywhere;
}
small {
  flex: none;
}
small,
.review-warning {
  color: var(--el-color-warning);
}
.review-warning {
  margin: 0 0 8px;
  overflow-wrap: anywhere;
}
main {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
nav {
  display: flex;
  flex-wrap: wrap;
  padding: 4px;
  gap: 4px;
  border-bottom: 1px solid var(--border-color);
}
nav .el-button {
  margin-left: auto;
}
.surface {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.surface > * {
  height: 100%;
}
</style>
