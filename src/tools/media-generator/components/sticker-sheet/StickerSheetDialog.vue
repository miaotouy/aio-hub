<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { nextTick } from "vue";
import type { SheetOptions } from "@/composables/useStickerSheet";
import { isSheetPlan, type SheetPlan } from "@/shared/sticker-sheet-plan";
import { nameIssues, coordinate } from "../../utils/sheetPlan";
import { builtinSheets, type SheetPreset } from "../../sheetPresets";
import SheetPaste from "./SheetPaste.vue";
import { computed, onMounted, ref, watch, onBeforeUnmount } from "vue";
import { Pipette } from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { showOpenDirectory } from "@/platform/modules/dialog";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";

import Avatar from "@/components/common/Avatar.vue";
import { locations, useSheetDestination } from "./useSheetDestination";
import {
  clearConnectedBackground,
  gridCuts,
  sheetRects,
} from "@/shared/sticker-sheet";
import {
  savePieces,
  type SaveProgress,
  type SheetPiece,
  type SheetTarget,
} from "./stickerSheet";
const props = defineProps<
  SheetOptions & {
    source: HTMLCanvasElement;
  }
>();
const emit = defineEmits<{ close: [] }>();
const errors = createModuleErrorHandler("StickerSheet");
const {
  target,
  agentId,
  ownerKind,
  ownerLabel,
  ownerId,
  options,
  owner,
  group,
  groups,
  selectGroup,
  createGroup,
  newGroup,
  pending,
  loadFailed,
  load,
  problem,
  destination,
} = useSheetDestination(props.managedProfile, props.origin);
const { width, height } = props.source;
const plan =
  isSheetPlan(props.sheetPlan) &&
  props.sheetPlan.rows <= height &&
  props.sheetPlan.cols <= width
    ? props.sheetPlan
    : undefined;
const cols = ref(plan?.cols ?? Math.min(3, width)),
  rows = ref(plan?.rows ?? Math.min(3, height));
const xs = ref<number[]>([]),
  ys = ref<number[]>([]);
const cells = computed(() => sheetRects(xs.value, ys.value));
type Background = { clear: boolean; color: string; tolerance: number };
const prefix = ref("表情");
// 用行列坐标记住逐格编辑，切回原网格时还能继续精修。
const edits = ref<
  Record<string, { name?: string; selected?: boolean; background?: Background }>
>({});
const piecesByCell = computed(() =>
  cells.value.map((_, i) => {
    const key = coordinate(i, cols.value);
    return {
      key,
      ...edits.value[key],
      name:
        edits.value[key]?.name ??
        (prefix.value.trim() || "表情") + "_" + String(i + 1).padStart(2, "0"),
      selected: edits.value[key]?.selected ?? true,
    };
  })
);
function edit(key: string) {
  edits.value[key] ??= {};
  return edits.value[key];
}
function toggleAll() {
  const next = count.value !== cells.value.length;
  for (const { key } of piecesByCell.value) edit(key).selected = next;
}
function toggleBackground(key: string) {
  const cell = edit(key);
  if (cell.background) delete cell.background;
  else
    cell.background = {
      clear: true,
      color: color.value,
      tolerance: tolerance.value,
    };
}
const clear = ref(false),
  color = ref(plan?.color ?? "#ffffff"),
  tolerance = ref(24),
  busy = ref(false),
  failure = ref(props.sheetPlan && !plan ? "原图尺寸不足，请手动选择行列" : "");
const current = ref(0),
  swapping = ref(false),
  refining = ref(false),
  nameInput = ref<HTMLInputElement>();
