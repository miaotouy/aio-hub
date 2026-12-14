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

import {
  editRequestMessage,
  requestBody,
  joinedRequestContent,
} from "../../../../shared/chat/request-content";
import { BUILTIN_CONTEXT_PROCESSORS } from "../../../../shared/chat/pipeline/processor-catalogue";
import type {
  ContextProcessor,
  PipelineContext,
} from "../../../../shared/chat/pipeline/types";
import type { ProcessableMessage } from "../../../../shared/chat/context";
import type { RecallRetrievalRequest } from "../../../../shared/recall/types/retrieval";
import {
  parseRecallPlaceholder,
  RecallPlaceholderError,
  serializeRecallPlaceholder,
  type RecallPlaceholder,
} from "../../../../shared/chat/retrieval/recall-placeholder";
import { scanRetrievalEnvelopes } from "../../../../shared/chat/retrieval/retrieval-envelope";

import {
  ensureRuntimeInstructions,
  insertRuntimeContext,
  wrapRuntimeContext,
} from "../../context-utils/runtime-context";

import { runContextOperation } from "../runContextOperation";
import type { RecallProcessorPorts } from "../service-ports";

/** Original processor with execution-owned host services. */
export function createRecallProcessors({
  resolvePlaceholderRetrieval,
}: RecallProcessorPorts) {
  const LEGACY_RECALL_ENVELOPE = /【kb(?:::[^【】]*)?】/g;

  function isLegacyRecallEnvelope(raw: string): boolean {
    return raw.startsWith("【kb");
  }

  function insertAutoPlaceholders(
    messages: ProcessableMessage[],
    raws: string[],
    position: "context_head" | "before_last_user"
  ) {
    const content = raws.join("\n");
    const appendToSystem = (message: ProcessableMessage) => {
      const body = requestBody(message.content);
      const end = body.trimEnd().length;
      if (
        Array.isArray(message.content) &&
        !message.content.some((part) => part.type === "text")
      ) {
        message.content = joinedRequestContent(
          [message.content, content],
          "\n\n"
        );
      } else {
        editRequestMessage(message, [
          { start: end, end: body.length, text: "\n\n" + content },
        ]);
      }
    };
    if (position === "before_last_user") {
      // Request-only reference data after history is not the user's turn.
      const lastUserIndex = messages
        .map((message) => !message._summaryTransient && message.role)
        .lastIndexOf("user");
      const previous =
        lastUserIndex > 0 ? messages[lastUserIndex - 1] : undefined;
      if (previous?.role === "system") {
        appendToSystem(previous);
        return;
      }
      messages.splice(Math.max(0, lastUserIndex), 0, {
        role: "user",
        content,
        sourceType: "depth_injection",
      });
      return;
    }

    const lastSystemIndex = messages
      .map((message) => message.role)
      .lastIndexOf("system");
    const system = lastSystemIndex >= 0 ? messages[lastSystemIndex] : undefined;
    if (system) {
      appendToSystem(system);
      return;
    }
    messages.unshift({ role: "user", content, sourceType: "depth_injection" });
  }

  function extractQuery(
    messages: ProcessableMessage[],
    useHistoryRole: boolean
  ) {
    const history = messages.filter(
      (message) => message.sourceType === "session_history"
    );
    const userIndex = history
      .map(
        (message) =>
          (useHistoryRole ? message._historyRole : undefined) ?? message.role
      )
      .lastIndexOf("user");
    if (userIndex < 0) return { userText: "", aiText: "" };
    const userText = requestBody(history[userIndex].content).trim();
    let aiText = "";
    for (let index = userIndex - 1; index >= 0; index--) {
      const message = history[index];
      if (message.role !== "assistant") {
        continue;
      }
      aiText = requestBody(message.content).trim();
      if (aiText) break;
    }
    return { userText, aiText };
  }

  function collectRecallPlaceholders(
    context: PipelineContext,
    reportErrors: boolean
  ): RecallPlaceholder[] {
    const placeholders: RecallPlaceholder[] = [];
    for (const token of scanRetrievalEnvelopes(
      context.messages.map((message) => ({
        sourceType: message.sourceType,
        content: requestBody(message.content),
      })),
      "recall"
    )) {
      try {
        placeholders.push(
          parseRecallPlaceholder(token.raw, token.messageIndex)
        );
      } catch (error) {
        if (!(error instanceof RecallPlaceholderError)) throw error;
        if (!reportErrors) continue;
        context.logs.push({
          processorId: "primary:recall-processor",
          level: "warn",
          message: error.message,
          details: {
            messageIndex: error.messageIndex,
            raw: error.raw,
            key: error.key,
          },
        });
      }
    }
    return placeholders;
  }

  class RecallProcessor implements ContextProcessor {
    id = BUILTIN_CONTEXT_PROCESSORS.recallProcessor.id;
    name = BUILTIN_CONTEXT_PROCESSORS.recallProcessor.name;
    description = BUILTIN_CONTEXT_PROCESSORS.recallProcessor.description;
    priority = BUILTIN_CONTEXT_PROCESSORS.recallProcessor.priority;

    async execute(context: PipelineContext): Promise<void> {
      const config = context.agentConfig.recallConfig;
      const settings = context.agentConfig.recallSettings;
      context.messages.forEach((message, messageIndex) => {
        if (message.sourceType === "session_history") return;
        const candidates = requestBody(message.content).match(
          LEGACY_RECALL_ENVELOPE
        );
        for (const raw of candidates?.filter(isLegacyRecallEnvelope) ?? []) {
          context.logs.push({
            processorId: this.id,
            level: "warn",
            message: "检测到已废弃的知识库占位符，未执行检索",
            details: {
              messageIndex,
              raw,
              replacement: "【recall::collection=<collection-id>】",
            },
          });
        }
      });
      if (!config?.enabled) return;
      ensureRuntimeInstructions(context);
      let autoMessage: ProcessableMessage | undefined;
      const autoRaws = new Set<string>();
      let placeholders = collectRecallPlaceholders(context, true);
      const enabledBindings = config.bindings.filter(
        (binding) => binding.enabled
      );
      if (
        config.autoInjectIfMacroMissing &&
        !placeholders.some((item) => !item.collection)
      ) {
        const referenced = new Set(
          placeholders.map((item) => item.collection).filter(Boolean)
        );
        const generated = enabledBindings.filter(
          (binding) => !referenced.has(binding.recallId)
        );
        if (generated.length) {
          const raw = generated.map((binding) =>
            serializeRecallPlaceholder({
              collection: binding.recallId,
              preset: binding.presetId,
              profile: binding.profile,
              limit: binding.limit,
              minScore: binding.minScore,
              when: binding.when,
              gateTags:
                binding.when === "gate" ? binding.whenParams : undefined,
              everyTurns:
                binding.when === "turn"
                  ? Number(binding.whenParams?.[0])
                  : undefined,
              entries:
                binding.when === "static" ? binding.whenParams : undefined,
            })
          );
          raw.forEach((item) => autoRaws.add(item));
          const candidate: ProcessableMessage = {
            role: "user",
            content: raw.join("\n"),
            sourceType: "anchor_injection",
            sourceId: "recall:auto",
            _name: "自动召回",
            _snapshotIdentity: { type: "recall", id: "recall:auto" },
            _originalContent: raw.join("\n"),
          };
          if (insertRuntimeContext(context, candidate)) {
            autoMessage = candidate;
          } else {
            insertAutoPlaceholders(
              context.messages,
              raw,
              config.autoInjectPosition ?? "context_head"
            );
          }
          placeholders = collectRecallPlaceholders(context, false);
        }
      }
      const useHistoryRole =
        !!context.agentConfig.parameters?.contextCacheOptimization?.enabled;
      const { userText, aiText } = extractQuery(
        context.messages,
        useHistoryRole
      );
      const sessionHistory = context.messages.filter(
        (message) => message.sourceType === "session_history"
      );
      const recentMessageTexts = sessionHistory
        .map((message) => requestBody(message.content))
        .filter(Boolean);
      const turnCount = sessionHistory.filter(
        (message) =>
          ((useHistoryRole ? message._historyRole : undefined) ??
            message.role) === "user"
      ).length;
      for (const placeholder of placeholders) {
        if (
          placeholder.collection &&
          !enabledBindings.some(
            (binding) => binding.recallId === placeholder.collection
          )
        ) {
          context.logs.push({
            processorId: this.id,
            level: "warn",
            message: "Recall 占位符引用未授权集合",
            details: {
              collection: placeholder.collection,
              raw: placeholder.raw,
            },
          });
          continue;
        }
        const request: RecallRetrievalRequest = {
          recallId: placeholder.collection,
          limit: placeholder.limit,
          minScore: placeholder.minScore,
          mode: placeholder.when ?? "always",
          modeParams:
            placeholder.gateTags ??
            (placeholder.everyTurns
              ? [String(placeholder.everyTurns)]
              : placeholder.entries),
          presetId:
            placeholder.preset ??
            (placeholder.profile === "semantic" ||
            placeholder.profile === "associative"
              ? "comprehensive"
              : undefined) ??
            settings?.defaultPresetId ??
            "comprehensive",
          profile: placeholder.profile,
          userText,
          aiText,
          turnCount,
          recentMessageTexts,
          settings: {
            defaultProfile: settings?.defaultProfile ?? "semantic",
            defaultPresetId: settings?.defaultPresetId ?? "comprehensive",
            defaultLimit: settings?.defaultLimit,
            defaultMinScore: settings?.defaultMinScore,
            maxRecallChars: settings?.maxRecallChars,
            enableCache: settings?.enableCache,
            gateScanDepth: settings?.gateScanDepth,
            resultTemplate: settings?.resultTemplate,
            emptyText: settings?.emptyText,
          },
          enabledBindings: enabledBindings.map((binding) => ({
            recallId: binding.recallId,
            recallName: binding.recallName,
          })),
        };
        const response = await runContextOperation(context, () =>
          resolvePlaceholderRetrieval(request)
        );
        const message = context.messages[placeholder.messageIndex];
        if (message) {
          const start = requestBody(message.content).indexOf(placeholder.raw);
          if (start < 0) continue;
          if (context.traceProcessor) {
            (message._snapshotFragments ??= []).push({
              sourceType: "recall",
              sourceId:
                autoRaws.has(placeholder.raw) && message !== autoMessage
                  ? "recall:auto"
                  : placeholder.collection,
              collection: placeholder.collection,
              placeholder: placeholder.raw,
              content: response.activated ? response.content : "",
            });
          }
          editRequestMessage(message, [
            {
              start,
              end: start + placeholder.raw.length,
              text: response.activated ? response.content : "",
            },
          ]);
        }
      }
      if (autoMessage && typeof autoMessage.content === "string") {
        if (autoMessage.content.trim()) {
          autoMessage.content = wrapRuntimeContext(autoMessage.content);
        } else {
          context.messages.splice(context.messages.indexOf(autoMessage), 1);
        }
      }
    }
  }

  const recallProcessor = new RecallProcessor();
  return { RecallProcessor, recallProcessor };
}
