<!--
  Copyright 2025-2026 miaotouy(Github@miaotouy)

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->

<template>
  <div class="ffmpeg-console">
    <div class="console-header">
      <div class="header-left">
        <el-icon><Terminal /></el-icon>
        <span>实时控制台</span>
      </div>
      <div class="header-right">
        <el-button link @click="copyLogs">
          <template #icon
            ><el-icon><Copy /></el-icon
          ></template>
          复制
        </el-button>
        <el-button link @click="clearLogs">
          <template #icon
            ><el-icon><Trash /></el-icon
          ></template>
          清空
        </el-button>
        <el-button
          link
          :icon="autoScroll ? Check : X"
          @click="autoScroll = !autoScroll"
        >
          自动滚动
        </el-button>
      </div>
    </div>
    <div class="console-body" ref="bodyRef">
      <div v-if="!logs.length" class="empty-state">等待任务执行日志...</div>
      <div
        v-for="(log, idx) in logs"
        :key="idx"
        class="log-line"
        :class="getLogClass(log)"
      >
        <span class="line-num">{{ idx + 1 }}</span>
        <span class="line-content">{{ log }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, onMounted, nextTick } from "vue";
import { Terminal, Trash, Copy, Check, X } from "lucide-vue-next";
import { writeText } from "@/platform/native/clipboard";
import { customMessage } from "@/utils/customMessage";

const props = defineProps<{
  logs: string[];
}>();

const emit = defineEmits(["clear"]);

const bodyRef = ref<HTMLElement | null>(null);
const autoScroll = ref(true);

const clearLogs = () => {
  emit("clear");
};

const copyLogs = async () => {
  if (!props.logs.length) return;
  try {
    await writeText(props.logs.join("\n"));
    customMessage.success("已复制到剪贴板");
  } catch (err) {
    customMessage.error("复制失败");
  }
};

const getLogClass = (log: string) => {
  const lower = log.toLowerCase();
  if (lower.includes("error") || lower.includes("failed")) return "log-error";
  if (lower.includes("warning")) return "log-warn";
  if (
    lower.includes("duration:") ||
    lower.includes("video:") ||
    lower.includes("audio:")
  )
    return "log-info";
  return "";
};

const scrollToBottom = () => {
  if (!bodyRef.value || !autoScroll.value) return;
  bodyRef.value.scrollTop = bodyRef.value.scrollHeight;
};

watch(
  () => props.logs.length,
  () => {
    nextTick(scrollToBottom);
  }
);

onMounted(scrollToBottom);
</script>

<style scoped>
.ffmpeg-console {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--input-bg);
  border-radius: 8px;
  overflow: hidden;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.console-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--card-bg);
  border-bottom: var(--border-width) solid var(--border-color);
  color: var(--text-color);
  font-size: 12px;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.console-body {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
  color: var(--text-color);
  font-size: 13px;
  line-height: 1.5;
}

.log-line {
  display: flex;
  gap: 12px;
  white-space: pre-wrap;
  word-break: break-all;
  border-bottom: var(--border-width) solid var(--border-color-light);
  padding: 2px 0;
}

.line-num {
  color: var(--text-color-light);
  min-width: 30px;
  text-align: right;
  user-select: none;
}

.line-content {
  flex: 1;
}

.log-error {
  color: var(--el-color-danger);
}
.log-warn {
  color: var(--el-color-warning);
}
.log-info {
  color: var(--el-color-primary);
  font-weight: bold;
}

.empty-state {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-color-light);
  font-style: italic;
}

/* 滚动条 */
.console-body::-webkit-scrollbar {
  width: 8px;
}
.console-body::-webkit-scrollbar-thumb {
  background: var(--scrollbar-thumb-color);
  border-radius: 4px;
}
.console-body::-webkit-scrollbar-thumb:hover {
  background: var(--scrollbar-thumb-hover-color);
}
</style>