const cell = computed(() => piecesByCell.value[current.value]);
const issues = computed(() =>
  nameIssues(piecesByCell.value.map((c) => (c.selected ? c.name : undefined)))
);
const presets = ref<SheetPreset[]>(builtinSheets);
async function showPresets() {
  const { useMediaStorage } = await import("../../composables/useMediaStorage");
  const settings = await useMediaStorage().loadSettings();
  presets.value = [...builtinSheets, ...(settings.sheetPresets ?? [])];
}
function applyNames(p: SheetPlan) {
  if (!isSheetPlan(p) || p.rows > height || p.cols > width) return;
  rows.value = p.rows;
  cols.value = p.cols;
  p.cells.forEach(
    (c, i) => (edit(coordinate(i, p.cols)).name = c.name.trim() || undefined)
  );
  current.value = 0;
}
if (plan) applyNames(plan);
function applyPreset(e: Event) {
  const select = e.target as HTMLSelectElement;
  const preset = presets.value.find((p) => p.id === select.value);
  if (preset) applyNames(preset);
  select.value = "";
}
function paste(entries: { index: number; name: string }[]) {
  for (const { index, name } of entries)
    edit(piecesByCell.value[index].key).name = name;
}
function refine(i: number) {
  if (swapping.value) {
    choose(i);
    return;
  }
  current.value = i;
  nameInput.value?.focus();
  nameInput.value?.select();
}
function choose(i: number) {
  const next = piecesByCell.value[i];
  if (swapping.value) {
    const old = cell.value;
    edit(old.key).name = next.name;
    edit(next.key).name = old.name;
    swapping.value = false;
  } else edit(next.key).selected = !next.selected;
  current.value = i;
  refining.value = false;
}
function step(direction: number) {
  const pieces = piecesByCell.value;
  for (let n = 1; n <= pieces.length; n++) {
    const i = (current.value + direction * n + pieces.length) % pieces.length;
    if (pieces[i].selected) {
      current.value = i;
      void nextTick(() => {
        nameInput.value?.focus();
        nameInput.value?.select();
      });
      return;
    }
  }
}
function enter(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  step(e.shiftKey ? -1 : 1);
}
watch(
  [rows, cols],
  () => {
    current.value = 0;
    swapping.value = false;
    refining.value = false;
  },
  { flush: "sync" }
);
const progressByTarget = new Map<string, SaveProgress>();
watch([target, ownerId, group], () => {
  failure.value = "";
});
const image = ref<HTMLCanvasElement>(),
  stage = ref<HTMLElement>(),
  preview = ref<HTMLCanvasElement>();
const count = computed(
  () => piecesByCell.value.filter((cell) => cell.selected).length
);
const columnsByCount = new Map<number, number[]>(),
  rowsByCount = new Map<number, number[]>();
