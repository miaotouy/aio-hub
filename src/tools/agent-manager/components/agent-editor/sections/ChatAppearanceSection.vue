<!-- Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, inject, type Ref } from "vue";
import { useChatSettings } from "@/tools/llm-chat/composables/settings/useChatSettings";
import AppearanceEditor from "@/appearance/AppearanceEditor.vue";
import {
  agentBook,
  emptyBook,
} from "@/appearance/compile";
import { hasAppearanceProfiles } from "@/shared/chat/appearance";
import type { ChatAgent } from "@/shared/agents/types";
const form = inject<ChatAgent>("agent-edit-form")!;
const assets = inject<Ref<boolean>>("assets-dialog-visible")!;
const { settings, isLoaded } = useChatSettings();
const prefs = computed(() => settings.value.uiPreferences);
const book = computed({
  get: () => agentBook(form, prefs.value.sidebarPortraits?.[form.id]),
  set: (value) => (form.chatAppearance = value),
});
</script>
<template>
  <p v-if="form.chatAppearance && !hasAppearanceProfiles(form.chatAppearance)">
    聊天外观的方案或图层格式有误。请修正角色配置中的
    chatAppearance，或从原文件重新导入。
  </p>
  <AppearanceEditor
    v-else-if="isLoaded"
    v-model="book"
    data-setting-id="chatAppearance"
    :agent="form"
    :library="prefs.chatAppearance ?? emptyBook()"
    @assets="assets = true"
  />
</template>
