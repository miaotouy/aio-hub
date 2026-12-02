<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<template>
  <div class="subtitle-timeline">
    <div class="subtitle-timeline__header">
      <span class="subtitle-timeline__title">
        字幕时间轴
        <span class="subtitle-timeline__count">({{ subtitles.length }})</span>
      </span>
      <div class="subtitle-timeline__actions">
        <!-- 自动滚动开关 -->
        <el-checkbox
          v-model="autoScroll"
          size="small"
          style="margin-right: 8px"
        >
          自动滚动
        </el-checkbox>

        <!-- 复制全部下拉菜单 -->
        <el-dropdown trigger="click" :disabled="!subtitles.length">
          <el-button size="small" :disabled="!subtitles.length">
            <CopyIcon :size="14" class="btn-icon-left" /> 复制全部
            <ChevronDownIcon :size="12" class="btn-icon-right" />
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="copyAll(false)"
                >复制纯文本</el-dropdown-item
              >
              <el-dropdown-item @click="copyAll(true)"
                >复制带时间文本</el-dropdown-item
              >
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <!-- 发送到 Chat 下拉菜单 -->
        <el-dropdown trigger="click" :disabled="!subtitles.length">
          <el-button size="small" type="success" :disabled="!subtitles.length">
            <MessageSquareIcon :size="14" class="btn-icon-left" /> 发送到 Chat
            <ChevronDownIcon :size="12" class="btn-icon-right" />
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item @click="sendToChat(false)"
                >发送纯文本</el-dropdown-item
              >
              <el-dropdown-item @click="sendToChat(true)"
                >发送带时间文本</el-dropdown-item
              >
            </el-dropdown-menu>
          </template>
        </el-dropdown>

        <el-button
          size="small"
          type="primary"
          :disabled="!subtitles.length"
          @click="onExportSrt"
        >
          <DownloadIcon :size="14" /> 导出 SRT
        </el-button>
        <el-button
          size="small"
          type="warning"
          :disabled="!subtitles.length"
          @click="$emit('clear-all')"
        >
          <TrashIcon :size="14" /> 一键清空
        </el-button>
      </div>
    </div>

    <div class="subtitle-timeline__table-wrapper" ref="listRef">
      <table class="subtitle-table" v-if="subtitles.length">
        <thead>
          <tr>
            <th class="col-index">#</th>
            <th class="col-preview">画面</th>
            <th class="col-time">开始</th>
            <th class="col-time">结束</th>
            <th class="col-duration">持续</th>
            <th class="col-text">字幕文本</th>
            <th class="col-ops">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(sub, index) in subtitles"
            :key="sub.id"
            class="subtitle-row"
            :class="{
              'row-processing': sub.status === 'processing',
              'row-pending': sub.status === 'pending',
            }"
            @click="selectRow(sub.id)"
          >
            <td class="col-index">{{ index + 1 }}</td>
            <td class="col-preview">
              <div
                class="frame-preview-box"
                v-if="sub.frameUrl"
                @click.stop="viewImage(sub.frameUrl)"
                title="点击查看大图"
              >
                <img
                  :src="sub.frameUrl"
                  class="frame-preview-img"
                  @load="onImageLoad"
                />
              </div>
              <span v-else class="no-frame">-</span>
            </td>
            <td class="col-time">{{ formatTime(sub.startMs) }}</td>
            <td class="col-time">{{ formatTime(sub.endMs) }}</td>
            <td class="col-duration">
              {{ formatDuration(sub.endMs - sub.startMs) }}
            </td>
            <td class="col-text">
              <el-input
                v-if="editingId === sub.id"
                :ref="setEditorRef"
                v-model="editingText"
                type="textarea"
                size="small"
                :autosize="{ minRows: 1, maxRows: 4 }"
                class="text-cell-input"
                @click.stop
                @blur="commitEdit(sub)"
                @keydown.enter.exact.prevent="commitEdit(sub)"
                @keydown.ctrl.enter.prevent="commitEdit(sub)"
                @keydown.esc.stop.prevent="cancelEdit"
              />
              <div
                v-else
                class="text-cell"
                :class="{ 'text-cell--editable': isEditable(sub) }"
                :title="isEditable(sub) ? '点击编辑' : ''"
                @click.stop="startEdit(sub)"
              >
                <span v-if="sub.status === 'pending'" class="status-tag pending"
                  >等待识别...</span
                >
                <span
                  v-else-if="sub.status === 'processing'"
                  class="status-tag processing"
                  >正在识别...</span
                >
                <span
                  v-else-if="sub.status === 'error'"
                  class="status-tag error"
                  >识别失败</span
                >
                <span v-else>{{ sub.text || "(空)" }}</span>
              </div>
            </td>
            <td class="col-ops">
              <div class="ops-cell">
                <button
                  class="icon-btn"
                  title="删除"
                  @click.stop="remove(sub.id)"
                >
                  <TrashIcon :size="13" />
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-else class="subtitle-timeline__empty">
        暂无字幕，开始监控后将在此显示
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick } from "vue";
import {
  ElButton,
  ElDropdown,
  ElDropdownMenu,
  ElDropdownItem,
  ElCheckbox,
  ElInput,
} from "element-plus";
import {
  Copy as CopyIcon,
  Download as DownloadIcon,
  Trash2 as TrashIcon,
  MessageSquare as MessageSquareIcon,
  ChevronDown as ChevronDownIcon,
} from "lucide-vue-next";
import { formatSrtTime } from "../utils/algorithms";
import { useImageViewer } from "@/composables/useImageViewer";
import type { SubtitleEntry } from "../types";

