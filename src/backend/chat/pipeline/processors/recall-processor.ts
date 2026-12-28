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
import type { MessageTextEdit } from "../../../../shared/chat/content";
import type {
  RecallRetrievalRequest,
  RecallRetrievalResponse,
} from "../../../../shared/recall/types/retrieval";
import {
  buildRecallBindingPlaceholder,
  parseRecallPlaceholder,
  RecallPlaceholderError,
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

type LocatedRecallPlaceholder = {
  placeholder: RecallPlaceholder;
  message: ProcessableMessage;
} & ({ automatic?: false; start: number } | { automatic: true });

interface AutomaticRecallBlock {
  destination: ProcessableMessage;
  standalone: ProcessableMessage;
  wrap: boolean;
  contents: string[];
}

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

  function placeAutoMessage(
    messages: ProcessableMessage[],
    candidate: ProcessableMessage,
    position: "context_head" | "before_last_user",
    lastUserIndex: number
  ): ProcessableMessage {
    const canAppend = (message: ProcessableMessage) =>
      message.role === "system" &&
      message.sourceType !== "session_history" &&
      !message._preserveMessageBoundary;
    if (position === "before_last_user") {
      const previous =
        lastUserIndex > 0 ? messages[lastUserIndex - 1] : undefined;
      if (previous && canAppend(previous)) return previous;
      messages.splice(Math.max(0, lastUserIndex), 0, candidate);
      return candidate;
    }

    // A trailing system preset (e.g. VCP memory or a clock) belongs to the tail.
    let system: ProcessableMessage | undefined;
    for (const message of messages) {
      if (message.sourceType === "session_history") break;
      if (canAppend(message)) system = message;
    }
    if (system) return system;
    messages.unshift(candidate);
    return candidate;
  }

  function appendAutoContent(message: ProcessableMessage, content: string) {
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
        {
          start: end,
          end: body.length,
          text: end ? "\n\n" + content : content,
        },
      ]);
    }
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
    context: PipelineContext
  ): LocatedRecallPlaceholder[] {
    const placeholders: LocatedRecallPlaceholder[] = [];
    for (const token of scanRetrievalEnvelopes(
      context.messages.map((message) => ({
        sourceType: message.sourceType,
        content: requestBody(message.content),
      })),
      "recall"
    )) {
      try {
        placeholders.push({
          placeholder: parseRecallPlaceholder(token.raw, token.messageIndex),
          message: context.messages[token.messageIndex],
          start: token.start,
        });
      } catch (error) {
        if (!(error instanceof RecallPlaceholderError)) throw error;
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
      const placeholders = collectRecallPlaceholders(context);
      // Offsets refer to the original preset. Retrieved examples are literal data.
      const edits = new Map<ProcessableMessage, MessageTextEdit[]>();
      const replace = (location: LocatedRecallPlaceholder, text: string) => {
        if (location.automatic) return;
        const { message, start, placeholder } = location;
        const changes = edits.get(message) ?? [];
        changes.push({ start, end: start + placeholder.raw.length, text });
        edits.set(message, changes);
      };
      const explicitHosts = new Set(placeholders.map(({ message }) => message));
      const removeEmptyHosts = () => {
        if (!explicitHosts.size) return;
        context.messages = context.messages.filter(
          (message) =>
            !explicitHosts.has(message) ||
            message._attachments?.length ||
            requestBody(message.content).trim() ||
            (Array.isArray(message.content) &&
              message.content.some((part) => part.type !== "text"))
        );
      };
      if (!config?.enabled) {
        for (const location of placeholders) replace(location, "");
        for (const [message, changes] of edits)
          editRequestMessage(message, changes);
        removeEmptyHosts();
        return;
      }
      ensureRuntimeInstructions(context);
      const cache = forContext?.(context);
      const { userIndex } = memoryTurnBoundary(
        context.messages,
        cache?.turnUserId
      );
      const user = context.messages[userIndex];
      let query: ReturnType<typeof turnQuery> | undefined;
      let automaticBlock: AutomaticRecallBlock | undefined;
      const enabledBindings = config.bindings.filter(
        (binding) => binding.enabled
      );
      if (!placeholders.some(({ placeholder }) => !placeholder.collection)) {
        const referenced = new Set(
          placeholders.map(({ placeholder }) => placeholder.collection)
        );
        for (const id of context.sharedData.get("pausedRecallCollections") ??
          [])
          referenced.add(id);
        const generated = enabledBindings
          .filter((binding) => !referenced.has(binding.recallId))
          .map((binding) => buildRecallBindingPlaceholder(binding))
          .filter(
            (placeholder): placeholder is RecallPlaceholder =>
              placeholder !== undefined
          );
        if (generated.length) {
          const wrap = Boolean(
            context.agentConfig.parameters?.contextCacheOptimization?.enabled &&
            userIndex >= 0
          );
          const candidate: ProcessableMessage = {
            role: "user",
            content: "",
            sourceType: "depth_injection",
          };
          let destination: ProcessableMessage;
          if (wrap) {
            Object.assign(candidate, {
              sourceType: "anchor_injection",
              sourceId: "recall:auto",
              _name: "自动召回",
              _snapshotIdentity: { type: "recall", id: "recall:auto" },
              _originalContent: generated.map(({ raw }) => raw).join("\n"),
              _summaryTransient: true,
            } satisfies Partial<ProcessableMessage>);
            context.messages.splice(userIndex, 0, candidate);
            destination = candidate;
          } else {
            destination = placeAutoMessage(
              context.messages,
              candidate,
              config.autoInjectPosition ?? "context_head",
              userIndex
            );
          }
          automaticBlock = {
            destination,
            standalone: candidate,
            wrap,
            contents: [],
          };
          const automatic = generated.map((placeholder) => ({
            placeholder,
            message: destination,
            automatic: true as const,
          }));
          const position = context.messages.indexOf(destination);
          const next = placeholders.findIndex(
            ({ message }) => context.messages.indexOf(message) > position
          );
          placeholders.splice(
            next === -1 ? placeholders.length : next,
            0,
            ...automatic
          );
        }
      }
      const results = new Map<string, RecallRetrievalResponse>();
      const bindingKey = JSON.stringify([enabledBindings, settings]);
      for (const location of placeholders) {
        const { placeholder, message, automatic } = location;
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
              placeholder.when === "gate"
                ? placeholder.gateTags
                : placeholder.when === "turn"
                  ? [String(placeholder.everyTurns)]
                  : placeholder.when === "static"
                    ? placeholder.entries
                    : undefined,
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
        const content = response.activated ? response.content : "";
        if (content)
          message._recallLength = (message._recallLength ?? 0) + content.length;
        if (context.traceProcessor) {
          (message._snapshotFragments ??= []).push({
            sourceType: "recall",
            sourceId:
              automatic && !automaticBlock?.wrap
                ? "recall:auto"
                : placeholder.collection,
            collection: placeholder.collection,
            placeholder: placeholder.raw,
            content,
          });
        }
        if (automatic) {
          if (content.trim()) automaticBlock?.contents.push(content);
        } else {
          replace(location, content);
        }
      }
      for (const [message, changes] of edits)
        editRequestMessage(message, changes);
      if (results.size) cache?.remember(results);
      if (automaticBlock) {
        const { destination, standalone, wrap, contents } = automaticBlock;
        const content = contents.join("\n");
        if (destination !== standalone) {
          if (content) appendAutoContent(destination, content);
        } else if (content) {
          destination.content = wrap ? wrapRuntimeContext(content) : content;
        } else {
          context.messages.splice(context.messages.indexOf(destination), 1);
        }
      }
      removeEmptyHosts();
    }
  }

  const recallProcessor = new RecallProcessor();
  return { RecallProcessor, recallProcessor };
}
