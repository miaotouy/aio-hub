<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import {
  ExternalLink,
  Images,
  FilePlus2,
  History,
  Play,
  RotateCcw,
  Workflow,
  Trash2,
  RefreshCw,
  FolderOpen,
  ImagePlus,
} from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import DropZone from "@/components/common/DropZone.vue";
import { readWorkflow } from "./readWorkflow";
import BaseDialog from "@/components/common/BaseDialog.vue";
import WallpaperAssetPicker from "@/components/common/WallpaperAssetPicker.vue";
import GalleryMarks from "../media-generator/components/GalleryMarks.vue";
import { useGalleryPreview } from "../media-generator/composables/useGalleryPreview";
import { assetManagerEngine as assets } from "@/composables/useAssetManager";
import { backendToolsClient as tools } from "@/services/backend-tools-client";
import { openUrl } from "@/platform/native/opener";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { Asset } from "@/types/asset-management";
import type {
  AppCandidate,
  AppValue,
  ComfyApp,
} from "@/shared/runtime/comfyui";

const errors = createModuleErrorHandler("comfyui");
const library = ref<ComfyApp[]>([]);
const active = ref<ComfyApp>();
const values = ref<AppValue[]>([]);
const pictures = ref<Record<number, string>>({});
const picker = ref(false);
const imageIndex = ref(0);
const port = ref(8188);
const pending = ref(false);
const progress = ref("");
const taskId = ref("");
const problem = ref("");
const { showImages } = useGalleryPreview();
const results = ref<{ assetId: string; url: string; source: "comfyui" }[]>([]);
const current = ref(0);
const importing = ref(false);
const fileDialog = ref(false);
const filename = ref("");
const content = ref("");
const workflowDrop = {
  accept: [".json", ".png"],
  multiple: false,
  fileOnly: true,
  emitFiles: true,
  preferFileObjects: true,
  onDrop: (paths: string[]) => openImport(paths[0]),
  onFilesDropped: (files: File[]) => openImport(files[0]),
};
const recent = ref<AppCandidate[]>([]);
const candidate = ref<AppCandidate>();
const title = ref("");
const ready = computed(
  () =>
    active.value &&
    active.value.inputs.every(
      (input, i) =>
        values.value[i] != null && (input.kind !== "image" || !!values.value[i])
    )
);

