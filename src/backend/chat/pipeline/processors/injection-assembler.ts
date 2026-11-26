import { suppressedToolMacros } from "../../../../shared/chat/tool-delivery";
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
import type { InjectionMessage } from "../../../../shared/chat/context";
import type { ContextAnchorDefinition as AnchorDefinition } from "../../../../shared/chat/anchors";

import {
  getRuntimePlacement,
  ensureRuntimeInstructions,
  insertRuntimeContext,
  wrapRuntimeContext,
} from "../../context-utils/runtime-context";

import { runContextOperation } from "../runContextOperation";
import type { InjectionAssemblerPorts } from "../service-ports";

/** Original processor with execution-owned host services. */
export function createInjectionAssembler({
  logger,
  createMacroProcessor,
  buildMacroContext,
  processMacros,
  freezeDatetimeDisplay,
  resolvePresetAttachments,
}: InjectionAssemblerPorts) {
  const isModelMatchSatisfied = createModelMatchResolver({ logger });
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

  /**
   * 对预设消息进行分类
   * 优先级：depth > anchorTarget > 无策略
   */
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
    agentId: string,
    agentAssets:
      import("../../../../shared/agents/types").AgentAsset[] | undefined
  ): ProcessableMessage => {
    // 解析预设附件引用
    const resolved = resolvePresetAttachments(
      injection.message.presetAttachments,
      agentId,
      agentAssets
    );
    return {
      role: injection.message.role,
      content:
        processedContents.get(injection.message.id) ??
        getMessageText(injection.message),
      sourceType,
      sourceId: injection.message.id,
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
      const {
        messages: history,
        agentConfig,
        userProfile,
        timestamp,
      } = context;
      const allPresetMessages = normalizePresetGroupState(
        agentConfig.presetMessages || [],
        agentConfig.presetGroups || []
      );
      const modelId = agentConfig.modelId;
      const runtimePlacement = getRuntimePlacement(context);
      let autoToolContext = false;

      // 准备模型和渠道信息
      const modelInfo = context.sharedData.get("model") as
        LlmModelInfo | undefined;
      const profileInfo = context.sharedData.get("profile") as
        LlmProfile | undefined;

      // 根据模型匹配规则等动态调整预设消息的启用状态
      const presetMessages = allPresetMessages.map((msg: ChatMessageNode) => {
        // 如果消息本身已被禁用，则直接返回
        if (msg.isEnabled === false) {
          return msg;
        }

        // 检查模型/渠道匹配规则
        if (msg.modelMatch?.enabled) {
          const isMatch = isModelMatchSatisfied(msg.modelMatch, {
            modelId,
            modelName: modelInfo?.name,
            profileName: profileInfo?.name,
          });

          // 如果不匹配，则返回一个被禁用的副本，而不是过滤掉它
          if (!isMatch) {
            return { ...msg, isEnabled: false };
          }
        }

        // Compile before tool-macro detection, macro expansion and attachment resolution.
        return materializePresetMessage(msg);
      });
      // 过滤出有效的消息用于后续处理，但保留完整列表用于查找 sourceIndex
      const activePresetMessages = presetMessages.filter(
        (msg: ChatMessageNode) => msg.isEnabled !== false
      );

      // 保留显式宏的放置，缺少时再补工具提示与运行时上下文。
      const toolMacrosForCleanup = /\{\{\s*(?:tools|tool_prompt|tool_usage|tool_context|skill_list)\s*(?:\}\}|::)/i;
      const toolCallConfig = agentConfig.toolCallConfig;
      const suppressTools = suppressedToolMacros(context.toolDelivery);
      if (suppressTools) {
        context.logs.push({
          processorId: "primary:injection-assembler",
          level: "info",
          message: suppressTools === "definitions"
            ? "本轮使用原生工具声明，已收起文本定义与调用说明。"
            : "本轮无需投递 AIO 工具提示，已收起工具宏。",
        });
      }
      if (toolCallConfig?.enabled && toolCallConfig.autoInjectIfMacroMissing && suppressTools !== "all") {
        const toolMacros = /\{\{\s*(?:tools|tool_prompt|tool_usage|tool_context)\s*(?:\}\}|::)/i;
        const hasToolMacros = activePresetMessages.some(
          (msg: ChatMessageNode) =>
            toolMacros.test(getMessageText(msg))
        );

        if (!hasToolMacros) {
          // 创建保底宏消息，包含定义、用法说明和运行时上下文
          const autoMacroMsg: any = {
            id: runtimePlacement ? "auto-tool-static" : "auto-tool-macro",
            role: "system",
            content: runtimePlacement
              ? "{{tool_prompt}}"
              : "{{tool_prompt}}\n{{tool_context}}",
            isEnabled: true,
            injectionStrategy: {
              type: "anchor",
              anchorTarget: ANCHOR_IDS.CHAT_HISTORY,
              anchorPosition: "before",
              order: -100, // 确保在其他锚点注入之前
            },
          };

          // 必须加入到 presetMessages 中，因为后续的 classifyPresetMessages 是基于它的
          autoToolContext = !!runtimePlacement;
          presetMessages.push(autoMacroMsg);
          // 同时也加入到 activePresetMessages 中，以便进行宏处理
          activePresetMessages.push(autoMacroMsg);

          logger.info(
            "已追加工具提示与运行时上下文"
          );
        }
      }

      const skillAccess = toolCallConfig?.skillAccess;
      let autoSkillMessage: ChatMessageNode | undefined;
      if (
        toolCallConfig?.enabled &&
        suppressTools !== "all" &&
        skillAccess?.autoInject !== false &&
        Object.values(skillAccess?.bindings ?? {}).some(
          (binding) => binding?.enabled === true
        ) &&
        !activePresetMessages.some((msg) =>
          /\{\{\s*skill_list\s*\}\}/i.test(getMessageText(msg))
        )
      ) {
        autoSkillMessage = {
          id: "auto-skill-list",
          parentId: null,
          childrenIds: [],
          status: "complete",
          role: "system",
          content: textMessageParts("{{skill_list}}"),
          isEnabled: true,
          injectionStrategy: {
            type: "anchor",
            anchorTarget: ANCHOR_IDS.CHAT_HISTORY,
            anchorPosition: "before",
            order: -99,
          },
        };
        presetMessages.push(autoSkillMessage);
        activePresetMessages.push(autoSkillMessage);
      }

      if (activePresetMessages.length === 0) {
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
      const timeWindow =
        agentConfig.parameters?.contextCacheOptimization?.timeWindowMinutes;
      freezeDatetimeDisplay(macroContext, timeWindow);
      const processedContents = new Map<string, string>();
      const macroExecutions = new Map<
        string,
        import("../../macro-engine/runtime/processor").MacroExecution[]
      >();
      context.sharedData.set("snapshotMacroExecutions", macroExecutions);
      for (const msg of activePresetMessages) {
        if (getMessageText(msg).includes("{{")) {
          const processed = await runContextOperation(context, () =>
            processMacros(macroProcessor, getMessageText(msg), macroContext, {
              silent: true,
              onExecution: context.traceProcessor
                ? (execution) => {
                    const entries = macroExecutions.get(msg.id) ?? [];
                    entries.push(execution);
                    macroExecutions.set(msg.id, entries);
                  }
                : undefined,
            })
          );
          processedContents.set(msg.id, processed);
        }
      }

      if (
        autoSkillMessage &&
        !processedContents.get(autoSkillMessage.id)?.trim()
      ) {
        // The entry was appended last to both projections; an empty catalog adds no message.
        presetMessages.pop();
        activePresetMessages.pop();
      }

      let runtimeToolMessage: ProcessableMessage | undefined;
      if (autoToolContext) {
        const toolContext = await runContextOperation(context, () =>
          processMacros(macroProcessor, "{{tool_context}}", macroContext, {
            silent: true,
            onExecution: context.traceProcessor
              ? (execution) => {
                  const entries =
                    macroExecutions.get("auto-tool-context") ?? [];
                  entries.push(execution);
                  macroExecutions.set("auto-tool-context", entries);
                }
              : undefined,
          })
        );
        if (toolContext.trim()) {
          runtimeToolMessage = {
            role: "user",
            content: wrapRuntimeContext(toolContext),
            sourceType: "anchor_injection",
            sourceId: "auto-tool-context",
            _name: "工具运行环境",
            _originalContent: "{{tool_context}}",
          };
        }
      }

      // 2. 分类预设消息 (使用完整的列表以保留锚点)
      const { skeleton, depthInjections, anchorInjections } =
        classifyPresetMessages(presetMessages);

      // 3. 应用深度注入 (只使用有效的注入)
      const activeDepthInjections = depthInjections.filter(
        (inj) => inj.message.isEnabled !== false
      );
      // 提取 agent 信息，用于预设附件解析
      const agentId = agentConfig.id;
      const agentAssets = agentConfig.assets;

      // 4. 组装最终消息列表
      const finalMessages: ProcessableMessage[] = [];
      const historyAnchorIndex = skeleton.findIndex(
        (msg) => msg.type === ANCHOR_IDS.CHAT_HISTORY
      );

      // 过滤出有效的锚点注入
      const activeAnchorInjections = anchorInjections.filter(
        (inj) => inj.message.isEnabled !== false
      );
      const historyInjections = [
        ...activeDepthInjections,
        ...activeAnchorInjections.filter((injection) =>
          isDynamicMessageAnchor(injection.strategy.anchorTarget)
        ),
      ].sort(
        (a, b) =>
          presetMessages.indexOf(a.message) - presetMessages.indexOf(b.message)
      );
      const diagnostics: import("@aiohub/agent-preset-core").HistoryInjectionDiagnostic[] =
        [];
      const historyWithDepthInjections = assembleHistoryInjections(
        history,
        historyInjections,
        (injection) =>
          materializeInjection(
            injection,
            activeDepthInjections.includes(injection)
              ? "depth_injection"
              : "anchor_injection",
            processedContents,
            presetMessages,
            agentId,
            agentAssets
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
            !isDynamicMessageAnchor(injection.strategy.anchorTarget)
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
            agentId,
            agentAssets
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
      const pushSkeletonMessage = (msg: ChatMessageNode) => {
        // 解析预设附件引用
        const resolved = resolvePresetAttachments(
          msg.presetAttachments,
          agentId,
          agentAssets
        );
        const content = processedContents.get(msg.id) ?? getMessageText(msg);
        if (
          (suppressTools || msg.id === "auto-tool-static" || msg.id === "auto-tool-macro") &&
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

      // 添加 chat_history 锚点之前的骨架消息
      for (const msg of skeletonBefore) {
        // 过滤掉禁用的消息
        if (msg.isEnabled === false) continue;

        // 检查是否为锚点消息
        if (msg.type && msg.type !== "message") {
          const anchorId = msg.type;

          // 注入 before 消息
          finalMessages.push(...buildAnchorMessages(anchorId, "before"));

          // 如果是模板锚点，渲染其内容（除非是旧格式的固定内容）
          if (isTemplateAnchor(anchorId)) {
            const content =
              processedContents.get(msg.id) ?? getMessageText(msg);
            // 如果是旧格式的固定内容，视为空内容（不渲染）
            if (content && content.trim() && !isLegacyFixedContent(content)) {
              pushSkeletonMessage(msg);
            }
          }
          // 如果是纯占位符锚点（如 chat_history），这里什么都不做
          // chat_history 的内容由专门的历史插入逻辑处理

          // 注入 after 消息
          finalMessages.push(...buildAnchorMessages(anchorId, "after"));
          continue;
        }
        pushSkeletonMessage(msg);
      }
      // 添加历史消息（已包含深度注入）
      // 1. 插入 chat_history 的 before 锚点
      finalMessages.push(
        ...buildAnchorMessages(ANCHOR_IDS.CHAT_HISTORY, "before")
      );

      // 2. 插入历史消息本体
      finalMessages.push(...historyWithDepthInjections);
      // 3. 插入 chat_history 的 after 锚点
      finalMessages.push(
        ...buildAnchorMessages(ANCHOR_IDS.CHAT_HISTORY, "after")
      );

      // 添加 chat_history 锚点之后的骨架消息
      for (const msg of skeletonAfter) {
        // 过滤掉禁用的消息
        if (msg.isEnabled === false) continue;

        // 检查是否为锚点消息
        if (msg.type && msg.type !== "message") {
          const anchorId = msg.type;

          // 注入 before 消息
          finalMessages.push(...buildAnchorMessages(anchorId, "before"));

          // 如果是模板锚点，渲染其内容（除非是旧格式的固定内容）
          if (isTemplateAnchor(anchorId)) {
            const content =
              processedContents.get(msg.id) ?? getMessageText(msg);
            // 如果是旧格式的固定内容，视为空内容（不渲染）
            if (content && content.trim() && !isLegacyFixedContent(content)) {
              pushSkeletonMessage(msg);
            }
          }
          // 如果是纯占位符锚点（如 chat_history），这里什么都不做

          // 注入 after 消息
          finalMessages.push(...buildAnchorMessages(anchorId, "after"));
          continue;
        }
        pushSkeletonMessage(msg);
      }

      context.messages = finalMessages;
      ensureRuntimeInstructions(context);
      if (runtimeToolMessage) insertRuntimeContext(context, runtimeToolMessage);
      const message = `注入组装完成，最终消息数: ${finalMessages.length}。`;
      logger.info(message, {
        skeleton: skeleton.length,
        depthInjections: depthInjections.length,
        anchorInjections: anchorInjections.length,
        history: history.length,
        final: finalMessages.length,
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