function reset() {
  xs.value = gridCuts(width, cols.value);
  ys.value = gridCuts(height, rows.value);
}
watch(
  cols,
  (n, prev) => {
    if (prev) columnsByCount.set(prev, xs.value);
    xs.value = columnsByCount.get(n) ?? gridCuts(width, n);
  },
  { immediate: true }
);
watch(
  rows,
  (n, prev) => {
    if (prev) rowsByCount.set(prev, ys.value);
    ys.value = rowsByCount.get(n) ?? gridCuts(height, n);
  },
  { immediate: true }
);
function changeCount(axis: "x" | "y", value: number | undefined) {
  if (value) (axis === "x" ? cols : rows).value = value;
}
let dragging: { axis: "x" | "y"; index: number } | undefined;
function start(event: PointerEvent, axis: "x" | "y", index: number) {
  if (event.button !== 0 || !event.isPrimary || busy.value) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  dragging = { axis, index };
}
function stop() {
  dragging = undefined;
}
function move(event: PointerEvent) {
  if (!dragging || !stage.value) return;
  const { axis, index } = dragging;
  const rect = stage.value.getBoundingClientRect();
  const position =
    axis === "x"
      ? ((event.clientX - rect.left) * width) / rect.width
      : ((event.clientY - rect.top) * height) / rect.height;
  const cuts = axis === "x" ? xs.value : ys.value;
  cuts[index] = Math.max(
    cuts[index - 1] + 1,
    Math.min(cuts[index + 1] - 1, Math.round(position))
  );
}
function crop(index: number) {
  const box = cells.value[index];
  const result = document.createElement("canvas");
  result.width = box.width;
  result.height = box.height;
  const ctx = result.getContext("2d")!;
  ctx.drawImage(
    props.source,
    box.x,
    box.y,
    box.width,
    box.height,
    0,
    0,
    box.width,
    box.height
  );
  const background = piecesByCell.value[index].background;
  if (background?.clear ?? clear.value) {
    const pixels = ctx.getImageData(0, 0, box.width, box.height);
    clearConnectedBackground(
      pixels.data,
      box.width,
      box.height,
      background?.color ?? color.value,
      background?.tolerance ?? tolerance.value
    );
    ctx.putImageData(pixels, 0, 0);
  }
  return result;
}
let timer: ReturnType<typeof setTimeout>;
function render() {
  const canvas = preview.value;
  if (!canvas || !cell.value) return;
  const result = crop(current.value);
  const ratio = Math.min(1, 720 / Math.max(result.width, result.height));
  canvas.width = Math.max(1, Math.round(result.width * ratio));
  canvas.height = Math.max(1, Math.round(result.height * ratio));
  canvas.getContext("2d")!.drawImage(result, 0, 0, canvas.width, canvas.height);
}
watch(current, render, { flush: "post" });
watch(
  [cells, clear, color, tolerance, () => cell.value?.background],
  () => {
    clearTimeout(timer);
    timer = setTimeout(render, 130);
  },
  { flush: "post", deep: true }
);
onBeforeUnmount(() => clearTimeout(timer));
onMounted(() => {
  image.value!.getContext("2d")!.drawImage(props.source, 0, 0);
  render();
});
async function save() {
  const batch = destination.value;
  if (busy.value || !count.value || !batch) return;
  const picks = piecesByCell.value
    .map(({ name, selected, key }, i) => ({
      name: name.trim(),
      i,
      selected,
      key,
    }))
    .filter((p) => p.selected);
  failure.value = "";
  const first = issues.value.keys().next().value;
  if (first !== undefined) {
    current.value = first;
    nameInput.value?.focus();
    return;
  }
  let progress: SaveProgress | undefined;
  stop();
  busy.value = true;
  try {
    let output: SheetTarget;
    if (batch.kind === "export") {
      const directory = await showOpenDirectory({ title: "选择导出位置" });
      if (!directory) return;
      output = { kind: "export", directory };
    } else output = batch;
    const targetKey = JSON.stringify([output, rows.value, cols.value]);
    progress = progressByTarget.get(targetKey) ?? {
      completed: new Set<string>(),
    };
    progressByTarget.set(targetKey, progress);
    const pieces: SheetPiece[] = [];
    for (const { name, i, key } of picks) {
      if (progress.completed.has(key)) continue;
      const blob = await new Promise<Blob | null>((resolve) =>
        crop(i).toBlob(resolve, "image/png")
      );
      if (!blob) throw Error("无法编码图片：" + name);
      pieces.push({ key, name, bytes: await blob.arrayBuffer() });
    }
    const message = await savePieces(pieces, output, progress);
    customMessage.success(message);
    busy.value = false;
    emit("close");
  } catch (error) {
    failure.value =
      error instanceof Error ? error.message : "保存失败，请检查目标位置";
    if (progress) {
      const done = picks.filter((p) => progress?.completed.has(p.key)).length;
      failure.value +=
        " · 已完成 " +
        done +
        " / " +
        picks.length +
        " 张，在同一位置重试将继续保存剩余图片";
    }
    errors.handle(error, { showToUser: false });
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <BaseDialog
    title="切分拼图"
    :model-value="true"
    dialog-class="sticker-sheet-dialog"
    width="1100px"
    height="min(860px,90vh)"
    :close-on-backdrop-click="false"
    :before-close="() => !busy"
    @update:model-value="emit('close')"
  >
    <template #content>
      <div class="sheet-workspace" :inert="busy">
        <div class="sheet-tools">
          <el-button-group
            ><el-button
              v-for="n in [2, 3, 4]"
              :key="n"
              :disabled="n > Math.min(width, height)"
              @click="cols = rows = n"
              >{{ n }} × {{ n }}</el-button
            ></el-button-group
          >
          <label
            >行
            <el-input-number
              :model-value="rows"
              :min="1"
              :max="Math.min(12, height)"
              :precision="0"
              @change="changeCount('y', $event)"
          /></label>
          <label
            >列
            <el-input-number
              :model-value="cols"
              :min="1"
              :max="Math.min(12, width)"
              :precision="0"
              @change="changeCount('x', $event)"
          /></label>
          <el-button link @click="reset">均分切线</el-button>
          <el-switch v-model="clear" active-text="去除边缘底色" />
          <template v-if="clear"
            ><input type="color" v-model="color" aria-label="底色" /><label
              >容差
              <el-input-number
                v-model="tolerance"
                :min="0"
                :max="255"
                :precision="0" /></label
          ></template>
        </div>
        <div class="sheet-body">
          <div class="original checker">
            <div
              ref="stage"
              class="stage"
              :style="{
                aspectRatio: width + '/' + height,
                width: 'min(100cqw,' + (100 * width) / height + 'cqh)',
              }"
              @pointermove="move"
              @lostpointercapture="stop"
            >
              <canvas ref="image" :width="width" :height="height" />
              <button
                v-for="(box, i) in cells"
                :key="piecesByCell[i].key"
                class="zone"
                :class="{
                  current: i === current,
                  excluded: !piecesByCell[i].selected,
                  invalid: issues.has(i),
                }"
                :aria-label="'第' + (i + 1) + '格 ' + piecesByCell[i].name"
                :aria-pressed="piecesByCell[i].selected"
                :style="{
                  left: (100 * box.x) / width + '%',
                  top: (100 * box.y) / height + '%',
                  width: (100 * box.width) / width + '%',
                  height: (100 * box.height) / height + '%',
                }"
                @pointerenter="
                  !dragging && !swapping && !refining && (current = i)
                "
                @focus="!swapping && (current = i)"
                @click="choose(i)"
              >
                <span @click.stop="refine(i)" title="点击名称精修"
                  >{{ piecesByCell[i].selected ? i + 1 : "×" }}
                  {{ piecesByCell[i].name }}</span
                >
              </button>
              <div
                v-for="(x, i) in xs.slice(1, -1)"
                :key="'x' + i"
                class="cut vertical"
                :style="{ left: (100 * x) / width + '%' }"
                @pointerdown="start($event, 'x', i + 1)"
              />
              <div
                v-for="(y, i) in ys.slice(1, -1)"
                :key="'y' + i"
                class="cut horizontal"
                :style="{ top: (100 * y) / height + '%' }"
                @pointerdown="start($event, 'y', i + 1)"
              />
            </div>
          </div>
          <div class="pieces">
            <div class="piece-header">
              <label
                >命名前缀
                <input
                  v-model="prefix"
                  class="prefix"
                  maxlength="72"
                  placeholder="表情" /></label
              ><span>已选 {{ count }} / {{ cells.length }}</span
              ><el-button link type="primary" @click="toggleAll">{{
                count === cells.length ? "清空选择" : "全选"
              }}</el-button>
            </div>
            <div class="piece-header">
              <select
                class="preset"
                aria-label="套用预设命名"
                @focus="showPresets"
                @change="applyPreset"
              >
                <option value="">套用预设命名</option>
                <option
                  v-for="p in presets"
                  :key="p.id"
                  :value="p.id"
                  :disabled="p.rows > height || p.cols > width"
                >
                  {{ p.title }} {{ p.rows }}×{{ p.cols }}
                </option>
              </select>
              <SheetPaste
                :current="current"
                :names="piecesByCell.map((c) => edits[c.key]?.name)"
                :selected="piecesByCell.map((c) => c.selected)"
                @paste="paste"
              /><el-button
                link
                @click="
                  piecesByCell.forEach((c) => (edit(c.key).name = undefined))
                "
                >自动编号</el-button
              >
            </div>
            <div class="piece-header">
              <strong
                >第 {{ Math.floor(current / cols) + 1 }} 行 · 第
                {{ (current % cols) + 1 }} 列</strong
              ><el-button link type="primary" @click="swapping = !swapping">{{
                swapping ? "点击另一格交换 · 取消" : "交换名称"
              }}</el-button>
            </div>
            <div class="piece" :class="{ selected: cell.selected }">
              <label class="checker"
                ><canvas ref="preview" /><input
                  :checked="cell.selected"
                  @change="edit(cell.key).selected = !cell.selected"
                  type="checkbox"
                  :aria-label="'选取第' + (current + 1) + '格'"
              /></label>
              <el-popover
                trigger="click"
                @show="refining = true"
                @hide="refining = false"
                placement="top"
                :width="212"
                :disabled="busy"
              >
                <template #reference
                  ><button
                    type="button"
                    class="adjust-bg"
                    :class="{ custom: cell.background }"
                    :aria-label="'第' + (current + 1) + '格去底'"
                    title="单格去底"
                  >
                    <Pipette :size="14" /></button
                ></template>
                <div class="cell-background">
                  <el-switch
                    :model-value="!!cell.background"
                    active-text="单独设置本格"
                    @change="toggleBackground(cell.key)"
                  />
                  <template v-if="cell.background">
                    <el-switch
                      v-model="cell.background.clear"
                      active-text="去除边缘底色"
                    />
                    <template v-if="cell.background.clear"
                      ><label
                        >底色
                        <input type="color" v-model="cell.background.color"
                      /></label>
                      <label
                        >容差
                        <el-input-number
                          v-model="cell.background.tolerance"
                          :min="0"
                          :max="255"
                          :precision="0"
                          size="small" /></label
                    ></template>
                  </template>
                </div>
              </el-popover>
            </div>
            <div class="name-row">
              <el-button link aria-label="上一格" @click="step(-1)"
                >上一格</el-button
              ><input
                ref="nameInput"
                @keydown.enter="enter"
                @focus="refining = true"
                :aria-invalid="issues.has(current)"
                class="name"
                :value="cell.name"
                @input="
                  edit(cell.key).name = (
                    $event.target as HTMLInputElement
                  ).value
                "
                @blur="
                  refining = false;
                  !cell.name.trim() && (edit(cell.key).name = undefined);
                "
                :aria-label="'第' + (current + 1) + '格名称'"
                maxlength="80"
              /><el-button link aria-label="下一格" @click="step(1)"
                >下一格</el-button
              >
            </div>
            <small v-if="issues.size" class="invalid-name">{{
              issues.get(current) ||
              "有 " + issues.size + " 格名称异常，请检查标红格子"
            }}</small>
          </div>
        </div>
        <small
          >点击图像选取或排除，点击名称精修。拖动切线调整边界。清空名称恢复编号，Enter
          / Shift+Enter 切换已选格。</small
        >
      </div>
    </template>
    <template #footer>
      <div class="sheet-footer" :aria-busy="busy">
        <div class="location-row">
          <strong>保存到</strong>
          <el-radio-group
            v-model="target"
            class="locations"
            aria-label="保存位置"
            :disabled="busy"
          >
            <el-radio
              v-for="(label, kind) in locations"
              :key="kind"
              :value="kind"
              >{{ label }}</el-radio
            >
          </el-radio-group>
          <span class="summary">已选 {{ count }} 张 · PNG</span>
        </div>
        <div class="save-row">
          <span v-if="target === 'export'"
            >会在所选位置新建子文件夹存放切图</span
          >
          <span v-else-if="target === 'public'">Chat 公共图库</span>
          <template v-else>
            <div class="field">
              <span>目标{{ ownerLabel }}</span>
              <el-select
                :key="target"
                :model-value="owner?.id"
                :aria-label="'目标' + ownerLabel"
                :title="owner?.title"
                :loading="pending"
                :disabled="busy || pending || loadFailed || !options.length"
                :placeholder="pending ? '加载中…' : '搜索并选择' + ownerLabel"
                filterable
                fit-input-width
                placement="top-start"
                @update:model-value="ownerId = $event"
              >
                <template v-if="owner" #prefix
                  ><Avatar :src="owner.avatar" :alt="owner.label" :size="22"
                /></template>
                <el-option
                  v-for="item in options"
                  :key="item.id"
                  :value="item.id"
                  :label="
                    item.detail ? `${item.label} · ${item.detail}` : item.label
                  "
                >
                  <div class="owner-option" :title="item.title">
                    <Avatar :src="item.avatar" :alt="item.label" :size="24" />
                    <span>{{ item.label }}</span
                    ><small v-if="item.detail">{{ item.detail }}</small>
                  </div>
                </el-option>
              </el-select>
            </div>
            <div v-if="target === 'agent'" class="field">
              <template v-if="createGroup"
                ><input
                  v-model="group"
                  class="new-group"
                  aria-label="新分组名称"
                  placeholder="新分组名称"
                  maxlength="80"
                  :disabled="busy"
                /><el-button
                  link
                  :disabled="busy"
                  @click="selectGroup('default')"
                  >选择已有</el-button
                ></template
              ><template v-else
                ><el-select
                  :key="agentId"
                  :model-value="group"
                  aria-label="素材分组"
                  :title="
                    groups.find((g) => g.id === group)?.displayName ||
                    (group === 'default' ? '默认分组' : group)
                  "
                  filterable
                  fit-input-width
                  placement="top-start"
                  :disabled="busy || !owner || pending || loadFailed"
                  @update:model-value="selectGroup"
                >
                  <el-option label="默认分组" value="default" />
                  <el-option
                    v-for="item in groups"
                    :key="item.id"
                    :label="item.displayName"
                    :title="item.displayName"
                    :value="item.id"
                  /> </el-select
                ><el-button
                  link
                  type="primary"
                  :disabled="busy || !owner"
                  @click="newGroup"
                  >新建分组</el-button
                ></template
              >
            </div>
          </template>
          <div class="actions">
            <el-button text :disabled="busy" @click="emit('close')"
              >取消</el-button
            >
            <el-button
              type="primary"
              :loading="busy"
              :disabled="busy || !count || !destination"
              @click="save"
              >{{
                target === "export"
                  ? "选择文件夹…"
                  : (target === "agent" && createGroup ? "新建并" : "") +
                    `导入 ${count} 张`
              }}</el-button
            >
          </div>
        </div>
        <div role="alert" v-if="problem || failure">
          {{ problem || failure }}
          <el-button
            v-if="loadFailed && ownerKind"
            link
            type="primary"
            :disabled="busy"
            @click="load(ownerKind)"
            >重试</el-button
          >
        </div>
      </div>
    </template>
  </BaseDialog>
