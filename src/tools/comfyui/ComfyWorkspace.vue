<!-- Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import {
  Download,
  ExternalLink,
  ChevronDown,
  Settings2,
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
  FileText,
} from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import DropZone from "@/components/common/DropZone.vue";
import { readWorkflow } from "./readWorkflow";
import ComfyConnectionDialog from "./ComfyConnectionDialog.vue";
import ComfyWorkflowDialog from "./ComfyWorkflowDialog.vue";
import { execute, query, publishedApp } from "./comfyClient";
import { save } from "@/platform/native/dialog";
import { writeTextFile } from "@/platform/native/fs";
import { sanitizeFilename } from "@/utils/fileUtils";
import { useWorkflowTransfer } from "./useWorkflowTransfer";
import type { ToolTaskObserver } from "@/shared/runtime/tool-client";
import BaseDialog from "@/components/common/BaseDialog.vue";
import WallpaperAssetPicker from "@/components/common/WallpaperAssetPicker.vue";
import GalleryMarks from "../media-generator/components/GalleryMarks.vue";
import { useGalleryPreview } from "../media-generator/composables/useGalleryPreview";
import { assetManagerEngine as assets } from "@/composables/useAssetManager";
import { backendToolsClient as tools } from "@/services/backend-tools-client";
import {
  connections,
  loadConnections,
  connectionSaved,
  connectionRemoved,
  openComfyEditor,
} from "./comfyConnections";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { Asset } from "@/types/asset-management";
import type {
  AppCandidate,
  AppValue,
  ComfyApp,
  ComfyConnection,
  ComfyRun,
} from "@/shared/runtime/comfyui";

const errors = createModuleErrorHandler("comfyui");
const library = ref<ComfyApp[]>([]);
const active = ref<ComfyApp>();
const values = ref<AppValue[]>([]);
const pictures = ref<Record<number, string>>({});
const picker = ref(false);
const imageIndex = ref(0);
const managing = ref(false);
const editingWorkflow = ref(false);
const targetId = ref<string>();
const connection = (id?: string) =>
  connections.value.find((c) => c.connectionId === id);
