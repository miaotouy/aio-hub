<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref, nextTick } from "vue";
import { VueDraggableNext } from "vue-draggable-next";
import { GripVertical, LockKeyhole, LockKeyholeOpen } from "lucide-vue-next";
import { ElMessageBox } from "element-plus";
import BaseDialog from "@/components/common/BaseDialog.vue";
import { customMessage } from "@/utils/customMessage";
import { useMediaGenStore } from "../../stores/mediaGenStore";
import {
  assembleSheet,
  fillSheet,
  nameIssues,
  resizeSheet,
  snapshot,
} from "../../utils/sheetPlan";
import type { imageTransparency } from "@/shared/image-transparency";
import type { SheetDraft } from "../../sheetPresets";
import SheetPaste from "./SheetPaste.vue";
const props = defineProps<{
  initial: SheetDraft;
  prompt: string;
  transparency: ReturnType<typeof imageTransparency>;
  size?: string;
  preview: boolean;
}>();
const emit = defineEmits<{
  close: [];
  apply: [draft: SheetDraft, plan: boolean];
}>();
const store = useMediaGenStore();
const draft = ref<SheetDraft>(JSON.parse(JSON.stringify(props.initial)));
if (props.transparency === "native") draft.value.background = "transparent";
const transparent = computed(
  () => props.transparency !== "unknown" && props.transparency !== "unsupported"
);
const current = ref(0),
  preview = ref(props.preview),
  saveTitle = ref(""),
  grid = ref<HTMLElement>();
const cell = computed(() => draft.value.cells[current.value]);
const issues = computed(() => nameIssues(draft.value.cells.map((c) => c.name)));
const missing = computed(
  () => draft.value.cells.filter((c) => !c.name.trim()).length
);
const hiddenCount = computed(
  () =>
    Object.values(draft.value.hidden ?? {}).filter(
      (c) => c.name || c.description || c.caption
    ).length
);
const estimate = computed(() => {
  const match = props.size?.match(/^(\d+)[x×](\d+)$/i);
  if (match)
    return (
      Math.floor(+match[1] / draft.value.cols) +
      " × " +
      Math.floor(+match[2] / draft.value.rows) +
      " px / 格"
    );
});
async function resize(rows: number, cols: number) {
  if (!rows || !cols) return;
  const d = draft.value;
  const hidden = d.cells.filter(
    (c, i) =>
      (c.locked || c.name || c.description || c.caption) &&
      (Math.floor(i / d.cols) >= rows || i % d.cols >= cols)
  );
  if (hidden.length)
    try {
      await ElMessageBox.confirm(
        "将隐藏 " + hidden.length + " 格内容，切回原行列可恢复。",
        "调整行列",
        { lockScroll: false }
      );
    } catch {
      return;
    }
  draft.value = resizeSheet(d, rows, cols);
  current.value = 0;
}
function swap(a: number, b: number) {
  const cells = draft.value.cells;
  if (!cells[a] || !cells[b] || a === b) return;
  [cells[a], cells[b]] = [cells[b], cells[a]];
  current.value = b;
  void nextTick(() =>
    grid.value?.querySelectorAll<HTMLButtonElement>(".grip")[b]?.focus()
  );
}
function move(e: KeyboardEvent, i: number) {
  const cols = draft.value.cols;
  const delta: Record<string, number> = {
    ArrowLeft: i % cols ? -1 : 0,
    ArrowRight: i % cols === cols - 1 ? 0 : 1,
    ArrowUp: -cols,
    ArrowDown: cols,
  };
  if (e.key in delta) {
    e.preventDefault();
    swap(i, i + delta[e.key]);
  }
}
function paste(entries: { index: number; name: string }[]) {
  for (const { index, name } of entries) {
    draft.value.cells[index] = { name, description: "", locked: true };
  }
}
function savePreset() {
  const title = saveTitle.value.trim();
  if (!title) return;
  const all = store.settings.sheetPresets ?? [];
  if (all.some((p) => p.title === title)) {
    customMessage.warning("请换一个预设名");
    return;
  }
  store.settings.sheetPresets = [
    ...all,
    { ...snapshot(draft.value), title, id: crypto.randomUUID() },
  ];
  draft.value.title = title;
  saveTitle.value = "";
  customMessage.success("已保存到我的预设");
}
</script>
<template>
  <BaseDialog
    title="编辑宫格"
    width="940px"
    height="min(730px,92vh)"
    :model-value="true"
    :close-on-backdrop-click="false"
    @update:model-value="emit('close')"
    ><template #content>
      <div class="editor">
        <div class="row">
          <el-button-group
            ><el-button v-for="n in [3, 4]" :key="n" @click="resize(n, n)"
              >{{ n }} × {{ n }}</el-button
            ></el-button-group
          >
          <label
            >行
            <el-input-number
              :model-value="draft.rows"
              controls-position="right"
              :min="1"
              :max="12"
              :precision="0"
              @change="resize($event, draft.cols)" /></label
          ><label
            >列
            <el-input-number
              :model-value="draft.cols"
              controls-position="right"
              :min="1"
              :max="12"
              :precision="0"
              @change="resize(draft.rows, $event)" /></label
          ><small>{{ estimate }}</small>
          <el-switch
            v-model="draft.lettering"
            active-value="caption"
            inactive-value="none"
            active-text="有字"
          />
          <el-switch
            v-model="draft.background"
            active-value="transparent"
            inactive-value="solid"
            :active-text="
              transparency === 'prompt' ? '透明底（提示词）' : '透明底'
            "
            :disabled="
              transparency === 'native' ||
              (!transparent && draft.background === 'solid')
            "
          />
          <input
            v-if="draft.background === 'solid'"
            aria-label="背景色"
            type="color"
            v-model="draft.color"
          />
        </div>
        <div class="row">
          <span v-if="hiddenCount" class="warning"
            >已隐藏 {{ hiddenCount }} 格，切回原行列可恢复</span
          ><SheetPaste
            :names="draft.cells.map((c) => c.name)"
            :current="current"
            @paste="paste"
          /><el-button link @click="fillSheet(draft)">随机填空</el-button
          ><el-button link @click="fillSheet(draft, true)">换一批</el-button
          ><el-button link type="primary" @click="emit('apply', draft, true)"
            >AI 补全</el-button
          ><span v-if="issues.size" class="warning"
            >待填 {{ missing }} 格 · 名称异常
            {{ issues.size - missing }} 格</span
          ><span
            v-if="!transparent && draft.background === 'transparent'"
            class="warning"
            >当前模型请改用纯色底</span
          ><el-button link class="right" @click="preview = !preview">{{
            preview ? "返回编辑" : "查看最终提示词"
          }}</el-button>
        </div>
        <pre v-if="preview">{{
          issues.size ? "请先补齐格子并检查名称" : assembleSheet(prompt, draft)
        }}</pre>
        <div v-else class="work">
          <div class="scroll" ref="grid">
            <VueDraggableNext
              class="grid"
              :style="{
                gridTemplateColumns:
                  'repeat(' + draft.cols + ',minmax(100px,1fr))',
              }"
              :model-value="draft.cells"
              handle=".grip"
              :force-fallback="true"
              :fallback-tolerance="4"
              @end="swap($event.oldIndex, $event.newIndex)"
            >
              <div
                v-for="(item, i) in draft.cells"
                :key="i"
                class="tile"
                :class="{ active: i === current, invalid: issues.has(i) }"
                @click="current = i"
              >
                <div class="row">
                  <button
                    class="grip"
                    title="拖动或按方向键交换整格"
                    @keydown="move($event, i)"
                  >
                    <GripVertical :size="14" />{{ i + 1 }}</button
                  ><button
                    class="right"
                    :aria-label="item.locked ? '解锁' : '锁定'"
                    :aria-pressed="!!item.locked"
                    @click="item.locked = !item.locked"
                  >
                    <component
                      :is="item.locked ? LockKeyhole : LockKeyholeOpen"
                      :size="14"
                    />
                  </button>
                </div>
                <button class="title" @focus="current = i">
                  {{ item.name || "待填" }}</button
                ><small>{{
                  issues.get(i) || item.description || item.name
                }}</small>
              </div>
            </VueDraggableNext>
          </div>
          <div class="detail">
            <strong
              >第 {{ Math.floor(current / draft.cols) + 1 }} 行 · 第
              {{ (current % draft.cols) + 1 }} 列</strong
            >
            <label
              >素材名<el-input
                v-model="cell.name"
                maxlength="80"
                @input="cell.locked = true"
            /></label>
            <label
              >动作<el-input
                type="textarea"
                :rows="4"
                v-model="cell.description"
                placeholder="留空时使用素材名"
                @input="cell.locked = true"
            /></label>
            <label v-if="draft.lettering === 'caption'"
              >画面文字<el-input
                v-model="cell.caption"
                @input="cell.locked = true"
            /></label>
            <el-checkbox v-model="cell.locked">锁定这一格</el-checkbox
            ><small>拖动左上角的编号，或聚焦编号后按方向键交换整格。</small>
          </div>
        </div>
      </div> </template
    ><template #footer
      ><div class="row foot">
        <el-input
          v-model="saveTitle"
          placeholder="新预设名称"
          maxlength="50"
        /><el-button :disabled="!saveTitle.trim()" @click="savePreset"
          >另存预设</el-button
        ><el-button class="right" @click="emit('close')">取消</el-button
        ><el-button type="primary" @click="emit('apply', draft, false)"
          >应用宫格</el-button
        >
      </div></template
    ></BaseDialog
  >