const props = defineProps<{
  subtitles: SubtitleEntry[];
}>();
const emit = defineEmits<{
  (e: "remove", id: string): void;
  (e: "update-text", id: string, text: string): void;
  (e: "export-srt"): void;
  (e: "copy-all", withTime: boolean): void;
  (e: "send-to-chat", withTime: boolean): void;
  (e: "select", id: string): void;
  (e: "clear-all"): void;
}>();

const listRef = ref<HTMLDivElement | null>(null);
const autoScroll = ref(true);
const imageViewer = useImageViewer();

// ===== 行内编辑 =====
const editingId = ref<string | null>(null);
const editingText = ref("");
const editorRef = ref<InstanceType<typeof ElInput> | null>(null);

function setEditorRef(el: unknown) {
  if (el) editorRef.value = el as InstanceType<typeof ElInput>;
}

/** 仅识别完成的字幕可编辑，待识别/识别中/失败条目不可改。 */
function isEditable(sub: SubtitleEntry): boolean {
  return sub.status === "done" || sub.status === undefined;
}

function startEdit(sub: SubtitleEntry) {
  if (!isEditable(sub) || editingId.value === sub.id) return;
  editingId.value = sub.id;
  editingText.value = sub.text;
  nextTick(() => editorRef.value?.focus());
}

function commitEdit(sub: SubtitleEntry) {
  if (editingId.value !== sub.id) return;
  const text = editingText.value;
  editingId.value = null;
  editorRef.value = null;
  if (text !== sub.text) {
    emit("update-text", sub.id, text);
  }
}

function cancelEdit() {
  editingId.value = null;
  editorRef.value = null;
}

function viewImage(url: string) {
  imageViewer.show(url);
}

function scrollToBottom() {
  if (!autoScroll.value) return;
  nextTick(() => {
    const el = listRef.value;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: "smooth",
    });
  });
}

// 监听字幕长度变化，自动滚动到底部
watch(
  () => props.subtitles.length,
  (newLen, oldLen) => {
    if (newLen > oldLen) {
      scrollToBottom();
    }
  }
);

// 图片加载完成时，如果开启了自动滚动，再次滚动到底部，防止图片撑开高度导致滚动不到位
function onImageLoad() {
  if (autoScroll.value) {
    scrollToBottom();
  }
}

function formatTime(ms: number): string {
  return formatSrtTime(ms);
}

function formatDuration(ms: number): string {
  const seconds = (ms / 1000).toFixed(2);
  return `${seconds}s`;
}

function selectRow(id: string) {
  emit("select", id);
}

function remove(id: string) {
  emit("remove", id);
}

function copyAll(withTime: boolean) {
  emit("copy-all", withTime);
}

function sendToChat(withTime: boolean) {
  emit("send-to-chat", withTime);
}

function onExportSrt() {
  emit("export-srt");
}
</script>

