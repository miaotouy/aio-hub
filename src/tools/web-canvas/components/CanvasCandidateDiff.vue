<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref, watch, onBeforeUnmount } from "vue";
import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";
import type {
  CanvasCandidate,
  CanvasFileSnapshot,
} from "@/shared/canvas/files";
const props = defineProps<{ candidateId: string; compareCurrent?: boolean }>();
const emit = defineEmits<{ loaded: [file: CanvasFileSnapshot] }>();
const candidate = ref<CanvasCandidate>();
const current = ref<CanvasFileSnapshot>();
const error = ref("");
let generation = 0;
onBeforeUnmount(() => {
  ++generation;
});
async function load() {
  const request = ++generation;
  candidate.value = undefined;
  current.value = undefined;
  error.value = "";
  try {
    const value = await backendCanvasFilesClient.candidate(props.candidateId);
    const file = await backendCanvasFilesClient.read(
      value.canvasId,
      value.path
    );
    if (request !== generation) return;
    candidate.value = value;
    current.value = file;
    emit("loaded", file);
  } catch (failure) {
    if (request === generation)
      error.value =
        failure instanceof Error ? failure.message : "差异读取失败，请重试";
  }
}
watch(() => props.candidateId, load, { immediate: true });
</script>
<template>
  <section class="canvas-candidate-diff">
    <p v-if="error" role="alert">
      {{ error }} <el-button link @click="load">重试</el-button>
    </p>
    <template v-else-if="candidate">
      <p class="diff-path">{{ candidate.path }}</p>
      <p
        v-if="current?.revision !== candidate.before.revision"
        class="diff-warning"
      >
        文件已在其他位置更新，请对照当前内容确认。审批中的旧候选需要重新发起编辑。
      </p>
      <div class="diff-columns">
        <label
          >{{ compareCurrent ? "文件当前内容" : "编辑前"
          }}<textarea
            readonly
            :aria-label="compareCurrent ? '文件当前内容' : '编辑前'"
            :value="
              (compareCurrent ? current?.content : candidate.before.content) ??
              ''
            "
          />
        </label>
        <label
          >候选内容<textarea
            readonly
            aria-label="候选内容"
            :value="candidate.after"
          />
        </label>
      </div>
    </template>
    <p v-else>正在读取完整差异…</p>
  </section>
</template>
<style scoped>
.canvas-candidate-diff {
  min-width: 0;
  font-size: 12px;
}
.diff-path {
  overflow-wrap: anywhere;
  font-weight: 600;
}
.diff-warning {
  color: var(--warning-color);
}
.diff-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.diff-columns label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
textarea {
  width: 100%;
  box-sizing: border-box;
  height: 200px;
  resize: vertical;
  padding: 8px;
  color: var(--text-primary);
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  font: 12px/1.6 monospace;
  white-space: pre;
}
@media (max-width: 700px) {
  .diff-columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