async function perform(action: () => Promise<void>) {
  if (pending.value) return;
  pending.value = true;
  problem.value = "";
  try {
    await action();
  } catch (e) {
    problem.value = e instanceof Error ? e.message : "操作失败，请重试";
    errors.handle(e, { showToUser: false });
  } finally {
    pending.value = false;
    taskId.value = "";
    progress.value = "";
  }
}
function reset() {
  values.value = active.value?.inputs.map((field) => field.initial) ?? [];
  pictures.value = {};
}
function select(app?: ComfyApp) {
  if (app && active.value === app) return;
  active.value = app;
  if (app) port.value = app.port;
  reset();
  results.value = [];
  current.value = 0;
  problem.value = "";
}
async function refresh() {
  library.value = await tools.query<ComfyApp[]>("comfyui", "library", {});
  select(library.value[0]);
}
onMounted(() => perform(refresh));
function openImport(file?: File | string) {
  if (pending.value || !port.value) return;
  fileDialog.value = true;
  problem.value = "";
  content.value = "";
  filename.value = "";
  title.value = "";
  if (!file) return;
  void perform(async () => {
    const { name, json } = await readWorkflow(file);
    filename.value = name;
    title.value = name.replace(/(?:\.app)?\.(json|png)$/i, "").slice(0, 80);
    content.value = json;
  });
}
function closeImport() {
  fileDialog.value = false;
  content.value = "";
  problem.value = "";
}
function importFile() {
  if (!content.value || !title.value.trim() || !port.value) return;
  void perform(async () => {
    await tools.execute("comfyui", "importFile", {
      port: port.value,
      name: title.value,
      content: content.value,
    });
    await refresh();
    closeImport();
  });
}
function discover() {
  if (!port.value || pending.value) return;
  importing.value = true;
  candidate.value = undefined;
  recent.value = [];
  title.value = "";
  void perform(async () => {
    recent.value = await tools.query<AppCandidate[]>("comfyui", "recent", {
      port: port.value,
    });
    const first = recent.value.find((item) => !item.issue);
    if (first) choose(first);
  });
}
function choose(item: AppCandidate) {
  candidate.value = item;
  title.value = item.name;
}
function capture() {
  const selected = candidate.value;
  if (!selected || !title.value.trim()) return;
  void perform(async () => {
    await tools.execute("comfyui", "capture", {
      id: selected.id,
      port: port.value,
      name: title.value,
    });
    await refresh();
    importing.value = false;
  });
}
async function remove() {
  const app = active.value;
  if (!app) return;
  const ok = await ElMessageBox.confirm(
    `从收藏中移除「${app.name}」？原工作流和已生成图片将保留。`,
    "移除应用",
    { lockScroll: false, confirmButtonText: "移除", cancelButtonText: "取消" }
  ).then(
    () => true,
    () => false
  );
  if (ok)
    await perform(async () => {
      await tools.execute("comfyui", "remove", { id: app.id, port: app.port });
      await refresh();
    });
}
async function applyImage(i: number, asset: Asset) {
  const url = await assets.getAssetUrl(asset, true);
  pictures.value[i] = url;
  values.value[i] = asset.id;
}
function pickLocal(i: number) {
  document.getElementById(`comfy-file-${i}`)?.click();
}
function localFile(i: number, event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = "";
  if (!file) return;
  void perform(async () => {
    const asset = await assets.importAssetFromBytes(
      await file.arrayBuffer(),
      file.name,
      { origin: { type: "local", source: file.name, sourceModule: "comfyui" } }
    );
    await applyImage(i, asset);
  });
}
function run() {
  const app = active.value;
  if (!app || !ready.value) return;
  void perform(async () => {
    progress.value = "准备输入";
    const ids = await tools.execute<string[]>(
      "comfyui",
      "run",
      { id: app.id, port: app.port, values: [...values.value] },
      {
        onProgress(task) {
          taskId.value = task.id;
          progress.value = task.progress?.message || "准备输入";
        },
      }
    );
    const items = await Promise.all(
      ids.map(async (id) => {
        const asset = await assets.getAssetById(id);
        if (!asset) throw Error("图片已入库，请在资产管理中查看");
        return {
          assetId: id,
          url: await assets.getAssetUrl(asset),
          source: "comfyui" as const,
        };
      })
    );
    results.value = items;
    current.value = 0;
  });
}
async function stop() {
  try {
    await tools.cancel(taskId.value);
  } catch (e) {
    errors.error(e, "停止等待失败");
  }
}
function openComfy() {
  void openUrl(`http://127.0.0.1:${port.value}/`).catch((e) =>
    errors.error(e, "打开 ComfyUI 失败")
  );
}
</script>

