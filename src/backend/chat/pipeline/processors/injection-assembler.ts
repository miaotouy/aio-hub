import { getAgentPresetSource } from "../../../../shared/agents/module-contributions";
import { presetSourceTemplateError } from "../../../../shared/chat/anchors";
import { chatRuntimeTools } from "../../../../shared/tool-calling/chat-runtime";
import {
  matchesPresetToolCondition,
  presetToolConditions,
  suppressedToolMacros,
  type PresetConditionSkip,
} from "../../../../shared/chat/tool-delivery";
import {
  getMessageText,
  textMessageParts,
} from "../../../../shared/chat/content";
import { BUILTIN_CONTEXT_PROCESSORS } from "../../../../shared/chat/pipeline/processor-catalogue";
import {
  assembleHistoryInjections,
  isDynamicMessageAnchor,
  normalizePresetGroupState,
} from "@aiohub/agent-preset-core";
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

import type {
  ContextProcessor,
  PipelineContext,
} from "../../../../shared/chat/pipeline/types";
import { createModelMatchResolver } from "../../../../shared/chat/pipeline/model-match";
import type { ProcessableMessage } from "../../../../shared/chat/context";
import type { LlmModelInfo, LlmProfile } from "../../../../types/llm-profiles";
import { ANCHOR_IDS } from "../../../../shared/chat/context";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import type { ChatAgent } from "../../../../shared/agents/types";
import type { InjectionMessage } from "../../../../shared/chat/context";
import type { ContextAnchorDefinition as AnchorDefinition } from "../../../../shared/chat/anchors";
import {
  hasToolInstructions,
  isChatHistoryDisabled,
  isPresetSourceAnchor,
  ownsPresetSource,
  PRESET_SOURCE_ANCHORS,
  toolContextSlots,
  worldbookEntriesSlot,
} from "../../../../shared/chat/anchors";
import {
  STWorldbookPosition,
  type MatchedWorldbookEntry,
} from "../../../../shared/worldbook/types";
import { worldbookEntryMessage } from "./worldbook-processor";

import {
  getRuntimePlacement,
  ensureRuntimeInstructions,
  insertRuntimeContext,
  wrapRuntimeContext,
} from "../../context-utils/runtime-context";

import { runContextOperation } from "../runContextOperation";
import type { InjectionAssemblerPorts } from "../service-ports";
import { recordPresetToolWarnings } from "../preset-tool-warnings";

function historyWithoutPastTurns(
  context: PipelineContext
): ProcessableMessage[] {
  const { messages, sharedData } = context;
  const requiredIds = sharedData.get("requestBudget")?.requiredHistoryIds as
    ReadonlySet<string> | undefined;
  const isRequired = (message: ProcessableMessage): boolean =>
    (typeof message.sourceId === "string" &&
      requiredIds?.has(message.sourceId) === true) ||
    !!message._mergedSources?.some(isRequired);

  let turnStart = messages.length;
  if (!requiredIds) {
    // In previews the pending input, if present, is the final User message.
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (
        message.sourceType === "session_history" &&
        (message._historyRole ?? message.role) === "user"
      ) {
        turnStart = i;
        break;
      }
    }
  }

  return messages.filter(
    (message, index) =>
      message.sourceType !== "session_history" ||
      (requiredIds ? isRequired(message) : index >= turnStart)
  );
}

