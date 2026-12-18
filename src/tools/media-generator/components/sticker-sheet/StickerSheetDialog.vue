<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, onMounted, ref, watch, onBeforeUnmount } from "vue";
import { Pipette } from "lucide-vue-next";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { showOpenDirectory } from "@/platform/modules/dialog";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { customMessage } from "@/utils/customMessage";
import type { SheetProfile } from "@/composables/useStickerSheet";
import Avatar from "@/components/common/Avatar.vue";
import { locations, useSheetDestination } from "./useSheetDestination";
import {
  clearConnectedBackground,
  gridCuts,
  sheetRects,
} from "@/shared/sticker-sheet";
import {
  savePieces,
  validName,
  type SheetPiece,
  type SheetTarget,
} from "./stickerSheet";
const props = defineProps<{
  source: HTMLCanvasElement;
  managedProfile?: SheetProfile;
}>();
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
  pending,
  loadFailed,
  load,
  problem,
  destination,
} = useSheetDestination(props.managedProfile);
const { width, height } = props.source;
const cols = ref(Math.min(3, width)),
  rows = ref(Math.min(3, height));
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
    const key = Math.floor(i / cols.value) + ":" + (i % cols.value);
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
  color = ref("#ffffff"),
  tolerance = ref(24),
  busy = ref(false),
  failure = ref("");
watch([target, ownerId, group], () => {
  failure.value = "";
});
const image = ref<HTMLCanvasElement>(),
  stage = ref<HTMLElement>(),
  gallery = ref<HTMLElement>();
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
  const previews = gallery.value?.querySelectorAll("canvas");
  previews?.forEach((canvas, index) => {
    const result = crop(index);
    const ratio = Math.min(1, 320 / Math.max(result.width, result.height));
    canvas.width = Math.max(1, Math.round(result.width * ratio));
    canvas.height = Math.max(1, Math.round(result.height * ratio));
    canvas
      .getContext("2d")!
      .drawImage(result, 0, 0, canvas.width, canvas.height);
  });
}
watch(
  [
    cells,
    clear,
    color,
    tolerance,
    () => Object.values(edits.value).map((cell) => cell.background),
  ],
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
    .map(({ name, selected }, i) => ({ name: name.trim(), i, selected }))
    .filter((p) => p.selected);
  failure.value = "";
  if (
    picks.some((p) => !validName(p.name)) ||
    new Set(picks.map((p) => p.name.toLowerCase())).size !== picks.length
  ) {
    failure.value =
      "请用文字、数字、下划线或短横线命名，名称需唯一且最多 80 字。";
    return;
  }
  stop();
  busy.value = true;
  try {
    let output: SheetTarget;
    if (batch.kind === "export") {
      const directory = await showOpenDirectory({ title: "选择导出位置" });
      if (!directory) return;
      output = { kind: "export", directory };
    } else output = batch;
    const pieces: SheetPiece[] = [];
    for (const { name, i } of picks) {
      const blob = await new Promise<Blob | null>((resolve) =>
        crop(i).toBlob(resolve, "image/png")
      );
      if (!blob) throw Error("无法编码图片：" + name);
      pieces.push({ name, bytes: await blob.arrayBuffer() });
    }
    const message = await savePieces(pieces, output);
    customMessage.success(message);
    busy.value = false;
    emit("close");
  } catch (error) {
    failure.value =
      error instanceof Error ? error.message : "保存失败，请检查目标位置";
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
            <div class="gallery" ref="gallery">
              <div
                v-for="(cell, i) in piecesByCell"
                :key="cell.key"
                class="piece"
                :class="{ selected: cell.selected }"
              >
                <label class="checker"
                  ><canvas /><input
                    :checked="cell.selected"
                    @change="edit(cell.key).selected = !cell.selected"
                    type="checkbox"
                    :aria-label="'选取第' + (i + 1) + '格'"
                /></label>
                <el-popover
                  trigger="click"
                  placement="top"
                  :width="212"
                  :disabled="busy"
                >
                  <template #reference
                    ><button
                      type="button"
                      class="adjust-bg"
                      :class="{ custom: cell.background }"
                      :aria-label="'第' + (i + 1) + '格去底'"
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
                <input
                  class="name"
                  :value="cell.name"
                  @input="
                    edit(cell.key).name = (
                      $event.target as HTMLInputElement
                    ).value
                  "
                  @blur="!cell.name.trim() && (edit(cell.key).name = undefined)"
                  :aria-label="'第' + (i + 1) + '格名称'"
                  maxlength="80"
                />
              </div>
            </div>
          </div>
        </div>
        <small
          >拖动切线调整边界。前缀只更新自动名称，清空单格名称可恢复自动命名。</small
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
              <span>素材分组</span>
              <el-select
                :key="agentId"
                :model-value="group"
                aria-label="素材分组"
                :title="
                  groups.find((g) => g.id === group)?.displayName ||
                  (group === 'default' ? '默认分组' : group)
                "
                allow-create
                filterable
                fit-input-width
                default-first-option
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
                />
                <template #footer
                  ><small>可选择或输入新分组，回车确认</small></template
                >
              </el-select>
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
                target === "export" ? "选择文件夹…" : `导入 ${count} 张`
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
.gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
  grid-auto-rows: max-content;
  overscroll-behavior: contain;
  gap: 8px;
  overflow: auto;
  align-content: start;
}
.prefix {
  width: 85px;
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
  aspect-ratio: 1.1;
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
  .gallery {
    grid-template-columns: repeat(auto-fill, minmax(94px, 1fr));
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