const target = computed(() => connection(targetId.value));
const defaultTarget = computed(() =>
  connection(active.value?.defaultConnectionId)
);
const override = computed(
  () => active.value && target.value && target.value !== defaultTarget.value
);
const editors = computed(() => connections.value.filter((c) => c.editorUrl));
const restriction = computed(() => {
  if (!connections.value.length) return "请在「管理连接」中添加连接";
  if (!target.value) return "连接已失效，请重新选择运行位置";
  return "";
});
const runs = ref<ComfyRun[]>([]);
const recovering = ref(false);
const runningAt = ref<ComfyConnection>();
const resultTarget = ref<ComfyConnection>();
const runTarget = computed(() => runningAt.value ?? target.value);
type RunRequest = {
  target: ComfyConnection;
  appId: string;
  appName: string;
  values: AppValue[];
  imageCount: number;
};
const review = shallowRef<RunRequest>();
const busy = ref(false);
const pending = computed(() => busy.value || !!review.value);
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
  busy.value = true;
  problem.value = "";
  try {
    await action();
  } catch (e) {
    if (
      runningAt.value &&
      (e as { code?: string })?.code === "TASK_CANCELLED"
    ) {
      problem.value = "已停止等待，服务端任务可能仍在运行";
      return;
    }
    problem.value = e instanceof Error ? e.message : "操作失败，请重试";
    errors.handle(e, { showToUser: false });
  } finally {
    busy.value = false;
    taskId.value = "";
    progress.value = "";
    runningAt.value = undefined;
  }
}
function reset() {
  values.value = active.value?.inputs.map((field) => field.initial) ?? [];
  pictures.value = {};
}
function select(app?: ComfyApp) {
  if (app && active.value === app) return;
  active.value = app;
  targetId.value =
    app?.defaultConnectionId ??
    target.value?.connectionId ??
    connections.value[0]?.connectionId;
  reset();
  results.value = [];
  resultTarget.value = undefined;
  current.value = 0;
  problem.value = "";
}
onMounted(() =>
  perform(async () => {
    [library.value] = await Promise.all([
      query("library", {}),
      loadConnections(),
    ]);
    select(library.value[0]);
  })
);
function refreshLibrary() {
  void perform(async () => {
    library.value = await query("library", {});
    const selected = library.value.find(
      (app) => app.appId === active.value?.appId
    );
    if (!selected) {
      select(library.value[0]);
      return;
    }
    updateActive(selected);
  });
}
const { sendToMediaReference } = useWorkflowTransfer({
  library,
  active,
  pending,
  select,
  values,
  pictures,
});
function saved(c: ComfyConnection) {
  connectionSaved(c);
  if (!active.value && !target.value) targetId.value = c.connectionId;
}
function setDefault() {
  const app = active.value;
  const selected = target.value;
  if (!app || !selected || !override.value) return;
  void perform(async () => {
    const updated = await execute("setDefault", {
      appId: app.appId,
      connectionId: selected.connectionId,
    });
    app.defaultConnectionId = updated.defaultConnectionId;
  });
}
watch(publishedApp, (app) => {
  if (!app) return;
  const existing = library.value.find((item) => item.appId === app.appId);
  // Associating a canvas keeps the existing form, run target and results intact.
  if (existing) existing.hasWorkflow = app.hasWorkflow;
  else added(app, !active.value && !pending.value);
});
function added(app: ComfyApp, focus = true) {
  library.value = [
    app,
    ...library.value.filter((item) => item.appId !== app.appId),
  ];
  if (focus) select(library.value[0]);
}
function updateActive(app: ComfyApp) {
  const bindings = (item?: ComfyApp) =>
    JSON.stringify([
      item?.inputs,
      Object.values(item?.agent?.inputs ?? {}).map(({ node, widget }) => [
        node,
        widget,
      ]),
    ]);
  const changed = bindings(active.value) !== bindings(app);
  active.value = app;
  if (changed) reset();
}
function workflowConfigured(app: ComfyApp) {
  library.value = library.value.map((item) =>
    item.appId === app.appId ? app : item
  );
  if (active.value?.appId === app.appId) updateActive(app);
  editingWorkflow.value = false;
}
function exportWorkflow() {
  const app = active.value;
  if (!app?.hasWorkflow) return;
  void perform(async () => {
    const path = await save({
      defaultPath: `${sanitizeFilename(app.name) || "workflow"}.json`,
      filters: [{ name: "ComfyUI 画布", extensions: ["json"] }],
    });
    if (!path) return;
    const content = await query("workflow", { appId: app.appId });
    await writeTextFile(path, content);
  });
}
function openImport(file?: File | string) {
  if (
    pending.value ||
    !target.value ||
    managing.value ||
    editingWorkflow.value ||
    recovering.value
  )
    return;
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
  const selected = target.value;
  if (!content.value || !title.value.trim() || !selected) return;
  void perform(async () => {
    added(
      await execute("importFile", {
        connectionId: selected.connectionId,
        name: title.value,
        content: content.value,
      })
    );
    closeImport();
  });
}
function discover() {
  const selected = target.value;
  if (!selected || pending.value) return;
  importing.value = true;
  candidate.value = undefined;
  recent.value = [];
  title.value = "";
  void perform(async () => {
    recent.value = await query("recent", {
      connectionId: selected.connectionId,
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
  const source = target.value;
  if (!selected || !title.value.trim() || !source) return;
  void perform(async () => {
    added(
      await execute("capture", {
        promptId: selected.id,
        connectionId: source.connectionId,
        name: title.value,
      })
    );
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
      await execute("remove", { appId: app.appId });
      library.value = library.value.filter((item) => item.appId !== app.appId);
      select(library.value[0]);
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
const observer: ToolTaskObserver = {
  onProgress(task) {
    taskId.value = task.id;
    if (task.progress?.message) progress.value = task.progress.message;
  },
};
function run() {
  const app = active.value;
  const selected = target.value;
  if (!app || !selected || !ready.value || pending.value) return;
  // 确认和提交共用这次选择的地址、应用和输入，避免弹窗期间重新读取表单。
  const request = {
    target: { ...selected },
    appId: app.appId,
    appName: app.name,
    values: [...values.value],
    imageCount: app.inputs.filter((field) => field.kind === "image").length,
  };
  if (selected.kind === "local") submitRun(request);
  else review.value = request;
}
function submitRun({ target: selected, appId, values }: RunRequest) {
  review.value = undefined;
  void perform(async () => {
    runningAt.value = selected;
    progress.value = "准备输入";
    // 当前任务始终显示提交时的目标，工具栏可提前选择下一次运行位置。
    targetId.value = active.value?.defaultConnectionId;
    const ids = await execute(
      "run",
      {
        appId,
        connectionId: selected.connectionId,
        values,
        ...(selected.kind !== "local" && {
          confirmedApiBaseUrl: selected.apiBaseUrl,
        }),
      },
      observer
    );
    await displayResults(ids, selected);
  });
}
function showRuns() {
  const app = active.value;
  if (!app) return;
  void perform(async () => {
    recovering.value = true;
    runs.value = [];
    runs.value = await query("runs", { appId: app.appId });
  });
}
function refetch(record: ComfyRun) {
  void perform(async () => {
    recovering.value = false;
    runningAt.value = record.target;
    progress.value = "重取结果";
    const ids = await execute("refetch", { runId: record.runId }, observer);
    await displayResults(ids, record.target);
  });
}
async function displayResults(ids: string[], source: ComfyConnection) {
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
  resultTarget.value = source;
  current.value = 0;
}
async function stop() {
  try {
    await tools.cancel(taskId.value);
  } catch (e) {
    errors.error(e, "停止等待失败");
  }
}
</script>

<template>
  <div class="comfy">
    <header class="bar">
      <Workflow :size="18" /><strong>ComfyUI</strong>
      <div class="location">
        <span>{{ runningAt ? "下次运行位置" : "运行位置" }}</span>
        <el-select
          :model-value="target?.connectionId"
          aria-label="运行位置"
          placeholder="请选择连接"
          :disabled="(pending && !runningAt) || !connections.length"
          :title="target?.apiBaseUrl"
          @update:model-value="targetId = $event"
        >
          <el-option
            v-for="c in connections"
            :key="c.connectionId"
            :label="c.name"
            :value="c.connectionId"
          >
            <span :title="c.apiBaseUrl"
              >{{ c.name }}{{ c === defaultTarget ? " · 默认" : "" }}</span
            >
          </el-option>
        </el-select>
      </div>
      <el-button
        :icon="Settings2"
        :disabled="pending && !runningAt"
        @click="managing = true"
        >管理连接</el-button
      >
      <div class="spacer" />
      <el-dropdown
        trigger="click"
        :disabled="!editors.length"
        :persistent="false"
      >
        <el-button :icon="ExternalLink" :disabled="!editors.length"
          >打开编辑器<ChevronDown :size="14"
        /></el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item
              v-for="c in editors"
              :key="c.connectionId"
              :title="c.editorUrl"
              @click="openComfyEditor(c)"
            >
              {{ c.name
              }}{{
                c.connectionId === active?.editorConnectionId
                  ? " · 编辑来源"
                  : ""
              }}
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      <el-button
        :icon="History"
        :disabled="pending || !target"
        @click="discover"
        >运行历史</el-button
      >
      <el-button
        type="primary"
        :icon="FilePlus2"
        :disabled="pending || !target"
        @click="openImport()"
        >导入工作流</el-button
      >
    </header>
    <div class="workbench">
      <aside class="library">
        <div class="heading">
          我的应用 <span class="muted">{{ library.length }}</span>
          <div class="spacer" />
          <el-button
            text
            size="small"
            title="刷新应用"
            aria-label="刷新应用"
            :icon="RefreshCw"
            :disabled="pending"
            @click="refreshLibrary"
          />
        </div>
        <div class="scroll list">
          <button
            v-for="app in library"
            :key="app.appId"
            class="row"
            :class="{ selected: active?.appId === app.appId }"
            :disabled="pending"
            @click="select(app)"
          >
            <Workflow :size="17" /><span
              ><strong>{{ app.name }}</strong
              ><small
                >{{
                  connection(app.defaultConnectionId)?.name ?? "待选运行位置"
                }}
                · {{ app.inputs.length }} 项</small
              ></span
            >
          </button>
          <p v-if="!library.length" class="muted">还没有收藏的应用</p>
        </div>
        <div v-if="active" class="library-actions">
          <el-button
            text
            :icon="FileText"
            :disabled="pending"
            @click="editingWorkflow = true"
            >给 Agent 的说明</el-button
          >
          <el-button
            v-if="active.hasWorkflow"
            text
            :icon="Download"
            :disabled="pending"
            @click="exportWorkflow"
            >导出画布</el-button
          >
          <el-button text :icon="Trash2" :disabled="pending" @click="remove"
            >移除收藏</el-button
          >
        </div>
      </aside>
      <main>
        <div class="heading result-heading">
          {{ active?.name || "生成结果" }}
          <div class="spacer" />
          <GalleryMarks
            v-if="results[current]"
            :asset-id="results[current].assetId"
            source="comfyui"
          />
          <el-button
            v-if="results[current]"
            text
            size="small"
            :icon="ImagePlus"
            @click="sendToMediaReference(results[current].assetId)"
            >用作参考图</el-button
          >
          <span
            v-if="results.length"
            class="muted"
            :title="resultTarget?.apiBaseUrl"
          >
            {{ resultTarget?.name }} · 已入库 {{ current + 1 }} /
            {{ results.length }}
          </span>
          <el-button
            v-if="active"
            text
            size="small"
            :icon="RefreshCw"
            :disabled="pending"
            @click="showRuns"
            >重取结果</el-button
          >
        </div>
        <small
          v-if="resultTarget && resultTarget.kind !== 'local'"
          class="result-address"
        >
          结果来源：{{ resultTarget.apiBaseUrl }}
        </small>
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
            <span v-if="target">{{
              target.kind === "local"
                ? "拖入工作流 JSON 或含工作流的 PNG 即可添加应用"
                : "拖入 API 格式的 JSON 或含执行图的 PNG 即可添加应用"
            }}</span>
          </div>
          <DropZone
            v-bind="workflowDrop"
            overlay
            bare
            hide-content
            show-overlay-on-drag
            drag-overlay-text="导入工作流 JSON 或 PNG"
            :disabled="
              pending ||
              !target ||
              fileDialog ||
              importing ||
              picker ||
              managing ||
              editingWorkflow ||
              recovering
            "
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
          v-if="problem && !importing && !fileDialog && !recovering"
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
          <small v-if="active" :title="defaultTarget?.apiBaseUrl"
            >应用默认：{{ defaultTarget?.name ?? "请重新选择" }}</small
          >
          <span v-if="runningAt" :title="runningAt.apiBaseUrl"
            >正在处理：{{ runningAt.name }}</span
          >
          <div v-else-if="override" class="default-row">
            <span :title="target?.apiBaseUrl"
              >仅本次运行：{{ target?.name }}</span
            >
            <el-button
              size="small"
              link
              type="primary"
              :disabled="pending"
              @click="setDefault"
              >设为默认</el-button
            >
          </div>
          <small v-if="runTarget && runTarget.kind !== 'local'">{{
            runTarget.apiBaseUrl
          }}</small>
          <small
            v-if="restriction && !runningAt"
            class="warning"
            role="status"
            >{{ restriction }}</small
          >
          <el-button
            type="primary"
            :icon="Play"
            :disabled="!ready || !target || pending"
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
    <ComfyConnectionDialog
      v-model="managing"
      :connections="connections"
      :selected="target"
      @saved="saved"
      @removed="connectionRemoved"
    />
    <ComfyWorkflowDialog
      v-if="editingWorkflow && active"
      :app="active"
      @close="editingWorkflow = false"
      @saved="workflowConfigured"
    />
    <BaseDialog
      :model-value="!!review"
      title="确认远程运行"
      width="480px"
      @update:model-value="review = undefined"
    >
      <div v-if="review" class="run-review">
        <div>
          将「{{ review.appName }}」发送到「{{ review.target.name }}」运行
        </div>
        <strong>{{ review.target.apiBaseUrl }}</strong>
        <div>发送内容：工作流和参数 · 输入图片 {{ review.imageCount }} 张</div>
        <div class="warning">
          远程服务可能收取运行费用，请确认地址和计费规则。
        </div>
      </div>
      <template #footer>
        <el-button @click="review = undefined">取消</el-button>
        <el-button type="primary" @click="review && submitRun(review)"
          >确认运行</el-button
        >
      </template>
    </BaseDialog>
    <BaseDialog
      v-model="recovering"
      title="重取结果"
      width="560px"
      :before-close="() => !pending"
      @update:model-value="problem = ''"
    >
      <div class="explain">
        {{ active?.name }} · 选择已提交的任务，从当时的地址取回图片。
      </div>
      <div v-loading="pending" class="history">
        <button
          v-for="record in runs"
          :key="record.runId"
          type="button"
          class="row"
          :disabled="pending"
          @click="refetch(record)"
        >
          <RefreshCw :size="16" />
          <span
            ><strong>{{ record.target.name }}</strong> ·
            {{ new Date(record.created).toLocaleString() }}
            <small>{{ record.target.apiBaseUrl }}</small>
          </span>
        </button>
        <p v-if="!pending && !problem && !runs.length" class="muted">
          暂无可重取的任务
        </p>
      </div>
      <div v-if="problem" class="notice" role="alert">{{ problem }}</div>
    </BaseDialog>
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
          {{ target?.name }} · 仅导入可信的工作流。APP Mode
          可调整公开参数，普通工作流使用文件中保存的参数。
          <div v-if="target && target.kind !== 'local'">
            远程导入需要执行图。请在 ComfyUI 将画布导出为 API 格式的
            JSON，或选择含执行图的 PNG。
          </div>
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
        {{ target?.name }} · 最近 50 次运行中成功的 APP Mode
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
.location,
.default-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.location {
  margin-left: 8px;
}
.location .el-select {
  width: clamp(138px, 19cqw, 260px);
}
.default-row {
  justify-content: space-between;
}
.warning {
  color: var(--el-color-warning);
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
.result-heading {
  flex-wrap: wrap;
  height: auto;
  min-height: 44px;
  max-height: 30%;
  padding-block: 6px;
  box-sizing: border-box;
}
.result-address {
  overflow-wrap: anywhere;
  padding: 6px 16px 0;
  max-height: 4.8em;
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
.library-actions {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 10px;
}
.library-actions .el-button + .el-button {
  margin: 0;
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
  overflow-wrap: anywhere;
  max-height: 60%;
  overflow: auto;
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
.run-review,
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
  }
  .library-actions {
    flex-direction: row;
    overflow-x: auto;
    padding: 2px 6px;
  }
  .library .heading {
    height: 38px;
  }
  .bar {
    padding: 8px;
  }
  .bar > .spacer,
  .bar > strong,
  .bar > svg {
    display: none;
  }
  .location {
    margin-left: 0;
  }
  .fields,
  footer {
    padding: 10px;
  }
}
</style>