/** Original processor with execution-owned host services. */
export function createInjectionAssembler({
  logger,
  createMacroProcessor,
  buildMacroContext,
  processMacros,
  freezeDatetimeDisplay,
  resolvePresetAttachments,
  getKnownToolMethods,
  sources = [],
}: InjectionAssemblerPorts) {
  const isModelMatchSatisfied = createModelMatchResolver({ logger });
  const toolMacrosForCleanup =
    /\{\{\s*(?:tools|tool_prompt|tool_usage|tool_context|skill_list)\s*(?:\}\}|::)/i;
  /**
   * 消息分类结果
   */
  interface ClassifiedMessages {
    /** 骨架消息：无注入策略，按数组顺序排列 */
    skeleton: ChatMessageNode[];
    /** 深度注入消息：有 depth 字段 */
    depthInjections: InjectionMessage[];
    /** 锚点注入消息：有 anchorTarget 字段 */
    anchorInjections: InjectionMessage[];
  }

  function presetDelivery(message: ChatMessageNode) {
    const source = getAgentPresetSource(message.type);
    const scoped =
      message.role === "system" &&
      (message.turnScopedSystem ?? source?.turnScopedSystem) === true;
    return {
      _preserveMessageBoundary:
        scoped ||
        message.roleSwitchMatch?.enabled ||
        source?.preserveMessageBoundary,
      ...(scoped && { _turnScopedSystem: true }),
    };
  }

  /** 对预设消息进行分类，优先级：depth > anchorTarget > 无策略。 */
  const classifyPresetMessages = (
    presetMessages: ChatMessageNode[]
  ): ClassifiedMessages => {
    const skeleton: ChatMessageNode[] = [];
    const depthInjections: InjectionMessage[] = [];
    const anchorInjections: InjectionMessage[] = [];

    for (const msg of presetMessages) {
      const strategy = msg.injectionStrategy;

      if (!strategy) {
        skeleton.push(msg);
        continue;
      }

      // 优先根据 type 字段判断
      if (strategy.type) {
        switch (strategy.type) {
          case "depth":
          case "advanced_depth":
            depthInjections.push({
              message: msg,
              strategy: { ...strategy, order: strategy.order ?? 100 },
            });
            break;
          case "anchor":
            anchorInjections.push({
              message: msg,
              strategy: { ...strategy, order: strategy.order ?? 100 },
            });
            break;
          case "default":
          default:
            skeleton.push(msg);
            break;
        }
      } else {
        // 兼容旧数据：根据字段存在性推断
        if (strategy.depth !== undefined || strategy.depthConfig) {
          depthInjections.push({
            message: msg,
            strategy: { ...strategy, order: strategy.order ?? 100 },
          });
        } else if (strategy.anchorTarget) {
          anchorInjections.push({
            message: msg,
            strategy: { ...strategy, order: strategy.order ?? 100 },
          });
        } else {
          skeleton.push(msg);
        }
      }
    }

    logger.debug("📋 预设消息分类完成", {
      skeletonCount: skeleton.length,
      depthInjectionsCount: depthInjections.length,
      anchorInjectionsCount: anchorInjections.length,
    });

    return { skeleton, depthInjections, anchorInjections };
  };

  /**
   * 按 order 排序注入消息
   * order 值越大越靠近新消息（对话末尾）
   */
  const sortByOrder = (injections: InjectionMessage[]): InjectionMessage[] => {
    return [...injections].sort(
      (a, b) => (a.strategy.order ?? 100) - (b.strategy.order ?? 100)
    );
  };

  const materializeInjection = (
    injection: InjectionMessage,
    sourceType: "depth_injection" | "anchor_injection",
    processedContents: Map<string, string>,
    presetMessages: ChatMessageNode[],
    agent: ChatAgent
  ): ProcessableMessage => {
    // 解析预设附件引用
    const resolved = resolvePresetAttachments(
      injection.message.presetAttachments,
      agent
    );
    return {
      role: injection.message.role,
      content:
        processedContents.get(injection.message.id) ??
        getMessageText(injection.message),
      sourceType,
      sourceId: injection.message.id,
      ...presetDelivery(injection.message),
      presetContributingParts: injection.message.presetContributingParts,
      sourceIndex: presetMessages.indexOf(injection.message),
      _attachments: resolved.length > 0 ? resolved : undefined,
      _originalContent: processedContents.has(injection.message.id)
        ? getMessageText(injection.message)
        : undefined,
      _timestamp: injection.message.timestamp
        ? new Date(injection.message.timestamp).getTime()
        : undefined,
      _userName: injection.message.metadata?.userProfileName,
      _userDisplayName:
        injection.message.metadata?.userProfileDisplayName ||
        injection.message.metadata?.userProfileName,
      _userIcon: injection.message.metadata?.userProfileIcon,
      _name: injection.message.name,
    };
  };

  /**
   * 获取锚点注入消息（按锚点和位置分组）
   */
  const getAnchorInjectionGroups = (
    anchorInjections: InjectionMessage[]
  ): Map<string, { before: InjectionMessage[]; after: InjectionMessage[] }> => {
    const groups = new Map<
      string,
      { before: InjectionMessage[]; after: InjectionMessage[] }
    >();

    for (const injection of anchorInjections) {
      const target = injection.strategy.anchorTarget!;
      const position = injection.strategy.anchorPosition ?? "after";

      if (!groups.has(target)) {
        groups.set(target, { before: [], after: [] });
      }

      const group = groups.get(target)!;
      if (position === "before") {
        group.before.push(injection);
      } else {
        group.after.push(injection);
      }
    }

    return groups;
  };

  /**
   * 对锚点注入消息进行排序（在添加到 groups 之前调用）
   */
  const getSortedAnchorInjections = (
    anchorInjections: InjectionMessage[]
  ): InjectionMessage[] => {
    return sortByOrder(anchorInjections);
  };

  const injectionAssembler: ContextProcessor = {
    ...BUILTIN_CONTEXT_PROCESSORS.injectionAssembler,
    execute: async (context: PipelineContext) => {
      const { agentConfig, userProfile, timestamp } = context;
      const allPresetMessages = normalizePresetGroupState(
        agentConfig.presetMessages || [],
        agentConfig.presetGroups || []
      );
      const historyDisabled =
        context.purpose !== "compression" &&
        isChatHistoryDisabled(agentConfig.presetMessages);
      if (historyDisabled) context.messages = historyWithoutPastTurns(context);
      const history = context.messages;
      const modelId = agentConfig.modelId;
      const runtimePlacement = getRuntimePlacement(context);
      const worldbookEntries = ownsPresetSource(
        agentConfig,
        PRESET_SOURCE_ANCHORS.WORLDBOOK
      )
        ? ((context.sharedData.get("activatedWorldbookEntries") ??
            []) as MatchedWorldbookEntry[])
        : [];
      const worldbookAtAnchor = worldbookEntries
        .filter(
          ({ raw }) =>
            raw.position !== STWorldbookPosition.Depth &&
            raw.position !== STWorldbookPosition.Outlet &&
            raw.content.trim()
        )
        .sort((a, b) => a.raw.order - b.raw.order)
        .map(worldbookEntryMessage);
      const worldbookInHistory = worldbookEntries
        .filter(
          ({ raw }) =>
            !historyDisabled &&
            raw.position === STWorldbookPosition.Depth &&
            raw.content.trim()
        )
        .map((item) => ({
          message: {
            id: "worldbook:" + item.worldbookName + ":" + item.raw.uid,
          },
          strategy: {
            type: "depth" as const,
            depth: item.raw.depth ?? 0,
            order: item.raw.order,
          },
          worldbook: item,
        }));

      // 准备模型和渠道信息
      const modelInfo = context.sharedData.get("model") as
        LlmModelInfo | undefined;
      const profileInfo = context.sharedData.get("profile") as
        LlmProfile | undefined;

      const matchContext = {
        modelId,
        modelName: modelInfo?.name,
        profileName: profileInfo?.name,
      };
      // 根据模型匹配规则等动态调整预设消息的启用状态
      const conditionSkips: PresetConditionSkip[] = [];
      const seenSources = new Set<string>();
      const presetMessages = allPresetMessages.map((msg, index) => {
        if (isPresetSourceAnchor(msg.type)) {
          if (seenSources.has(msg.type)) return { ...msg, isEnabled: false };
          seenSources.add(msg.type);
        }
        // 如果消息本身已被禁用，则直接返回
        if (msg.isEnabled === false) {
          return msg;
        }

        // 检查模型/渠道匹配规则
        if (msg.modelMatch?.enabled) {
          const isMatch = isModelMatchSatisfied(msg.modelMatch, matchContext);

          // 如果不匹配，则返回一个被禁用的副本，而不是过滤掉它
          if (!isMatch) {
            return { ...msg, isEnabled: false };
          }
        }

        if (
          msg.toolCondition &&
          !matchesPresetToolCondition(msg.toolCondition, context.toolDelivery)
        ) {
          conditionSkips.push({
            id: msg.id,
            name: msg.name,
            index,
            condition: msg.toolCondition,
          });
          return { ...msg, isEnabled: false };
        }

        // Compile before tool-macro detection, macro expansion and attachment resolution.
        let materialized = materializePresetMessage(msg);
        const source = getAgentPresetSource(msg.type);
        const rule = msg.roleSwitchMatch;
        if (
          rule?.enabled &&
          (rule.patterns?.length || rule.profilePatterns?.length) &&
          (msg.role === "system" || msg.role === "user") &&
          (!msg.type ||
            msg.type === "message" ||
            (source?.supportedRoles.includes("system") &&
              source.supportedRoles.includes("user"))) &&
          isModelMatchSatisfied(rule, matchContext)
        ) {
          const role = msg.role === "system" ? "user" : "system";
          materialized = { ...materialized, role };
          if (source?.templateForRole)
            materialized.content = textMessageParts(
              source.templateForRole(getMessageText(materialized), role)
            );
        }
        if (isPresetSourceAnchor(msg.type) && msg.type.includes(":")) {
          const generator = sources.find((source) => source.id === msg.type);
          const error = presetSourceTemplateError(
            msg.type,
            getMessageText(materialized),
            materialized.role
          );
          if (!source || !generator || error) {
            context.logs.push({
              processorId: "primary:injection-assembler",
              level: "warn",
              message:
                error ??
                `预设「${msg.name || "消息来源"}」暂时不可用，请检查对应模块。`,
            });
            return { ...materialized, isEnabled: false };
          }
          const generated = generator.generate(agentConfig);
          if (!generated.trim()) return { ...materialized, isEnabled: false };
          return {
            ...materialized,
            content: textMessageParts(
              getMessageText(materialized).replace(source.slot, () => generated)
            ),
          };
        }
        return materialized;
      });
      if (conditionSkips.length) {
        context.sharedData.set("presetConditionSkips", conditionSkips);
        for (const skip of conditionSkips) {
          context.logs.push({
            processorId: "primary:injection-assembler",
            level: "info",
            message:
              "已跳过预设「" +
              (skip.name || "消息 " + (skip.index + 1)) +
              "」，本轮不满足「" +
              presetToolConditions[skip.condition] +
              "」。",
            details: skip,
          });
        }
      }
      // 过滤出有效的消息用于后续处理，但保留完整列表用于查找 sourceIndex
      const activePresetMessages = presetMessages.filter(
        (msg: ChatMessageNode) => msg.isEnabled !== false
      );
      const presetReferences = new Map(
        presetMessages.flatMap((msg, index) =>
          msg.isEnabled !== false && (!msg.type || msg.type === "message")
            ? [[msg.id, { name: msg.name, index }] as const]
            : []
        )
      );

      // 保留显式宏的放置，缺少时再补工具提示与运行时上下文。
      const toolCallConfig = agentConfig.toolCallConfig;
      const suppressTools = suppressedToolMacros(context.toolDelivery);
      if (suppressTools) {
        context.logs.push({
          processorId: "primary:injection-assembler",
          level: "info",
          message:
            suppressTools === "definitions"
              ? "本轮使用原生工具声明，已收起文本定义与调用说明。"
              : "本轮无需投递 AIO 工具提示，已收起工具宏。",
        });
      }
      const toolsEnabled = toolCallConfig?.enabled && suppressTools !== "all";
      const automaticTools =
        toolsEnabled &&
        !ownsPresetSource(agentConfig, PRESET_SOURCE_ANCHORS.TOOL);
      const automaticSkills =
        toolsEnabled &&
        Object.values(toolCallConfig.skillAccess?.bindings ?? {}).some(
          (binding) => binding?.enabled === true
        );

      if (
        !automaticTools &&
        !automaticSkills &&
        activePresetMessages.length === 0 &&
        worldbookInHistory.length === 0
      ) {
        recordPresetToolWarnings(
          context,
          presetReferences,
          getKnownToolMethods
        );
        ensureRuntimeInstructions(context);
        context.logs.push({
          processorId: "primary:injection-assembler",
          level: "info",
          message: "智能体无预设消息，已跳过。",
        });
        return;
      }

      // 1. 宏处理 (只处理活动的消息)
      const macroProcessor = createMacroProcessor();

      const macroContext = buildMacroContext({
        index: context.index,
        detail: context.detail,
        agent: agentConfig,
        userProfile,
        timestamp,
        signal: context.signal,
        modelId: agentConfig.modelId,
        modelName: modelInfo?.name, // 使用模型显示名称
        profileId: agentConfig.profileId,
        profileName: profileInfo?.name, // 使用配置名称
        providerType: profileInfo?.type || modelInfo?.provider,
        suppressTools,
      });
      if (context.toolDelivery?.transport === "local_text") {
        macroContext.chatRuntimeTools = chatRuntimeTools(
          toolCallConfig,
          agentConfig.parameters?.contextCompression?.enabled === true,
          context.toolDelivery.hasSessionMentions
        );
      }
      macroContext.assetList = {};
      const timeWindow =
        agentConfig.parameters?.contextCacheOptimization?.timeWindowMinutes;
      freezeDatetimeDisplay(macroContext, timeWindow);
      const processedContents = new Map<string, string>();
      const macroExecutions = new Map<
        string,
        import("../../macro-engine/runtime/processor").MacroExecution[]
      >();
      context.sharedData.set("snapshotMacroExecutions", macroExecutions);
      const worldbookWrappers = new Map<
        string,
        { before: string; after: string }
      >();
      let runtimeToolMessage: ProcessableMessage | undefined;
      let runtimeToolSource: string | undefined;
      const pausedBySource = new Map<string, Set<string>>();
      // Only placed, expanded presets count. Escaped macros and skipped anchors have no effect.
      const toolPrompts = new Set<string>();
      const skillCatalogs = new Set<string>();
      const recallMacros = new Set<string>();
      const visualGuides = new Set<string>();
      const explicitThemes = new Set<string>();
      const expand = (
        text: string,
        sourceId: string,
        observe?: (
          execution: import("../../macro-engine/runtime/processor").MacroExecution
        ) => void
      ) =>
        text.includes("{{")
          ? runContextOperation(context, () =>
              processMacros(
                macroProcessor,
                context.purpose === "compression"
                  ? text.replace(toolContextSlots, "")
                  : text,
                {
                  ...macroContext,
                  onPausedRecall: (collection) => {
                    const paused =
                      pausedBySource.get(sourceId) ?? new Set<string>();
                    paused.add(collection);
                    pausedBySource.set(sourceId, paused);
                  },
                },
                {
                  silent: true,
                  onExecution:
                    observe ||
                    context.traceProcessor ||
                    text.includes("skill_list") ||
                    text.includes("recall") ||
                    text.includes("visual_")
                      ? (execution) => {
                          observe?.(execution);
                          if (
                            execution.name === "skill_list" &&
                            execution.output.trim()
                          )
                            skillCatalogs.add(sourceId);
                          if (
                            execution.name === "recall" ||
                            execution.name === "recall_list"
                          )
                            recallMacros.add(sourceId);
                          if (execution.name === "visual_guideline")
                            visualGuides.add(sourceId);
                          if (execution.name === "visual_theme")
                            explicitThemes.add(sourceId);
                          if (!context.traceProcessor) return;
                          const entries = macroExecutions.get(sourceId) ?? [];
                          entries.push(execution);
                          macroExecutions.set(sourceId, entries);
                        }
                      : undefined,
                }
              )
            )
          : text;
      for (const msg of activePresetMessages) {
        const text = getMessageText(msg);
        // Keep explicit scopes (even an empty tool selection) and handwritten examples.
        if (
          automaticTools &&
          !getAgentPresetSource(msg.type)?.literalMacros &&
          hasToolInstructions(text)
        )
          toolPrompts.add(msg.id);
        if (msg.type === PRESET_SOURCE_ANCHORS.WORLDBOOK) {
          const slot = worldbookEntriesSlot.exec(text);
          if (worldbookAtAnchor.length && slot) {
            worldbookWrappers.set(msg.id, {
              before: await expand(text.slice(0, slot.index), msg.id),
              after: await expand(
                text.slice(slot.index + slot[0].length),
                msg.id
              ),
            });
          }
        } else if (msg.type === PRESET_SOURCE_ANCHORS.TOOL) {
          if (!toolCallConfig?.enabled || suppressTools === "all") continue;
          const staticText = runtimePlacement
            ? text.replace(toolContextSlots, "")
            : text;
          let hasToolContent = false;
          const content = await expand(
            staticText,
            msg.id,
            ({ name, output }) => {
              if (
                ["tool_prompt", "tools", "tool_context"].includes(
                  name.toLowerCase()
                ) &&
                output.trim()
              )
                hasToolContent = true;
            }
          );
          if (runtimePlacement) {
            const slots = [...new Set(text.match(toolContextSlots) ?? [])];
            const template = slots.join("\n");
            let hasRuntimeContent = false;
            const dynamic = await expand(
              template,
              msg.id + ":context",
              ({ name, output }) => {
                if (name.toLowerCase() === "tool_context" && output.trim())
                  hasRuntimeContent = true;
              }
            );
            if (hasRuntimeContent && dynamic.trim()) {
              hasToolContent = true;
              runtimeToolSource = msg.id;
              runtimeToolMessage = {
                role: "user",
                content: wrapRuntimeContext(dynamic.trim()),
                sourceType: "anchor_injection",
                sourceId: msg.id + ":context",
                _name: "工具运行环境",
                _originalContent: template,
              };
            }
          }
          if (hasToolContent) processedContents.set(msg.id, content.trim());
        } else if (
          text.includes("{{") &&
          !getAgentPresetSource(msg.type)?.literalMacros
        ) {
          const content = await expand(text, msg.id);
          processedContents.set(msg.id, content);
          if (
            !content.trim() &&
            !msg.presetAttachments?.length &&
            !pausedBySource.has(msg.id) &&
            (explicitThemes.has(msg.id) || recallMacros.has(msg.id))
          ) {
            // A missing theme or an inactive Recall binding can empty the entire preset.
            presetMessages[presetMessages.indexOf(msg)] = {
              ...msg,
              isEnabled: false,
            };
          }
        }
      }

      // 2. 分类预设消息 (使用完整的列表以保留锚点)
      const { skeleton, depthInjections, anchorInjections } =
        classifyPresetMessages(presetMessages);

      // 3. 应用深度注入 (只使用有效的注入)
      const activeDepthInjections = depthInjections.filter(
        (inj) => inj.message.isEnabled !== false
      );

      // 4. 组装最终消息列表
      const finalMessages: ProcessableMessage[] = [];
      const historyAnchorIndex = skeleton.findIndex(
        (msg) => msg.type === ANCHOR_IDS.CHAT_HISTORY
      );

      // 过滤出有效的锚点注入
      const activeAnchorInjections = anchorInjections.filter(
        (inj) => inj.message.isEnabled !== false
      );
      const emptyToolInjection = (injection: InjectionMessage) => {
        const { message } = injection;
        if (
          message.type === PRESET_SOURCE_ANCHORS.WORLDBOOK &&
          !worldbookWrappers.has(message.id)
        )
          return true;
        if (
          message.type === PRESET_SOURCE_ANCHORS.TOOL &&
          !processedContents.has(message.id)
        )
          return true;
        return (
          suppressTools &&
          toolMacrosForCleanup.test(getMessageText(message)) &&
          processedContents.get(message.id)?.trim() === "" &&
          resolvePresetAttachments(message.presetAttachments, agentConfig)
            .length === 0
        );
      };
      const historyInjections = [
        ...activeDepthInjections,
        ...activeAnchorInjections.filter((injection) =>
          isDynamicMessageAnchor(injection.strategy.anchorTarget)
        ),
      ]
        .filter((injection) => !emptyToolInjection(injection))
        .sort(
          (a, b) =>
            presetMessages.indexOf(a.message) -
            presetMessages.indexOf(b.message)
        );
      const diagnostics: import("@aiohub/agent-preset-core").HistoryInjectionDiagnostic[] =
        [];
      const historyWithDepthInjections = assembleHistoryInjections(
        history,
        [...historyInjections, ...worldbookInHistory],
        (injection) =>
          "worldbook" in injection
            ? worldbookEntryMessage(injection.worldbook)
            : materializeInjection(
                injection,
                activeDepthInjections.includes(injection)
                  ? "depth_injection"
                  : "anchor_injection",
                processedContents,
                presetMessages,
                agentConfig
              ),
        (diagnostic) => {
          diagnostics.push(diagnostic);
          const name =
            presetMessages.find((message) => message.id === diagnostic.sourceId)
              ?.name || diagnostic.sourceId;
          const reason =
            diagnostic.reason === "target_missing"
              ? "有效历史中尚无目标消息，已跳过"
              : diagnostic.reason === "tool_results_pending"
                ? "工具结果尚未加入历史，已跳过"
                : "已调整到完整工具调用区段的边界";
          context.logs.push({
            processorId: "primary:injection-assembler",
            level: "info",
            message: `预设「${name}」：${reason}（${diagnostic.target ?? "depth"}）。`,
          });
        }
      );
      context.sharedData.set("historyInjectionDiagnostics", diagnostics);
      const sortedAnchorInjections = getSortedAnchorInjections(
        activeAnchorInjections.filter(
          (injection) =>
            !isDynamicMessageAnchor(injection.strategy.anchorTarget) &&
            !emptyToolInjection(injection)
        )
      );
      const anchorGroups = getAnchorInjectionGroups(sortedAnchorInjections);

      const buildAnchorMessages = (
        target: string,
        position: "before" | "after" | "all" = "all"
      ): ProcessableMessage[] => {
        const group = anchorGroups.get(target);
        if (!group) return [];

        let injections: InjectionMessage[] = [];
        if (position === "all") {
          injections = [...group.before, ...group.after];
        } else if (position === "before") {
          injections = group.before;
        } else {
          injections = group.after;
        }

        return injections.map((injection) =>
          materializeInjection(
            injection,
            "anchor_injection",
            processedContents,
            presetMessages,
            agentConfig
          )
        );
      };

      const skeletonBefore =
        historyAnchorIndex === -1
          ? skeleton
          : skeleton.slice(0, historyAnchorIndex);
      const skeletonAfter =
        historyAnchorIndex === -1 ? [] : skeleton.slice(historyAnchorIndex + 1);

      // 辅助函数：构建并添加普通消息
      const pushSkeletonMessage = (
        msg: ChatMessageNode,
        content = processedContents.get(msg.id) ?? getMessageText(msg)
      ) => {
        // 解析预设附件引用
        const resolved = resolvePresetAttachments(
          msg.presetAttachments,
          agentConfig
        );
        if (
          suppressTools &&
          toolMacrosForCleanup.test(getMessageText(msg)) &&
          processedContents.has(msg.id) &&
          !content.trim() &&
          !resolved.length
        )
          return;
        finalMessages.push({
          role: msg.role,
          content,
          sourceType: "agent_preset",
          sourceId: msg.id,
          ...presetDelivery(msg),
          presetContributingParts: msg.presetContributingParts,
          sourceIndex: presetMessages.indexOf(msg),
          _attachments: resolved.length > 0 ? resolved : undefined,
          _originalContent: processedContents.has(msg.id)
            ? getMessageText(msg)
            : undefined,
          _timestamp: msg.timestamp
            ? new Date(msg.timestamp).getTime()
            : undefined,
          _userName: msg.metadata?.userProfileName,
          _userDisplayName:
            msg.metadata?.userProfileDisplayName ||
            msg.metadata?.userProfileName,
          _userIcon: msg.metadata?.userProfileIcon,
          _name: msg.name,
        });
      };

      // 从 sharedData 获取锚点定义（上游必须提供）
      const anchorDefinitionsFromShared = context.sharedData.get(
        "anchorDefinitions"
      ) as AnchorDefinition[] | undefined;
      let anchorDefinitions: AnchorDefinition[];
      if (!anchorDefinitionsFromShared) {
        logger.warn("缺少锚点定义：上游未提供 anchorDefinitions");
        context.logs.push({
          processorId: "primary:injection-assembler",
          level: "warn",
          message: "缺少锚点定义，无法处理模板锚点。",
        });
        // 继续执行，但模板锚点功能将不可用
        // 为了向后兼容，我们使用一个空数组，这样 isTemplateAnchor 会始终返回 false
        anchorDefinitions = [];
      } else {
        anchorDefinitions = anchorDefinitionsFromShared;
      }

      // 辅助函数：获取锚点定义
      const getAnchorDefinition = (
        anchorId: string
      ): AnchorDefinition | undefined => {
        return anchorDefinitions.find((anchor) => anchor.id === anchorId);
      };

      // 辅助函数：检查是否为模板锚点
      const isTemplateAnchor = (anchorId: string): boolean => {
        const anchor = getAnchorDefinition(anchorId);
        return anchor?.hasTemplate ?? false;
      };

      // 辅助函数：检查是否为旧格式的固定内容（向后兼容）
      const isLegacyFixedContent = (content: string): boolean => {
        const legacyFixedTexts = ["用户档案", "user_profile", "User Profile"];
        return legacyFixedTexts.some((text) => content.trim() === text);
      };

      const assembleSkeleton = (messages: ChatMessageNode[]) => {
        for (const msg of messages) {
          // 过滤掉禁用的消息
          if (msg.isEnabled === false) continue;

          // 检查是否为锚点消息
          if (msg.type && msg.type !== "message") {
            const anchorId = msg.type;
            const sourceAnchor = isPresetSourceAnchor(anchorId);

            const worldbook = worldbookWrappers.get(msg.id);
            if (anchorId === PRESET_SOURCE_ANCHORS.WORLDBOOK && !worldbook)
              continue;
            if (
              anchorId === PRESET_SOURCE_ANCHORS.TOOL &&
              !processedContents.has(msg.id)
            )
              continue;

            if (!sourceAnchor)
              finalMessages.push(...buildAnchorMessages(anchorId, "before"));

            if (sourceAnchor || isTemplateAnchor(anchorId)) {
              const content =
                processedContents.get(msg.id) ?? getMessageText(msg);
              const legacyPlaceholder =
                !sourceAnchor && isLegacyFixedContent(content);
              if (
                (content.trim() ||
                  msg.id === runtimeToolSource ||
                  pausedBySource.has(msg.id)) &&
                !legacyPlaceholder
              ) {
                pushSkeletonMessage(msg);
              }
            }
            // 如果是纯占位符锚点（如 chat_history），这里什么都不做
            // chat_history 的内容由专门的历史插入逻辑处理

            // 注入 after 消息
            if (!sourceAnchor)
              finalMessages.push(...buildAnchorMessages(anchorId, "after"));
            continue;
          }
          pushSkeletonMessage(msg);
        }
      };
      assembleSkeleton(skeletonBefore);
      // Preserve the order of automatic tools and skills among before-history injections.
      const beforeHistory =
        anchorGroups.get(ANCHOR_IDS.CHAT_HISTORY)?.before ?? [];
      const automaticBoundary = (order: number) =>
        finalMessages.length +
        beforeHistory.filter((item) => (item.strategy.order ?? 100) <= order)
          .length;
      const toolBoundary = automaticBoundary(-100);
      const skillBoundary = automaticBoundary(-99);
      // 添加历史消息（已包含深度注入）
      // 1. 插入 chat_history 的 before 锚点
      finalMessages.push(
        ...buildAnchorMessages(ANCHOR_IDS.CHAT_HISTORY, "before")
      );

      // 2. 插入历史消息本体
      finalMessages.push(...historyWithDepthInjections);
      // A continuation prefix must remain the final Assistant message.
      const last = finalMessages[finalMessages.length - 1];
      const themeBoundary =
        last?.role === "assistant" && last.metadata?.isContinuation
          ? finalMessages.length - 1
          : finalMessages.length;
      // 3. 插入 chat_history 的 after 锚点
      finalMessages.push(
        ...buildAnchorMessages(ANCHOR_IDS.CHAT_HISTORY, "after")
      );

      assembleSkeleton(skeletonAfter);

      // Expand each source at its placed occurrence, including repeated depths.
      const sourceMessages = new Map(
        presetMessages
          .filter((message) => isPresetSourceAnchor(message.type))
          .map((message) => [message.id, message])
      );
      const expandSource = (
        message: ProcessableMessage,
        ancestors: ReadonlySet<string> = new Set()
      ): ProcessableMessage[] => {
        const source =
          message.sourceType !== "session_history" &&
          typeof message.sourceId === "string"
            ? sourceMessages.get(message.sourceId)
            : undefined;
        if (!source?.type) return [message];
        if (ancestors.has(source.id)) return [];
        const path = new Set([...ancestors, source.id]);
        const wrapper = worldbookWrappers.get(source.id);
        const body = wrapper
          ? [
              ...(wrapper.before.trim()
                ? [{ ...message, content: wrapper.before.trim() }]
                : []),
              ...worldbookAtAnchor,
              ...(wrapper.after.trim()
                ? [{ ...message, content: wrapper.after.trim() }]
                : []),
            ]
          : [message];
        return [
          ...buildAnchorMessages(source.type, "before").flatMap((relative) =>
            expandSource(relative, path)
          ),
          ...body,
          ...buildAnchorMessages(source.type, "after").flatMap((relative) =>
            expandSource(relative, path)
          ),
        ];
      };
      let toolIndex = 0;
      let skillIndex = 0;
      let themeIndex = 0;
      const pausedRecall = new Set<string>();
      let runtimeToolPlaced = false;
      context.messages = finalMessages.flatMap((message, index) => {
        // Empty hosts still carry placement decisions until their anchor resolves.
        const expanded = expandSource(message).filter((item) => {
          if (
            item.sourceType === "session_history" ||
            typeof item.sourceId !== "string"
          )
            return true;
          const paused = pausedBySource.get(item.sourceId);
          const dynamicTool = item.sourceId === runtimeToolSource;
          if (dynamicTool) runtimeToolPlaced = true;
          paused?.forEach((id) => pausedRecall.add(id));
          return (
            !(dynamicTool || paused) ||
            !!item._attachments?.length ||
            typeof item.content !== "string" ||
            !!item.content.trim()
          );
        });
        if (index < toolBoundary) toolIndex += expanded.length;
        if (index < skillBoundary) skillIndex += expanded.length;
        if (index < themeBoundary) themeIndex += expanded.length;
        return expanded;
      });
      context.sharedData.set("pausedRecallCollections", pausedRecall);
      if (runtimeToolSource && !runtimeToolPlaced)
        runtimeToolMessage = undefined;
      const placed = (ids: Set<string>) =>
        context.messages.some(
          (message) =>
            message.sourceType !== "session_history" &&
            typeof message.sourceId === "string" &&
            ids.has(message.sourceId)
        );
      if (
        visualGuides.size &&
        !agentConfig.visualGuideline &&
        context.purpose !== "compression" &&
        placed(visualGuides) &&
        !placed(explicitThemes)
      ) {
        // Keep changing colors out of the System prefix, including on transports
        // that collect all System messages into one field.
        const template = "{{visual_theme}}";
        const sourceId = "auto-visual-theme";
        const theme = await expand(template, sourceId);
        if (theme.trim())
          context.messages.splice(themeIndex, 0, {
            role: "user",
            content: wrapRuntimeContext(theme),
            sourceType: "anchor_injection",
            sourceId,
            _name: "当前界面配色",
            _originalContent: template,
            _summaryTransient: true,
            _preserveMessageBoundary: true,
          });
      }
      // A macro can expand yet lose its host (missing target, empty worldbook,
      // or native delivery suppressing a tool source). Only placed sources count.
      const insertAutomatic = async (
        index: number,
        sourceId: string,
        template: string
      ) => {
        const content = await expand(template, sourceId);
        if (content.trim())
          context.messages.splice(index, 0, {
            role: "system",
            sourceType: "anchor_injection",
            sourceId,
            content,
            _originalContent: template,
          });
      };
      // Insert in reverse order so both indices still refer to the assembled messages.
      if (automaticSkills && !placed(skillCatalogs))
        await insertAutomatic(skillIndex, "auto-skill-list", "{{skill_list}}");
      if (automaticTools && !placed(toolPrompts)) {
        await insertAutomatic(
          toolIndex,
          runtimePlacement ? "auto-tool-static" : "auto-tool-macro",
          runtimePlacement
            ? "{{tool_prompt}}"
            : "{{tool_prompt}}\n{{tool_context}}"
        );
        if (runtimePlacement) {
          const template = "{{tool_context}}";
          const sourceId = "auto-tool-context";
          const dynamic = await expand(template, sourceId);
          if (dynamic.trim())
            runtimeToolMessage = {
              role: "user",
              content: wrapRuntimeContext(dynamic.trim()),
              sourceType: "anchor_injection",
              sourceId,
              _name: "工具运行环境",
              _originalContent: template,
            };
        }
      }
      recordPresetToolWarnings(context, presetReferences, getKnownToolMethods);
      ensureRuntimeInstructions(context);
      if (runtimeToolMessage) insertRuntimeContext(context, runtimeToolMessage);
      const message = `注入组装完成，最终消息数: ${context.messages.length}。`;
      logger.info(message, {
        skeleton: skeleton.length,
        depthInjections: depthInjections.length,
        anchorInjections: anchorInjections.length,
        history: history.length,
        final: context.messages.length,
      });
      context.logs.push({
        processorId: "primary:injection-assembler",
        level: "info",
        message,
      });
    },
  };
  return injectionAssembler;
}
