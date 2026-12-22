import { getMessageText } from "../../../../shared/chat/content";
import { normalizePresetGroupState } from "@aiohub/agent-preset-core";
import { materializePresetMessage } from "../../../../shared/chat/preset-content";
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

import { ref, computed, watch, type Ref, type ComputedRef } from "vue";
import { createModuleLogger } from "@/utils/logger";
import { useDebounceFn } from "@vueuse/core";
import { useLlmChatStore } from "@/tools/llm-chat/stores/llmChatStore";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { UserProfile } from "@/shared/user-profiles/types";
import { useAgentAssetContext } from "@/tools/agent-manager/composables/useAgentAssetContext";
import { resolveEditorPresetAsset } from "../editors/presetAttachmentAssets";
import {
  MacroProcessor,
  createMacroContext,
  extractContextFromSession,
} from "@/tools/llm-chat/macro-engine";
import { useAnchorRegistry } from "@/tools/llm-chat/composables/ui/useAnchorRegistry";
import { PRESET_SOURCE_ANCHORS } from "@/shared/chat/anchors";
import { calculateShortHash } from "@/utils/hash";
import { tokenCalculatorEngine } from "@/tools/token-calculator/composables/useTokenCalculator";

const logger = createModuleLogger("llm-chat/usePresetTokenCalculator");

