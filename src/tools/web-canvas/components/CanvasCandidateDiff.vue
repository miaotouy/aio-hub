<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { ref, watch, onBeforeUnmount, defineAsyncComponent } from "vue";
const RichCodeEditor = defineAsyncComponent(
  () => import("@/components/common/RichCodeEditor.vue")
);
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
      <RichCodeEditor
        diff
        read-only
        class="diff-editor"
        :language="candidate.path.split('.').pop()"
        :original="
          (compareCurrent ? current?.content : candidate.before.content) ?? ''
        "
        :modified="candidate.after"
        :options="{
          renderSideBySide: false,
          minimap: { enabled: false },
          wordWrap: 'on',
          hideUnchangedRegions: {
            enabled: true,
            contextLineCount: 3,
            minimumLineCount: 5,
          },
        }"
      />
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
.diff-editor {
  width: 100%;
  height: clamp(180px, 38vh, 420px);
}
</style>