<template>
  <div class="comfy">
    <header class="bar">
      <Workflow :size="18" /><strong>ComfyUI</strong>
      <div class="spacer" />
      <span class="muted">本机端口</span>
      <el-input-number
        v-model="port"
        :min="1"
        :max="65535"
        :precision="0"
        :controls="false"
        :disabled="pending"
        aria-label="本机端口"
        style="width: 84px"
      />
      <el-button :icon="ExternalLink" :disabled="!port" @click="openComfy"
        >打开 ComfyUI</el-button
      >
      <el-button :icon="History" :disabled="pending || !port" @click="discover"
        >运行历史</el-button
      >
      <el-button
        type="primary"
        :icon="FilePlus2"
        :disabled="pending || !port"
        @click="openImport()"
        >导入工作流</el-button
      >
    </header>
    <div class="workbench">
      <aside class="library">
        <div class="heading">
          我的应用 <span class="muted">{{ library.length }}</span>
        </div>
        <div class="scroll list">
          <button
            v-for="app in library"
            :key="app.port + app.id"
            class="row"
            :class="{ selected: active === app }"
            :disabled="pending"
            @click="select(app)"
          >
            <Workflow :size="17" /><span
              ><strong>{{ app.name }}</strong
              ><small
                >端口 {{ app.port }} · {{ app.inputs.length }} 项</small
              ></span
            >
          </button>
          <p v-if="!library.length" class="muted">还没有收藏的应用</p>
        </div>
        <el-button
          v-if="active"
          text
          :icon="Trash2"
          :disabled="pending"
          @click="remove"
          >移除收藏</el-button
        >
      </aside>
      <main>
        <div class="heading">
          {{ active?.name || "生成结果" }}
          <div class="spacer" />
          <GalleryMarks
            v-if="results[current]"
            :asset-id="results[current].assetId"
            source="comfyui"
          />
          <span v-if="results.length" class="muted"
            >已存入资产库 · {{ current + 1 }} / {{ results.length }}</span
          >
        </div>
        <div class="stage">
          <button
            type="button"
            v-if="results[current]"
            class="result"
            @click="showImages(results, current)"
          >
            <img
              :src="results[current].url"
              :alt="`查看第 ${current + 1} 张结果`"
            />
          </button>
          <div v-else class="empty">
            <Images :size="40" :stroke-width="1.35" />
            <strong>{{
              active ? "生成的图片将在这里显示" : "从 ComfyUI 收藏图片应用"
            }}</strong>
            <span>拖入工作流 JSON 或含工作流的 PNG 即可添加应用</span>
          </div>
          <DropZone
            v-bind="workflowDrop"
            overlay
            bare
            hide-content
            show-overlay-on-drag
            drag-overlay-text="导入工作流 JSON 或 PNG"
            :disabled="pending || !port || fileDialog || importing || picker"
          />
        </div>
        <div v-if="results.length > 1" class="strip">
          <button
            v-for="(item, i) in results"
            :key="i"
            :class="{ selected: i === current }"
            @click="current = i"
          >
            <img :src="item.url" :alt="`结果 ${i + 1}`" />
          </button>
        </div>
        <div
          v-if="problem && !importing && !fileDialog"
          class="notice"
          role="alert"
        >
          {{ problem }}
        </div>
      </main>
      <aside class="params">
        <div class="heading">
          输入参数
          <div class="spacer" />
          <el-button
            text
            size="small"
            :disabled="!active || pending"
            :icon="RotateCcw"
            @click="reset"
            >重置</el-button
          >
        </div>
        <div class="scroll fields">
          <span v-if="!active" class="muted">选择应用后在这里调整参数</span>
          <span v-else-if="!active.inputs.length" class="muted"
            >使用已保存的工作流参数</span
          >
          <div v-for="(field, i) in active?.inputs" :key="i" class="field">
            <span>{{ field.label }}</span>
            <template v-if="field.kind === 'image'">
              <img
                v-if="pictures[i]"
                :src="pictures[i]"
                alt="输入图片"
                class="source"
              />
              <div class="actions">
                <input
                  :id="`comfy-file-${i}`"
                  hidden
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  :disabled="pending"
                  @change="localFile(i, $event)"
                />
                <el-button
                  size="small"
                  :icon="FolderOpen"
                  :disabled="pending"
                  @click="pickLocal(i)"
                  >本地图片</el-button
                >
                <el-button
                  size="small"
                  :icon="ImagePlus"
                  :disabled="pending"
                  @click="
                    imageIndex = i;
                    picker = true;
                  "
                  >资产库</el-button
                >
              </div>
            </template>
            <el-select
              v-else-if="field.kind === 'choice'"
              v-model="values[i]"
              :disabled="pending"
              filterable
              :aria-label="field.label"
              ><el-option
                v-for="o in field.options"
                :key="String(o)"
                :value="o"
                :label="String(o)"
            /></el-select>
            <el-switch
              v-else-if="field.kind === 'boolean'"
              v-model="values[i]"
              :disabled="pending"
              :aria-label="field.label"
            />
            <el-input
              v-else-if="field.kind === 'text'"
              :model-value="String(values[i])"
              :type="field.multiline ? 'textarea' : 'text'"
              :autosize="{ minRows: 3, maxRows: 12 }"
              :disabled="pending"
              :aria-label="field.label"
              @update:model-value="values[i] = $event"
            />
            <el-input-number
              v-else
              :model-value="Number(values[i])"
              :min="field.min"
              :max="field.max"
              :step="field.step || (field.kind === 'integer' ? 1 : 0.01)"
              :precision="field.kind === 'integer' ? 0 : undefined"
              controls-position="right"
              :disabled="pending"
              :aria-label="field.label"
              @update:model-value="values[i] = $event ?? field.initial"
            />
          </div>
        </div>
        <footer>
          <small v-if="active">本机 :{{ active.port }}</small>
          <el-button
            type="primary"
            :icon="Play"
            :disabled="!ready || pending"
            :loading="!!progress"
            @click="run"
            >{{ progress || "运行应用" }}</el-button
          >
          <el-button
            v-if="taskId"
            text
            title="ComfyUI 队列中的任务会继续运行"
            @click="stop"
            >停止等待</el-button
          >
        </footer>
      </aside>
    </div>
    <BaseDialog
      :model-value="fileDialog"
      title="导入工作流"
      width="500px"
      :before-close="() => !pending"
      @update:model-value="closeImport"
    >
      <div class="file-import">
        <DropZone
          v-bind="workflowDrop"
          clickable
          :disabled="pending"
          :icon-size="30"
          :placeholder="filename || '拖入工作流 JSON 或含工作流的 PNG'"
        />
        <el-input
          v-if="content"
          v-model="title"
          :disabled="pending"
          maxlength="80"
          placeholder="应用名称"
          aria-label="应用名称"
          @keyup.enter="importFile"
        />
        <div class="explain">
          本机 :{{ port }} · 仅导入可信的工作流。APP Mode
          可调整公开参数，普通工作流使用文件中保存的参数。
        </div>
        <div v-if="problem" class="notice" role="alert">{{ problem }}</div>
      </div>
      <template #footer>
        <el-button :disabled="pending" @click="closeImport">取消</el-button>
        <el-button
          type="primary"
          :loading="pending"
          :disabled="pending || !title.trim() || !content"
          @click="importFile"
          >添加应用</el-button
        >
      </template>
    </BaseDialog>
    <BaseDialog
      v-model="importing"
      title="从运行历史收藏"
      width="560px"
      :before-close="() => !pending"
      @update:model-value="problem = ''"
    >
      <div class="explain">
        本机 :{{ port }} · 最近 50 次运行中成功的 APP Mode
        应用。收藏会保存本次执行图和参数，请仅选择可信工作流。
      </div>
      <div v-loading="pending" class="history">
        <button
          v-for="item in recent"
          :key="item.id"
          class="row"
          :disabled="pending || !!item.issue"
          :class="{ selected: candidate === item }"
          @click="choose(item)"
        >
          <Workflow :size="17" /><span
            ><strong>{{ item.name }}</strong
            ><small>{{
              item.issue ||
              `${item.created ? new Date(item.created).toLocaleString() : ""} · ${item.count} 项输入`
            }}</small></span
          >
        </button>
        <p v-if="!pending && !recent.length && !problem" class="muted">
          暂无应用。在 ComfyUI 的 APP Builder
          选择输入和图片输出，运行成功后刷新。
        </p>
      </div>
      <div v-if="problem" class="notice" role="alert">{{ problem }}</div>
      <el-input
        v-if="candidate"
        v-model="title"
        :disabled="pending"
        maxlength="80"
        placeholder="应用名称"
        aria-label="应用名称"
        @keyup.enter="capture"
      />
      <template #footer>
        <el-button :icon="RefreshCw" :disabled="pending" @click="discover"
          >刷新</el-button
        >
        <el-button
          :disabled="pending"
          @click="
            importing = false;
            problem = '';
          "
          >取消</el-button
        >
        <el-button
          type="primary"
          :disabled="pending || !title.trim() || !candidate"
          @click="capture"
          >收藏应用</el-button
        >
      </template>
    </BaseDialog>
    <WallpaperAssetPicker
      v-model="picker"
      mode="pick"
      @pick="(asset) => perform(() => applyImage(imageIndex, asset))"
    />
  </div>