export function usePresetTokenCalculator(options: {
  localMessages: Ref<ChatMessageNode[]>;
  modelId: Ref<string>;
  agentName: Ref<string>;
  effectiveUserProfile: ComputedRef<UserProfile | undefined>;
  agent: Ref<any>;
  onSyncNeeded?: () => void;
}) {
  const {
    localMessages,
    modelId,
    agentName,
    effectiveUserProfile,
    agent,
    onSyncNeeded,
  } = options;
  const chatStore = useLlmChatStore();
  const anchorRegistry = useAnchorRegistry();
  const { viewer, libraries } = useAgentAssetContext();
  const currentAgent = computed(() => viewer.value ?? agent.value);
  const attachmentSignatures = computed(() =>
    JSON.stringify(
      localMessages.value.map(({ presetAttachments }) =>
        (presetAttachments ?? []).map((reference) => {
          const resolved = resolveEditorPresetAsset(
            reference,
            viewer.value,
            libraries.value,
            agent.value ?? {}
          );
          return resolved
            ? [resolved.owner.id, resolved.asset.entryId, resolved.asset.type]
            : null;
        })
      )
    )
  );

  const messageTokens = ref<Map<string, number>>(new Map());
  const isCalculatingTokens = ref(false);

  function isTemplateAnchorType(type?: string): boolean {
    if (!type) return false;
    return anchorRegistry.getAnchorById(type)?.hasTemplate === true;
  }

  function isPurePlaceholderAnchorType(type?: string): boolean {
    if (!type || type === "message") return false;
    const anchor = anchorRegistry.getAnchorById(type);
    return !!anchor && !anchor.hasTemplate;
  }

  function getAnchorDef(type?: string) {
    return type ? anchorRegistry.getAnchorById(type) : undefined;
  }

  async function runWithConcurrency<T>(
    tasks: (() => Promise<T>)[],
    concurrency: number
  ): Promise<T[]> {
    const results: T[] = [];
    let index = 0;
    async function runNext(): Promise<void> {
      while (index < tasks.length) {
        const i = index++;
        results[i] = await tasks[i]();
      }
    }
    await Promise.all(
      Array(Math.min(concurrency, tasks.length))
        .fill(null)
        .map(() => runNext())
    );
    return results;
  }

  const calculateAllTokens = async () => {
    if (!modelId.value || localMessages.value.length === 0) {
      messageTokens.value = new Map();
      return;
    }

    isCalculatingTokens.value = true;
    const newTokens = new Map<string, number>();
    let hasChanges = false;

    const baseContext = createMacroContext({
      charName: agentName.value || "Assistant",
      userProfile: effectiveUserProfile.value || undefined,
      agent: currentAgent.value,
    });

    if (chatStore.currentFullSession) {
      const sessionContext = extractContextFromSession(
        chatStore.currentFullSession.index,
        chatStore.currentFullSession.detail,
        currentAgent.value,
        effectiveUserProfile.value || undefined
      );
      Object.assign(baseContext, sessionContext);
    }

    const macroProcessor = new MacroProcessor();
    const tokenizerResult = await tokenCalculatorEngine.calculateTokens(
      "",
      modelId.value
    );
    const tokenizerName = tokenizerResult.tokenizerName;
    // Agent presets only receive a model ID here. Use the default estimator rather
    // than re-reading mutable global metadata at runtime.
    const visionTokenCost = undefined;

    let normalized: ChatMessageNode[];
    try {
      normalized = normalizePresetGroupState(
        localMessages.value,
        agent.value?.presetGroups
      );
    } catch (error) {
      logger.warn("预设配置需要调整后计算", { error: String(error) });
      isCalculatingTokens.value = false;
      messageTokens.value = new Map();
      return;
    }
    const tasks = normalized.map((message) => async () => {
      if (
        message.type === PRESET_SOURCE_ANCHORS.TOOL ||
        message.type === PRESET_SOURCE_ANCHORS.WORLDBOOK ||
        isPurePlaceholderAnchorType(message.type) ||
        message.isEnabled === false
      )
        return;
      try {
        let template = getMessageText(materializePresetMessage(message));
        if (isTemplateAnchorType(message.type) && !template) {
          template = getAnchorDef(message.type)?.defaultTemplate || "";
        }
        if (
          !template &&
          (!message.presetAttachments || message.presetAttachments.length === 0)
        )
          return;

        const resolvedAttachments = (message.presetAttachments ?? []).flatMap(
          (reference) => {
            const resolved = resolveEditorPresetAsset(
              reference,
              viewer.value,
              libraries.value,
              agent.value ?? {}
            );
            return resolved ? [resolved] : [];
          }
        );
        const attachmentIds = JSON.stringify(
          resolvedAttachments.map(({ owner, asset }) => [
            owner.id,
            asset.entryId,
            asset.type,
          ])
        );
        const contextKey = `${effectiveUserProfile.value?.id || "default"}:${agentName.value}`;
        const rawHashKey = `v5:${tokenizerName}:${template || ""}:${contextKey}:${attachmentIds}`;
        const contentHash = `v5:${tokenizerName}:${await calculateShortHash(rawHashKey)}`;

        if (
          message.metadata?.lastCalcHash === contentHash &&
          message.metadata?.contentTokens !== undefined
        ) {
          newTokens.set(message.id, message.metadata.contentTokens);
          return;
        }

        // 计算文本 token
        let textTokenCount = 0;
        if (template) {
          const processed = await macroProcessor.process(template, baseContext);
          const result = await tokenCalculatorEngine.calculateTokens(
            processed.output,
            modelId.value
          );
          textTokenCount = result.count;
        }

        // 估算预设附件 token
        let attachmentTokenCount = 0;
        for (const { asset: agentAsset } of resolvedAttachments) {
          if (agentAsset.type === "image") {
            if (visionTokenCost) {
              // 图片没有精确尺寸信息，使用默认估算
              attachmentTokenCount +=
                tokenCalculatorEngine.calculateImageTokens(
                  1024,
                  1024,
                  visionTokenCost
                );
            } else {
              attachmentTokenCount += 1000; // 无视觉能力时的粗略估算
            }
          } else if (agentAsset.type === "audio") {
            // 音频默认按 30 秒估算
            attachmentTokenCount +=
              tokenCalculatorEngine.calculateAudioTokens(30);
          } else if (agentAsset.type === "video") {
            // 视频默认按 30 秒估算
            attachmentTokenCount +=
              tokenCalculatorEngine.calculateVideoTokens(30);
          } else {
            // 文档等其他类型
            attachmentTokenCount += 500;
          }
        }

        const totalTokenCount = textTokenCount + attachmentTokenCount;
        newTokens.set(message.id, totalTokenCount);

        if (!onSyncNeeded) return;
        if (!message.metadata) message.metadata = {};
        if (
          message.metadata.contentTokens !== totalTokenCount ||
          message.metadata.lastCalcHash !== contentHash
        ) {
          message.metadata.contentTokens = totalTokenCount;
          message.metadata.lastCalcHash = contentHash;
          hasChanges = true;
        }
      } catch (error) {
        logger.error(
          `Failed to calculate tokens for message ${message.id}`,
          error as Error
        );
      }
    });

    await runWithConcurrency(tasks, 10);
    messageTokens.value = newTokens;
    isCalculatingTokens.value = false;

    if (hasChanges) onSyncNeeded?.();
  };

  const debouncedCalculateTokens = useDebounceFn(calculateAllTokens, 300);

  const totalTokens = computed(() => {
    let total = 0;
    for (const count of messageTokens.value.values()) total += count;
    return total;
  });

  watch(
    () =>
      [
        localMessages.value,
        modelId.value,
        effectiveUserProfile.value,
        attachmentSignatures.value,
      ] as const,
    () => {
      if (modelId.value) debouncedCalculateTokens();
    },
    { deep: true, immediate: true }
  );

  return { messageTokens, isCalculatingTokens, totalTokens };
}