</template>
<style scoped>
.sheet-workspace {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 300px;
  gap: 12px;
  color: var(--text-color);
}
.sheet-tools,
.piece-header,
.sheet-tools label {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}
.sheet-tools .el-input-number {
  width: 108px;
}
.sheet-tools input[type="color"] {
  width: 34px;
  height: 28px;
  cursor: pointer;
  border: 0;
}
.sheet-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(260px, 1fr);
  gap: 18px;
}
.original {
  container-type: size;
  display: grid;
  place-items: center;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 8px;
}
.stage {
  position: relative;
  user-select: none;
}
.stage canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.checker {
  --tile: color-mix(in srgb, var(--text-color) 10%, transparent);
  background: repeating-conic-gradient(var(--tile) 0 25%, transparent 0 50%)
    0/20px 20px var(--input-bg);
}
.cut {
  position: absolute;
  touch-action: none;
  display: grid;
  place-items: center;
}
.cut::after {
  content: "";
  background: var(--el-color-primary);
  outline: 1px solid var(--floating-card-bg);
}
.vertical {
  top: 0;
  height: 100%;
  width: 12px;
  transform: translateX(-50%);
  cursor: ew-resize;
}
.vertical::after {
  height: 100%;
  width: 2px;
}
.horizontal {
  left: 0;
  width: 100%;
  height: 12px;
  transform: translateY(-50%);
  cursor: ns-resize;
}
.horizontal::after {
  width: 100%;
  height: 2px;
}
.pieces {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.piece-header {
  justify-content: space-between;
}
.zone {
  position: absolute;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 0;
  background: transparent;
  overflow: hidden;
  color: var(--text-color);
  border: 0;
  cursor: pointer;
}
.zone.current,
.zone:hover {
  box-shadow: inset 0 0 0 3px var(--el-color-primary);
}
.zone.excluded {
  background: color-mix(in srgb, var(--container-bg) 68%, transparent);
}
.zone:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -5px;
}
.zone.invalid {
  box-shadow: inset 0 0 0 3px var(--el-color-danger);
}
.zone span {
  cursor: text;
  border-radius: 4px;
  padding: 1px 4px;
  background: var(--floating-card-bg);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 95%;
  margin-bottom: 3px;
}
.invalid-name {
  color: var(--el-color-danger);
}
.name-row {
  display: flex;
  gap: 10px;
  align-items: center;
}
.name-row .name,
.new-group,
.preset {
  min-width: 0;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  padding: 6px;
  background: var(--input-bg);
  color: var(--text-color);
}
.new-group {
  flex: 1;
}
.preset {
  max-width: 100%;
}
.preset option {
  background: var(--floating-card-bg);
}
.pieces {
  min-width: 0;
  overflow: auto;
}
.prefix {
  width: 76px;
  background: var(--input-bg);
  color: var(--text-color);
  border: 1px solid var(--border-color);
  border-radius: 5px;
  padding: 5px;
}
.cell-background {
  display: grid;
  gap: 6px;
}
.cell-background label {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.adjust-bg {
  position: absolute;
  right: 4px;
  top: 4px;
  display: grid;
  place-items: center;
  cursor: pointer;
  background: var(--floating-card-bg);
  color: var(--text-color);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 4px;
}
.adjust-bg.custom,
.adjust-bg:hover {
  color: var(--el-color-primary);
  border-color: currentColor;
}
.piece {
  flex: 1;
  min-height: 80px;
  position: relative;
  border-radius: 6px;
  border: 1px solid var(--border-color);
  overflow: hidden;
}
.piece.selected {
  border-color: var(--el-color-primary);
}
.piece label {
  display: grid;
  place-items: center;
  height: 100%;
  position: relative;
  cursor: pointer;
}
.piece input[type="checkbox"] {
  position: absolute;
  top: 4px;
  left: 4px;
  accent-color: var(--el-color-primary);
}
.piece canvas {
  position: absolute;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.name {
  display: block;
  width: 100%;
  color: var(--text-color);
  background: var(--card-bg);
  border: 0;
  text-align: center;
  font-size: 12px;
  padding: 7px;
  box-sizing: border-box;
}
.sheet-footer {
  width: 100%;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  font-size: 13px;
  color: var(--text-color);
}
.location-row,
.save-row,
.field,
.owner-option,
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.location-row {
  gap: 20px;
}
.locations.el-radio-group {
  display: grid;
  grid-template-columns: repeat(4, auto);
  gap: 6px;
}
.locations .el-radio {
  margin: 0;
  padding: 0 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
}
.locations .el-radio:hover,
.locations .el-radio.is-checked {
  border-color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 10%, transparent);
}
.locations .el-radio:has(:focus-visible) {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
.summary,
.save-row > span,
small {
  color: var(--text-color-secondary);
}
.summary,
.actions {
  margin-left: auto;
  white-space: nowrap;
}
.actions .el-button + .el-button {
  margin-left: 0;
}
.actions .el-button--primary:not(.is-disabled) {
  --el-button-bg-color: var(--el-color-primary);
  --el-button-text-color: var(--el-color-white);
  --el-button-hover-bg-color: var(--el-color-primary-dark-2);
  --el-button-hover-border-color: var(--el-color-primary-dark-2);
  --el-button-hover-text-color: var(--el-color-white);
  --el-button-active-bg-color: var(--el-color-primary-dark-2);
  --el-button-active-text-color: var(--el-color-white);
}
.save-row {
  gap: 12px 20px;
  flex-wrap: wrap;
}
.field {
  flex: 1 1 200px;
  max-width: 370px;
  white-space: nowrap;
}
.field .el-select {
  min-width: 0;
}
.owner-option > span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sheet-footer [role="alert"] {
  color: var(--el-color-danger);
  overflow-wrap: anywhere;
  max-height: 3.5em;
  overflow: auto;
}
@media (max-width: 890px) {
  .piece-header {
    gap: 4px;
    font-size: 12px;
  }
  .piece-header .el-button {
    margin: 0;
    font-size: 12px;
  }
  .prefix {
    width: 55px;
  }
  .preset {
    width: 110px;
  }
  .pieces {
    gap: 5px;
  }
  .sheet-workspace {
    gap: 8px;
  }
  .sheet-tools .el-input-number {
    width: 96px;
  }
  .sheet-tools {
    gap: 5px;
  }
  .sheet-footer {
    gap: 6px;
  }
  .save-row {
    gap: 7px;
  }
  .field {
    flex-basis: 185px;
  }
  .name-row .name {
    padding: 4px;
  }

  .location-row {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 6px;
  }
  .locations.el-radio-group {
    grid-row: 2;
    grid-column: 1 / -1;
  }
  .locations .el-radio {
    justify-content: center;
    padding: 0 4px;
  }
  .field {
    max-width: none;
  }
}
@media (max-width: 680px) {
  .locations.el-radio-group {
    grid-template-columns: repeat(2, 1fr);
  }
  .save-row {
    gap: 8px;
  }
  .sheet-body {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 10px;
  }
  .sheet-tools {
    gap: 5px;
  }
  .piece-header {
    gap: 4px;
  }
  .sheet-workspace {
    min-height: 344px;
  }
}
@media (max-width: 540px) {
  .field {
    flex-basis: 100%;
  }
  .sheet-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 1fr 1fr;
    gap: 6px;
  }
  .sheet-workspace {
    min-height: 540px;
  }
}
@media (max-height: 620px), (max-width: 680px) {
  :global(.sticker-sheet-dialog > .dialog-header),
  :global(.sticker-sheet-dialog > .dialog-footer),
  :global(.sticker-sheet-dialog > .dialog-content) {
    padding: 8px 12px;
  }
  .sheet-footer {
    max-height: 52vh;
    overflow: auto;
    gap: 6px;
  }
  .locations .el-radio {
    height: 28px;
  }
}
</style>
