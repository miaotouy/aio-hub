<!-- Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, provide, ref } from "vue";
import { useImageViewer } from "@/composables/useImageViewer";
import type {
  PreviewArtifact,
  PreviewEnvironment,
} from "@/shared/chat/preview-artifacts";
import type { RichTextContext } from "@/shared/rich-text/types";
import RichTextRenderer from "@/tools/rich-text-renderer/RichTextRenderer.vue";
import HtmlInteractiveViewer from "@/tools/rich-text-renderer/components/HtmlInteractiveViewer.vue";
import { artifactScopeKey } from "@/tools/rich-text-renderer/composables/artifactScope";
import type { MessageResources } from "@/tools/rich-text-renderer/utils/messageResources";

const props = defineProps<{
  artifact: PreviewArtifact;
  renderer: PreviewEnvironment["renderer"];
  styleOptions?: PreviewEnvironment["styleOptions"];
  llmThinkRules?: PreviewEnvironment["llmThinkRules"];
  resources?: MessageResources;
  resolveAsset?: RichTextContext["resolveAsset"];
  renderFilePlaceholder?: RichTextContext["renderFilePlaceholder"];
  shouldFreeze?: boolean;
  capture?: { dark: boolean; warn: (message: string) => void };
}>();
provide(artifactScopeKey, { capture: props.capture });
const activated = ref(false);
const viewer = useImageViewer();
// A repeated background stays one image in the snapshot, IPC and rendered CSS.
const imageVariables = computed(() => {
  const images = props.artifact.cssImages;
  if (!images?.length) return;
  return Object.fromEntries(
    images.map((url, i) => [`--aio-preview-image-${i}`, `url("${url}")`])
  );
});
// Always use the browser image decoder: SVG markup never joins the host DOM.
const svg = computed(
  () =>
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(props.artifact.source)}`
);
</script>

<template>
  <div class="chat-artifact" :style="imageVariables">
    <RichTextRenderer
      v-if="artifact.mode === 'message'"
      v-bind="renderer"
      :content="artifact.source"
      :suspend-on-deactivate="!capture"
      :throttle-enabled="capture ? false : renderer.throttleEnabled"
      :enable-enter-animation="false"
      :style-options="styleOptions"
      :llm-think-rules="llmThinkRules"
      :resources="resources"
      :resolve-asset="resolveAsset"
      :render-file-placeholder="renderFilePlaceholder"
      :should-freeze="shouldFreeze"
    />
    <template v-else-if="artifact.mode === 'interactive'">
      <el-button v-if="shouldFreeze && !activated" @click="activated = true"
        >恢复预览</el-button
      >
      <HtmlInteractiveViewer
        v-else
        :content="artifact.source"
        :allow-external-scripts="renderer.allowExternalScripts"
        :enable-cdn-localizer="renderer.enableCdnLocalizer"
        immediate
        auto-height
        seamless
      />
    </template>
    <img
      v-else-if="artifact.mode === 'svg'"
      class="artifact-svg"
      :src="svg"
      :alt="artifact.path"
      role="button"
      tabindex="0"
      @click="viewer.show(svg)"
      @keydown.enter="viewer.show(svg)"
      @keydown.space.prevent="viewer.show(svg)"
    />
  </div>
</template>

<style scoped>
.chat-artifact {
  display: flow-root;
  min-width: 0;
  overflow-wrap: anywhere;
}
.chat-artifact :deep(.rich-text-renderer) {
  font-size: inherit;
  line-height: inherit;
  letter-spacing: inherit;
}
.artifact-svg {
  display: block;
  max-width: 100%;
  height: auto;
  cursor: zoom-in;
}
</style>
