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
import type {
  RecallRetrievalRequest,
  RecallRetrievalResponse,
} from "../../../../shared/recall/types/retrieval";
import {
  parseRecallPlaceholder,
  RecallPlaceholderError,
  serializeRecallPlaceholder,
  type RecallPlaceholder,
} from "../../../../shared/chat/retrieval/recall-placeholder";
import { scanRetrievalEnvelopes } from "../../../../shared/chat/retrieval/retrieval-envelope";

import {
  ensureRuntimeInstructions,
  wrapRuntimeContext,
} from "../../context-utils/runtime-context";

import {
  isMemoryInput,
  memoryTurnBoundary,
} from "../../context-utils/memory-turn";
import { runContextOperation } from "../runContextOperation";
import type { RecallProcessorPorts } from "../service-ports";

/** Original processor with execution-owned host services. */
export function createRecallProcessors({
  resolvePlaceholderRetrieval,
  contextCache,
}: RecallProcessorPorts) {
  const forContext = contextCache?.createScope();
  const LEGACY_RECALL_ENVELOPE = /【kb(?:::[^【】]*)?】/g;

  function isLegacyRecallEnvelope(raw: string): boolean {
    return raw.startsWith("【kb");
  }

  function insertAutoPlaceholders(
    messages: ProcessableMessage[],
    raws: string[],
    position: "context_head" | "before_last_user",
    lastUserIndex: number
  ) {
    const content = raws.join("\n");
    const canAppend = (message: ProcessableMessage) =>
      message.role === "system" &&
      message.sourceType !== "session_history" &&
      !message._preserveMessageBoundary;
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
      const previous =
        lastUserIndex > 0 ? messages[lastUserIndex - 1] : undefined;
      if (previous && canAppend(previous)) {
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

    // A trailing system preset (e.g. VCP memory or a clock) belongs to the tail.
    let system: ProcessableMessage | undefined;
    for (const message of messages) {
      if (message.sourceType === "session_history") break;
      if (canAppend(message)) system = message;
    }
    if (system) {
      appendToSystem(system);
      return;
    }
    messages.unshift({ role: "user", content, sourceType: "depth_injection" });
  }

  function turnQuery(messages: ProcessableMessage[], userIndex: number) {
    // Gate scans, turn counts and the embedding query use the same history cutoff.
    const history = messages
      .slice(0, userIndex + 1)
      .filter((message) => message.sourceType === "session_history");
    const userText =
      userIndex < 0 ? "" : requestBody(messages[userIndex].content).trim();
    let aiText = "";
    for (let i = history.length - 2; i >= 0; i--) {
      if ((history[i]._historyRole ?? history[i].role) !== "assistant")
        continue;
      aiText = requestBody(history[i].content).trim();
      if (aiText) break;
    }
    return {
      userText,
      aiText,
      recentMessageTexts: history
        .map((m) => requestBody(m.content))
        .filter(Boolean),
      turnCount: history.filter(isMemoryInput).length,
    };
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
      const cache = forContext?.(context);
      const { userIndex } = memoryTurnBoundary(
        context.messages,
        cache?.turnUserId
      );
      const user = context.messages[userIndex];
      let query: ReturnType<typeof turnQuery> | undefined;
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
          if (
            context.agentConfig.parameters?.contextCacheOptimization?.enabled &&
            userIndex >= 0
          ) {
            candidate._summaryTransient = true;
            context.messages.splice(userIndex, 0, candidate);
            autoMessage = candidate;
          } else {
            insertAutoPlaceholders(
              context.messages,
              raw,
              config.autoInjectPosition ?? "context_head",
              userIndex
            );
          }
          placeholders = collectRecallPlaceholders(context, false);
        }
      }
      const results = new Map<string, RecallRetrievalResponse>();
      const bindingKey = JSON.stringify([enabledBindings, settings]);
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
        // Recheck access above on every hit. Cache the expansion, not its template or position.
        const key = bindingKey + placeholder.raw;
        let response = results.get(key) ?? cache?.previous?.get(key);
        if (!response) {
          // Automatic placement may have shifted the original question.
          query ??= turnQuery(
            context.messages,
            user ? context.messages.indexOf(user) : -1
          );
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
            ...query,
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
          response = await runContextOperation(context, () =>
            resolvePlaceholderRetrieval(request)
          );
        }
        results.set(key, response);
        const message = context.messages[placeholder.messageIndex];
        if (message) {
          const start = requestBody(message.content).indexOf(placeholder.raw);
          if (start < 0) continue;
          if (response.activated && response.content)
            message._recallLength =
              (message._recallLength ?? 0) + response.content.length;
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
      if (results.size) cache?.remember(results);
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