<style scoped>
.subtitle-timeline {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.subtitle-timeline__header {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
  flex-shrink: 0;
}

.subtitle-timeline__title {
  white-space: nowrap;
  font-weight: 600;
  font-size: 14px;
}

.subtitle-timeline__count {
  color: var(--el-text-color-secondary);
  font-weight: 400;
  margin-left: 4px;
}

.subtitle-timeline__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.btn-icon-left {
  margin-right: 4px;
}

.btn-icon-right {
  margin-left: 4px;
}

.subtitle-timeline__table-wrapper {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
  background: var(--card-bg);
  backdrop-filter: blur(var(--ui-blur));
  border: var(--border-width) solid var(--border-color);
  border-radius: 8px;
}

.subtitle-timeline__empty {
  color: var(--el-text-color-secondary);
  text-align: center;
  padding: 48px 0;
  font-size: 13px;
}

.subtitle-table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  font-size: 13px;
}

.subtitle-table th,
.subtitle-table td {
  padding: 10px 12px;
  border-bottom: var(--border-width) solid var(--border-color);
}

.subtitle-table th {
  background: var(--sidebar-bg);
  color: var(--el-text-color-secondary);
  font-weight: 600;
  position: sticky;
  top: 0;
  z-index: 1;
}

.subtitle-row {
  cursor: pointer;
  transition: background-color 0.15s;
}

.subtitle-row:hover {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.08)
  );
}

.col-index {
  width: 40px;
  text-align: center;
  color: var(--el-text-color-secondary);
}

.col-preview {
  width: 80px;
  text-align: center;
}

.frame-preview-box {
  width: 80px;
  max-height: 40px;
  border-radius: 4px;
  overflow: hidden;
  border: var(--border-width) solid var(--border-color);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    border-color 0.2s ease,
    background-color 0.2s ease,
    color 0.2s ease,
    opacity 0.2s ease;
}

.frame-preview-box:hover {
  border-color: var(--el-color-primary);
}

.frame-preview-img {
  width: 100%;
  height: auto;
  max-height: 40px;
  object-fit: contain;
}

.no-frame {
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.col-time {
  width: 110px;
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  color: var(--el-text-color-regular);
}

.status-tag {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
  font-weight: normal;
}

.status-tag.pending {
  background: rgba(var(--el-color-info-rgb), 0.1);
  color: var(--el-text-color-secondary);
}

.status-tag.processing {
  background: rgba(var(--el-color-primary-rgb), 0.1);
  color: var(--el-color-primary);
  animation: pulse 1.5s infinite;
}

.status-tag.error {
  background: rgba(var(--el-color-danger-rgb), 0.1);
  color: var(--el-color-danger);
}

@keyframes pulse {
  0%,
  100% {
    opacity: 0.6;
  }
  50% {
    opacity: 1;
  }
}

.subtitle-row.row-processing {
  background-color: rgba(
    var(--el-color-primary-rgb),
    calc(var(--card-opacity) * 0.03)
  );
}

.col-duration {
  width: 70px;
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  color: var(--el-text-color-secondary);
}

.col-text {
  color: var(--el-text-color-primary);
  font-weight: 500;
}

.text-cell {
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.5;
}

.text-cell--editable {
  cursor: text;
  border-radius: 4px;
  padding: 2px 4px;
  margin: -2px -4px;
  transition: background-color 0.15s;
}

.text-cell--editable:hover {
  background: rgba(var(--el-color-primary-rgb), 0.08);
  box-shadow: inset 0 0 0 1px rgba(var(--el-color-primary-rgb), 0.25);
}

.text-cell-input {
  width: 100%;
}

.text-cell-input :deep(.el-textarea__inner) {
  font-size: 13px;
  line-height: 1.5;
  padding: 4px 8px;
  resize: none;
  background: var(--input-bg);
  border-color: var(--el-color-primary);
}

.col-ops {
  width: 60px;
  text-align: center;
}

.ops-cell {
  display: flex;
  justify-content: center;
  gap: 4px;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: var(--el-fill-color);
  color: var(--el-text-color-regular);
  cursor: pointer;
  transition:
    background-color 0.15s,
    color 0.15s;
}

.icon-btn:hover {
  background: var(--el-color-danger);
  color: #fff;
}
</style>