</template>

<style scoped>
.comfy,
.workbench,
.library,
.params,
main,
.stage,
.field,
footer,
.empty {
  display: flex;
  min-width: 0;
  min-height: 0;
}
.comfy,
.library,
.params,
main,
.field,
footer,
.empty {
  flex-direction: column;
}
.comfy {
  height: 100%;
  color: var(--text-color);
  font-size: 14px;
  container-type: inline-size;
}
.bar,
.heading,
.actions,
.strip,
.row {
  display: flex;
  align-items: center;
  gap: 9px;
}
.bar,
.heading {
  flex-shrink: 0;
  border-bottom: 1px solid var(--border-color);
  padding: 0 16px;
}
.bar,
.library,
.params,
.heading {
  backdrop-filter: blur(var(--ui-blur));
}
.bar,
.heading {
  background: var(--card-bg);
}
.bar {
  min-height: 56px;
  flex-wrap: wrap;
  padding-block: 6px;
  box-sizing: border-box;
}
.bar strong {
  font-size: 16px;
}
.bar .el-button + .el-button,
.actions .el-button + .el-button,
footer .el-button + .el-button {
  margin: 0;
}
.heading {
  height: 44px;
  font-weight: 600;
  overflow-wrap: anywhere;
  overflow: auto;
}
.spacer,
.workbench,
main,
.stage,
.scroll {
  flex: 1;
}
.library,
.params {
  background: var(--sidebar-bg);
}
.library {
  width: clamp(200px, 21%, 265px);
  border-right: 1px solid var(--border-color);
}
.library > .el-button {
  margin: 10px;
}
.params {
  width: clamp(270px, 27%, 380px);
  border-left: 1px solid var(--border-color);
}
.scroll,
.history,
.strip {
  overflow: auto;
  min-height: 0;
}
.list,
.strip {
  padding: 10px;
}
.muted,
small,
.explain,
.empty {
  color: var(--el-text-color-secondary);
  font-weight: 400;
  line-height: 1.6;
  font-size: 13px;
}
small {
  display: block;
  font-size: 12px;
}
.row,
.strip button {
  cursor: pointer;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-color);
  border-radius: 7px;
  text-align: left;
  font: inherit;
}
.row {
  width: 100%;
  padding: 11px 10px;
  margin-bottom: 4px;
  overflow-wrap: anywhere;
}
.row svg {
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}
.row:disabled {
  cursor: default;
  opacity: 0.65;
}
.row:not(:disabled):hover,
.strip button:hover {
  background: color-mix(in srgb, var(--el-color-primary) 7%, transparent);
}
.row.selected,
.strip button.selected {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  border-color: color-mix(in srgb, var(--el-color-primary) 40%, transparent);
}
.row.selected svg,
.row.selected strong {
  color: var(--el-color-primary);
}
.stage {
  position: relative;
  align-items: center;
  justify-content: center;
  padding: 16px;
  overflow: hidden;
}
.result {
  border: 0;
  padding: 0;
  background: transparent;
  cursor: zoom-in;
}
.result,
.result img {
  object-fit: contain;
  width: 100%;
  height: 100%;
}
.empty {
  align-items: center;
  text-align: center;
  max-width: 300px;
  gap: 9px;
}
.empty strong {
  font-size: 15px;
  color: var(--text-color);
}
.strip {
  border-top: 1px solid var(--border-color);
  flex-shrink: 0;
}
.strip button {
  padding: 3px;
  display: flex;
}
.strip img {
  width: 60px;
  height: 54px;
  border-radius: 4px;
  object-fit: cover;
}
.fields,
footer {
  padding: 16px;
}
.field {
  align-items: stretch;
  gap: 8px;
  margin-bottom: 20px;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.field .el-input-number {
  width: 100%;
}
.source {
  width: 100%;
  max-height: 160px;
  object-fit: contain;
  background: var(--input-bg);
  border-radius: 6px;
}
footer {
  gap: 8px;
  border-top: 1px solid var(--border-color);
  flex-shrink: 0;
}
.notice {
  color: var(--el-color-danger);
  padding: 12px;
  max-height: 120px;
  overflow: auto;
  overflow-wrap: anywhere;
}
.file-import {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  overflow-wrap: anywhere;
}
.history {
  min-height: 80px;
  max-height: 40vh;
  margin: 12px 0;
}
@container (max-width:780px) {
  .workbench {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 246px;
    grid-template-rows: minmax(96px, 29%) minmax(0, 1fr);
  }
  .params {
    grid-column: 2;
    grid-row: 1/3;
    width: auto;
  }
  .library {
    width: auto;
    border-right: 0;
    border-bottom: 1px solid var(--border-color);
    display: grid;
    grid-template-columns: 1fr auto;
    grid-template-rows: 38px minmax(0, 1fr);
  }
  .library .scroll {
    grid-column: 1/3;
  }
  .library > .el-button {
    grid-area: 1/2;
    margin: 3px;
  }
  .library .heading {
    height: auto;
  }
  .bar {
    padding: 8px;
  }
  .bar > .muted {
    display: none;
  }
  .fields,
  footer {
    padding: 10px;
  }
}
</style>
