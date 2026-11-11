// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { ref } from "vue";
import { useChatSettings } from "../settings/useChatSettings";
import { useSessionManager } from "../session/useSessionManager";
import { useNodeManager } from "../session/useNodeManager";
import { useLlmRequest } from "@/composables/useLlmRequest";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useRichTextRendererStore } from "@/tools/rich-text-renderer/stores/store";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createTopicNamer } from "../../../../backend/chat/execution/topic-namer";
const logger = createModuleLogger("llm-chat/topic-namer");
const errorHandler = createModuleErrorHandler("llm-chat/topic-namer");
const generatingSessionIds = ref<Set<string>>(new Set());
const unsupportedStructuredOutputModelKeys = new Set<string>();
/** Renderer state and feedback around the shared title generator. */
export function useTopicNamer() {
  const settings = useChatSettings();
  const profiles = useLlmProfiles();
  const nodes = useNodeManager();
  const { sendRequest } = useLlmRequest();
  return createTopicNamer({
    logger,
    sendRequest,
    getSettings: () => settings.settings.value,
    loadSettings: async () => {
      if (!settings.isLoaded.value) await settings.loadSettings();
    },
    loadProfiles: async () => {
      if (!profiles.isLoaded.value) await profiles.loadProfiles();
    },
    getProfileById: (id) => profiles.getProfileById(id),
    getThinkTagNames: () =>
      useRichTextRendererStore()
        .llmThinkRules.map((rule) => rule.tagName)
        .filter(Boolean),
    getNodePath: nodes.getNodePath,
    updateSession: (...args) => {
      useSessionManager().updateSession(...args);
    },
    reportError: (error, id) =>
      errorHandler.handle(error as Error, {
        userMessage: "生成会话标题失败",
        context: { sessionId: id },
      }),
    generatingSessionIds: generatingSessionIds.value,
    unsupportedStructuredOutputModelKeys,
  });
}
