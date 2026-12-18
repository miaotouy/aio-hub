<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import type { CanvasFileState } from "@/shared/canvas/files";
import { backendCanvasFilesClient } from "@/services/backend-canvas-files-client";
import { useCanvasStorage } from "../composables/useCanvasStorage";
import { useCanvasPreview } from "../composables/useCanvasPreview";
import { useCanvasDiagnostics } from "../composables/useCanvasDiagnostics";
import CanvasPreviewPane, {
  type CanvasPreviewMessage,
} from "./window/CanvasPreviewPane.vue";

// Key this component by revision and source. Each instance owns exactly one frame.
const props = defineProps<{
  canvasId: string;
  revision: string;
  state?: CanvasFileState;
  project?: boolean;
  capture?: boolean;
}>();
const emit = defineEmits<{
  paintable: [];
  ready: [warnings: string[]];
  failed: [message: string];
}>();
const storage = useCanvasStorage();
const diagnostics = useCanvasDiagnostics();
let state: CanvasFileState;
let path = "";
let finished = false;
let paintable = false;
let checking = false;
const warnings = new Set<string>();
const failure = ref("");
const {
  previewSessionId,
  previewSrc,
  previewSrcdoc,
  previewError,
  forceRefresh,
} = useCanvasPreview({
  canvasId: () => props.canvasId,
  basePath: () => path,
  entryFile: () => state.metadata.entryFile,
  readFile: storage.readPhysicalFile,
  previewOverrides: () => (props.project ? {} : state.preview),
  previewRevision: () => props.revision,
  capture: props.capture,
  // The comparison view is deliberately excluded from the working draft's diagnostics.
  beginPreview: props.project ? undefined : diagnostics.beginPreview,
});
function fail(reason: unknown) {
  if (finished) return;
  finished = true;
  failure.value = reason instanceof Error ? reason.message : String(reason);
  emit("failed", failure.value);
}
function verify(snapshot: CanvasFileState) {
  if (
    !props.revision ||
    (props.project
      ? (snapshot.projectRevision ?? snapshot.revision)
      : snapshot.revision) !== props.revision ||
    snapshot.metadata.id !== props.canvasId
  )
    throw new Error("画布内容已变化，请重新预览");
}
onMounted(async () => {
  try {
    state =
      props.state ?? (await backendCanvasFilesClient.state(props.canvasId));
    if (finished) return;
    verify(state);
    path = await storage.getCanvasBasePath(props.canvasId);
    if (finished) return;
    await forceRefresh();
    if (previewError.value) fail(previewError.value);
  } catch (error) {
    fail(error);
  }
});
onBeforeUnmount(() => {
  finished = true;
});
function report(message: CanvasPreviewMessage) {
  if (message.type !== "canvas-runtime-error" || finished) return;
  if (!props.project) diagnostics.report(message);
  if (props.capture && warnings.size < 8 && message.message)
    warnings.add(message.message.slice(0, 300));
}
function loaded() {
  if (finished || paintable) return;
  paintable = true;
  emit("paintable");
}
async function ready() {
  if (!props.capture || !paintable || finished || checking) return;
  checking = true;
  try {
    // Physical resources may have changed since registration, while the iframe loaded.
    const [current] = await Promise.all([
      backendCanvasFilesClient.state(props.canvasId),
      diagnostics.flush(),
    ]);
    if (finished) return;
    verify(current);
    if (diagnostics.error.value) warnings.add(diagnostics.error.value);
    finished = true;
    emit("ready", [...warnings]);
  } catch (error) {
    fail(error);
  }
}
</script>
<template>
  <p v-if="failure && !capture" role="alert">{{ failure }}</p>
  <CanvasPreviewPane
    v-else-if="previewSessionId"
    :preview-src="previewSrc"
    :preview-srcdoc="previewSrcdoc"
    :session-id="previewSessionId"
    :is-refreshing="false"
    @console-message="report"
    @mixed="fail"
    @paintable="loaded"
    @ready="ready"
  />
</template>