</template>
<style scoped>
.editor,
.detail {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
  color: var(--text-color);
  font-size: 13px;
}
.editor input[type="color"] {
  width: 34px;
  height: 26px;
  padding: 0;
  border: 0;
  cursor: pointer;
}
.editor {
  height: 100%;
}
.row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.row .el-button + .el-button {
  margin-left: 0;
}
.row .el-input-number {
  width: 82px;
}
.row .right {
  margin-left: auto !important;
}
.work {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(155px, 26%);
  gap: 16px;
  min-height: 0;
  flex: 1;
}
.scroll,
.detail,
pre {
  overflow: auto;
}
.grid {
  display: grid;
  gap: 7px;
}
.tile {
  padding: 7px;
  min-width: 0;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--card-bg);
  cursor: pointer;
}
.tile:hover,
.tile.active {
  border-color: var(--el-color-primary);
}
.tile.active {
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
}
.tile button {
  display: flex;
  align-items: center;
  background: none;
  border: 0;
  cursor: pointer;
  font: inherit;
  color: inherit;
  padding: 2px;
}
.tile .grip {
  cursor: grab;
  font-size: 12px;
  touch-action: none;
  user-select: none;
}
.tile .title {
  display: block;
  font-weight: 600;
  max-width: 100%;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  margin: 4px 0;
}
.tile small {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  line-height: 1.5;
  height: 3em;
  overflow-wrap: anywhere;
}
small,
.tile .row {
  color: var(--el-text-color-secondary);
}
.tile.invalid small,
.warning {
  color: var(--el-color-warning);
}
.detail > label:not(.el-checkbox) {
  display: grid;
  gap: 6px;
}
.foot {
  width: 100%;
}
.foot .el-input {
  width: min(32%, 220px);
}
pre {
  white-space: pre-wrap;
  line-height: 1.8;
  font: inherit;
  overflow-wrap: anywhere;
}
</style>
