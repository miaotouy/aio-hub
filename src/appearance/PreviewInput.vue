<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed } from "vue";
import ComponentHeader from "@/components/ComponentHeader.vue";
import { normalizeInputToolbarLayout } from "@/shared/chat/input-toolbar";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import ToolbarUsageBadge from "@/tools/llm-chat/components/message-input/toolbar/ToolbarUsageBadge.vue";
import { resolveInputToolbarStatuses } from "@/tools/llm-chat/components/message-input/toolbar/inputToolbarStatuses";
import ToolbarSurface from "@/tools/llm-chat/components/message-input/toolbar/ToolbarSurface.vue";
import { resolveInputToolbarActions } from "@/tools/llm-chat/components/message-input/toolbar/inputToolbarActions";
import AppearanceSlot from "./AppearanceSlot.vue";
import type { Activity } from "@/shared/chat/appearance";
const props = defineProps<{ activity: Activity; detached: boolean }>();
const { settings } = useChatSettings();
const prefs = computed(() => settings.value.uiPreferences);
const layout = computed(() =>
  normalizeInputToolbarLayout(prefs.value.inputToolbar)
);
const badges = computed(() =>
  resolveInputToolbarStatuses(layout.value.statusIds).filter(
    (s) => s.id === "context-tokens" || s.id === "input-tokens"
  )
);
const sending = computed(() =>
  ["thinking", "tool", "reply"].includes(props.activity)
);
const actions = computed(() =>
  resolveInputToolbarActions({
    disabled: false,
    hasAgent: true,
    hasText: true,
    hasAttachments: false,
    hasTextAttachments: false,
    isSending: sending.value,
    isCompleting: false,
    isTranslating: false,
    isCompressing: false,
    translationEnabled: settings.value.translation.enabled,
    compressionEnabled: false,
    isDetached: props.detached,
    isExpanded: false,
    isStreamingEnabled: prefs.value.isStreaming,
    isInputHeightLocked: false,
    hasClipboardDraft: false,
    toolCallingEnabled: false,
    isVcpChannel: false,
    knowledgeCount: 0,
    searchAvailable: !props.detached,
  }).map((action) => ({ ...action, testId: undefined }))
);
</script>
<template>
  <div
    class="message-input-container chat-message-input chat-input"
    :data-detached="detached"
    data-expanded="false"
    :data-editor="prefs.useNativeTextarea ? 'textarea' : 'codemirror'"
  >
    <AppearanceSlot name="input.background" /><AppearanceSlot
      name="input.top"
    /><AppearanceSlot name="input.foreground" />
    <div class="main-content input-content chat-input-content" inert>
      <div class="input-wrapper chat-input-layout">
        <div class="chat-input-editor">那我把窗边的灯也打开。</div>
        <ComponentHeader
          v-if="detached || prefs.enableDetachableHandle"
          position="inline"
          drag-mode="detach"
          :collapsible="false"
          class="detachable-handle chat-input-handle"
        />
        <ToolbarSurface
          preview
          :actions="actions"
          :pinned-ids="layout.pinnedActionIds"
          :is-sending="sending"
        >
          <template #status>
            <ToolbarUsageBadge
              v-for="badge in badges"
              :key="badge.id"
              :status="badge"
              :text="badge.sample"
              :usage="
                badge.id === 'context-tokens' &&
                prefs.contextUsageDisplay === 'ring'
                  ? 0.25
                  : undefined
              "
            />
          </template>
        </ToolbarSurface>
      </div>
    </div>
  </div>
</template>
<style
  scoped
  src="../tools/llm-chat/components/message-input/inputLayout.css"
></style>
<style scoped>
.chat-input-editor {
  padding: 8px 12px;
  min-height: 36px;
  font-size: 14px;
  line-height: 1.6;
}
</style>
