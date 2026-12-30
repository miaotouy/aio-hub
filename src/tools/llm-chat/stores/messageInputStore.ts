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

import { ElMessageBox } from "element-plus";
import {
  createVirtualTextAttachment,
  cloneVirtualAttachments,
  textCharacterCount,
  LARGE_TEXT_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
} from "../../../shared/chat/virtual-attachments";
import { defineStore } from "pinia";
import { ref, computed, h, nextTick } from "vue";
import {
  captureComposer,
  reportSendFailure,
} from "../services/composerFeedback";
import { activeSessionMentions } from "@/shared/chat/session-mentions";
import { useChatInputManager } from "../composables/input/useChatInputManager";
import { useChatInputTokenPreview } from "../composables/input/useChatInputTokenPreview";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { useTranslation } from "../composables/chat/useTranslation";
import { useContextCompressor } from "../composables/features/useContextCompressor";
import { useLlmChatStore } from "./llmChatStore";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useChatEntryPreparation } from "../composables/ui/useChatEntryPreparation";
import { chatWorkspaceWindowLabel } from "../composables/ui/chatWorkspaceWindowLabel";
import { useModelSelectDialog } from "@/composables/useModelSelectDialog";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";
import { useWindowSyncBus } from "@/composables/useWindowSyncBus";
import { useUserProfileStore } from "./userProfileStore";
import { MacroProcessor, createMacroContext } from "../macro-engine";
import type { MacroDefinition } from "../macro-engine";
import type { QuickAction } from "../../../shared/quick-actions/types";
import { open } from "@/platform/native/dialog";
import { processInlineData } from "@/composables/useAttachmentProcessor";
import { useTranscriptionManager } from "../composables/features/useTranscriptionManager";
import { assetManagerEngine } from "@/composables/useAssetManager";
import type { PendingInputData } from "../../../shared/chat/context";
import { validateKnowledgeReferenceForAgent } from "@/tools/knowledge-base/services/reference";
import { normalizeAgentKnowledgeAccess } from "@/tools/knowledge-base/services/access";

import { useChatInputSettings } from "../composables/input/useChatInputSettings";
export type { InputToolbarSettings } from "../composables/input/useChatInputSettings";

const errorHandler = createModuleErrorHandler("messageInputStore");

export const useMessageInputStore = defineStore(
  "llm-chat-message-input",
  () => {
    // === 1. UI 菜单可见性 ===
    const moreMenuVisible = ref(false);
    const toolbarCustomizeVisible = ref(false);

    const anyMenuOpen = computed(
      () => moreMenuVisible.value || toolbarCustomizeVisible.value
    );

    // === 2. 持久化设置 ===
    const settings = useChatInputSettings();

    // === 3. 输入状态代理 ===
    const inputManager = useChatInputManager();
    const { getProfileById } = useLlmProfiles();

    const inputText = inputManager.inputText;
    const attachments = inputManager.attachments;
    const virtualAttachments = inputManager.virtualAttachments;
    const isEditingTextAttachment = ref(false);
    const latestTextPaste = ref<{
      id: string;
      sessionId: string | null;
      beforeText: string;
      start: number;
      end: number;
    } | null>(null);
    const canRestoreTextPaste = computed(
      () =>
        latestTextPaste.value?.sessionId ===
          inputManager.activeSessionId.value &&
        virtualAttachments.value.some(
          (item) => item.id === latestTextPaste.value?.id
        )
    );
    const restorableTextPasteId = computed(() =>
      canRestoreTextPaste.value ? latestTextPaste.value?.id : undefined
    );
    const restoreTextPaste = () => {
      const paste = latestTextPaste.value;
      if (!paste || paste.sessionId !== inputManager.activeSessionId.value)
        return;
      const attachment = virtualAttachments.value.find(
        (item) => item.id === paste.id
      );
      if (!attachment) return;
      const textarea = _textareaRef?.value ?? _textareaRef;
      if (!textarea) return;
      // Map the original range across edits outside it. Overlapping edits use the current caret.
      const current = inputText.value;
      let prefix = 0;
      while (
        prefix < paste.beforeText.length &&
        prefix < current.length &&
        paste.beforeText[prefix] === current[prefix]
      )
        prefix++;
      let suffix = 0;
      while (
        suffix < paste.beforeText.length - prefix &&
        suffix < current.length - prefix &&
        paste.beforeText[paste.beforeText.length - 1 - suffix] ===
          current[current.length - 1 - suffix]
      )
        suffix++;
      const map = (position: number) =>
        position <= prefix
          ? position
          : position >= paste.beforeText.length - suffix
            ? position + current.length - paste.beforeText.length
            : null;
      const mappedStart = map(paste.start);
      const mappedEnd = map(paste.end);
      const caret = textarea.getSelectionRange();
      if (mappedStart !== null && mappedEnd !== null) {
        textarea.insertText(attachment.text, mappedStart, mappedEnd);
      } else {
        textarea.insertText(attachment.text, caret.start, caret.start);
      }
      inputManager.removeVirtualAttachment(attachment.id, paste.sessionId);
      latestTextPaste.value = null;
      textarea.focus();
    };
    const isProcessingAttachments = inputManager.isProcessingAttachments;
    const hasAttachments = inputManager.hasAttachments;
    const attachmentCount = inputManager.attachmentCount;
    const temporaryModel = inputManager.temporaryModel;
    const continuationModel = inputManager.continuationModel;
    const knowledgeReference = inputManager.knowledgeReference;
    const draftClipboard = inputManager.draftClipboard;

    // === 4. Token 预览 ===
    const {
      tokenCount,
      isCalculatingTokens,
      tokenEstimated,
      triggerCalculation,
    } = useChatInputTokenPreview({
      inputText,
      attachments,
      virtualAttachments,
      temporaryModel,
    });

    // === 5. 模型信息计算属性 ===
    const temporaryModelInfo = computed(() => {
      if (!temporaryModel.value) return null;
      const profile = getProfileById(temporaryModel.value.profileId);
      const model = profile?.models.find(
        (m) => m.id === temporaryModel.value?.modelId
      );
      if (!profile || !model) return null;
      return { profileName: profile.name, modelName: model.name || model.id };
    });

    const continuationModelInfo = computed(() => {
      if (!continuationModel.value) return null;
      const profile = getProfileById(continuationModel.value.profileId);
      const model = profile?.models.find(
        (m) => m.id === continuationModel.value?.modelId
      );
      if (!profile || !model) return null;
      return { profileName: profile.name, modelName: model.name || model.id };
    });

    // === 6. 独立业务 Actions ===
    const chatStore = useLlmChatStore();
    const { translateText } = useTranslation();
    const { manualCompress } = useContextCompressor();

    const isTranslating = ref(false);
    const isCompressing = computed(() =>
      chatStore.isSessionCompressing(chatStore.currentSessionId || "")
    );
    const handleCancelCompression = () => {
      if (chatStore.currentSessionId)
        chatStore.cancelContextCompression(chatStore.currentSessionId);
    };
    const isDetached = ref(false);

    // === 6b. 跨窗口同步与模型选择 ===
    const bus = useWindowSyncBus();
    const { open: openModelSelectDialog } = useModelSelectDialog();
    const agentStore = useAgentStore();
    // 1. 会话管理
    const handleSwitchSession = (sessionId: string) => {
      if (isDetached.value) {
        bus.requestAction("llm-chat:switch-session", { sessionId });
      } else {
        chatStore.switchSession(sessionId);
      }
    };

    const handleNewSession = () => {
      const { currentAgentId } = useLlmChatUiState();
      const agentId = currentAgentId.value || agentStore.defaultAgent?.id;
      if (!agentId) {
        if (bus.windowType === "main")
          void useChatEntryPreparation().ensureChatEntryReady({
            promptForModel: true,
          });
        else customMessage.info("请在主窗口选择对话模型");
        return false;
      }
      if (isDetached.value) {
        bus.requestAction("llm-chat:begin-new-session", { agentId });
      } else {
        chatStore.beginNewSession(agentId);
      }
      return true;
    };

    // 2. 模型选择
    const getCurrentModelSelection = (modelRef: {
      value: { profileId: string; modelId: string } | null | undefined;
    }) => {
      const { currentAgentId } = useLlmChatUiState();
      const model = modelRef.value;
      if (model) {
        const profile = getProfileById(model.profileId);
        if (profile) {
          const m = profile.models.find(
            (item: any) => item.id === model.modelId
          );
          if (m) return { profile, model: m };
        }
      } else if (currentAgentId.value) {
        const agent = agentStore.getAgentById(currentAgentId.value);
        if (agent) {
          const profile = getProfileById(agent.profileId);
          if (profile) {
            const m = profile.models.find(
              (item: any) => item.id === agent.modelId
            );
            if (m) return { profile, model: m };
          }
        }
      }
      return null;
    };

    const handleSelectTemporaryModel = async () => {
      const currentSelection = getCurrentModelSelection(temporaryModel);
      const result = await openModelSelectDialog({
        dialogClass: "chat-model-dialog",
        current: currentSelection,
        initialCapabilities: { embedding: false, rerank: false },
      });
      if (result) {
        inputManager.setTemporaryModel({
          profileId: result.profile.id,
          modelId: result.model.id,
        });
      }
    };

    const handleSelectContinuationModel = async () => {
      if (isDetached.value) {
        bus.requestAction("llm-chat:select-continuation-model", {});
        customMessage.info("正在主窗口中打开模型选择弹窗...");
        return;
      }

      const currentSelection = getCurrentModelSelection(continuationModel);
      const result = await openModelSelectDialog({
        dialogClass: "chat-model-dialog",
        current: currentSelection,
        initialCapabilities: { embedding: false, rerank: false },
      });
      if (result) {
        inputManager.setContinuationModel({
          profileId: result.profile.id,
          modelId: result.model.id,
        });
      }
    };

    // === 7. 核心交互回调注册 ===
    let _textareaRef: any = null;
    let _sendCallback: ((payload?: any) => void) | null = null;
    let _completeInputCallback:
      ((content: string, options?: any) => void) | null = null;

    const registerTextareaRef = (ref: any) => {
      _textareaRef = ref;
    };

    const registerSendCallback = (fn: typeof _sendCallback) => {
      _sendCallback = fn;
    };

    const registerCompleteInputCallback = (
      fn: typeof _completeInputCallback
    ) => {
      _completeInputCallback = fn;
    };

    // === 8. 核心 Actions ===
    const profileStore = useUserProfileStore();
    const transcriptionManager = useTranscriptionManager();

    // 处理发送
    const handleSend = async (payloadOverride?: any) => {
      if (isEditingTextAttachment.value) {
        customMessage.info("请先完成文本附件编辑");
        return;
      }
      const sessionId = chatStore.currentSessionId || undefined;
      const detail = chatStore.currentSessionDetail;
      const parentId = detail?.activeLeafId;
      const composer =
        detail && parentId
          ? await captureComposer(detail, parentId)
          : undefined;
      if (isDetached.value && sessionId && !parentId) {
        customMessage.info("正在同步当前分支，请稍后发送");
        return;
      }
      await inputManager.ready;
      if ((chatStore.currentSessionId || undefined) !== sessionId) return;
      // 先修复占位符，让发送正文与随后捕获的草稿使用相同的资产 ID。
      inputManager.scanAndFixPlaceholders();
      const content = inputText.value.trim();
      const sessionMentions = activeSessionMentions(
        content,
        inputManager.sessionMentions.value
      );
      const hasAttachmentsVal = hasAttachments.value;

      // 如果没有内容且没有附件，则不发送
      if (!content && !hasAttachmentsVal) {
        return;
      }

      // 附件正在上传中，禁止发送
      if (isProcessingAttachments.value) {
        customMessage.warning("附件正在上传中，请稍候再发送");
        return;
      }

      let validatedKnowledgeReference = knowledgeReference.value;
      if (validatedKnowledgeReference) {
        const sessionId = chatStore.currentSessionId;
        if (sessionId && chatStore.isSessionGenerating(sessionId)) {
          customMessage.warning(
            "当前会话仍在生成，请完成或停止后再执行 Knowledge 查询"
          );
          return;
        }
        const { currentAgentId } = useLlmChatUiState();
        const agent = currentAgentId.value
          ? agentStore.getAgentById(currentAgentId.value)
          : null;
        if (!agent) {
          customMessage.error("无法确认当前 Agent，Knowledge 引用未发送");
          return;
        }
        try {
          validatedKnowledgeReference =
            await validateKnowledgeReferenceForAgent(
              {
                agentId: agent.id,
                access: normalizeAgentKnowledgeAccess(agent.knowledgeAccess),
              },
              validatedKnowledgeReference
            );
          inputManager.setKnowledgeReference(validatedKnowledgeReference);
        } catch (error) {
          customMessage.error(
            error instanceof Error ? error.message : "Knowledge 引用校验失败"
          );
          return;
        }
      }

      const attachmentsVal =
        inputManager.attachmentCount.value > 0
          ? [...attachments.value]
          : undefined;
      const temporaryModelVal = temporaryModel.value;
      const disableMacroParsing = !settings.value.enableMacroParsing;

      const payload = payloadOverride || {
        content,
        attachments: attachmentsVal,
        virtualAttachments: cloneVirtualAttachments(virtualAttachments.value),
        temporaryModel: temporaryModelVal,
        thinkingOverride: inputManager.temporaryThinking.value ?? undefined,
        knowledgeReference: validatedKnowledgeReference,
        sessionMentions,
        disableMacroParsing,
        sessionId,
        parentId,
        composer,
      };

      if (isDetached.value) {
        try {
          const target = Object.keys(payload.sessionMentions ?? {}).length
            ? chatWorkspaceWindowLabel(bus.windowType, bus.windowLabel)
            : undefined;
          await nextTick();
          await inputManager.pushState(true, target);
          await bus.requestAction(
            "llm-chat:send-message",
            {
              content: payload.content,
              options: {
                attachments: payload.attachments,
                virtualAttachments: payload.virtualAttachments,
                temporaryModel: payload.temporaryModel,
                thinkingOverride: payload.thinkingOverride,
                knowledgeReference: payload.knowledgeReference,
                sessionMentions: payload.sessionMentions,
                disableMacroParsing: payload.disableMacroParsing,
                sessionId: payload.sessionId ?? sessionId,
                parentId: payload.parentId ?? parentId,
                composer: payload.composer,
              },
            },
            target ? { target } : undefined
          );
        } catch (error) {
          reportSendFailure(error);
        }
        // 主窗口在用户消息保存后同步清理已提交的草稿。
      } else {
        _sendCallback?.(payload);
      }
    };

    // 执行快捷操作
    const handleQuickAction = async (action: QuickAction) => {
      const textarea = _textareaRef?.value ?? _textareaRef;
      if (!textarea) return;

      const { start, end } = textarea.getSelectionRange();
      const fullText = inputText.value;
      const hasSelection = start !== end;

      // 准备宏上下文中的 input 内容
      const macroInputText = hasSelection
        ? fullText.substring(start, end)
        : fullText;

      try {
        // 准备完整的宏上下文
        const session = chatStore.currentFullSession;
        const { currentAgentId } = useLlmChatUiState();
        const agent = currentAgentId.value
          ? agentStore.getAgentById(currentAgentId.value)
          : null;
        const userProfile = profileStore.getEffectiveProfile(
          agent?.userProfileId
        );

        const context = createMacroContext({
          userName: userProfile?.name,
          charName: agent?.name,
          index: session?.index,
          detail: session?.detail,
          agent: agent || undefined,
          userProfile: userProfile || undefined,
        });
        // 注入 input 宏内容
        context.input = macroInputText;

        // 使用宏引擎处理模板
        const processor = new MacroProcessor();
        const result = await processor.process(action.content, context, {
          silent: true,
        });
        let outputText = result.output;

        // 文本后处理 (每一行)
        if (action.lineProcessing?.enabled) {
          const {
            prefix = "",
            suffix = "",
            regexPattern,
            regexReplace = "",
            regexFlags = "g",
          } = action.lineProcessing;

          const lines = outputText.split("\n");
          const processedLines = lines.map((line) => {
            let processedLine = line;
            if (regexPattern) {
              try {
                const re = new RegExp(regexPattern, regexFlags);
                processedLine = processedLine.replace(re, regexReplace);
              } catch (e) {
                errorHandler.handle(e, {
                  userMessage: "正则替换失败",
                  showToUser: false,
                });
              }
            }
            return prefix + processedLine + suffix;
          });
          outputText = processedLines.join("\n");
        }

        // 写回编辑器
        if (hasSelection) {
          textarea.insertText(outputText, start, end);
        } else {
          inputText.value = outputText;
        }

        // 自动发送
        if (action.autoSend) {
          // 等待编辑器更新
          setTimeout(() => {
            handleSend();
          }, 50);
        } else {
          setTimeout(() => {
            textarea.focus();
          }, 0);
        }
      } catch (error) {
        errorHandler.error(error, "执行快捷操作失败");
      }
    };

    // 插入宏
    const handleInsertMacro = (macro: MacroDefinition) => {
      const textarea = _textareaRef?.value ?? _textareaRef;
      if (!textarea) return;

      const { start, end } = textarea.getSelectionRange();
      const insertText = macro.example || `{{${macro.name}}}`;
      textarea.insertText(insertText, start, end);

      setTimeout(() => {
        textarea.focus();
      }, 0);
    };

    // 处理分析当前上下文
    const handleAnalyzeContextWithInput = async () => {
      const detail = chatStore.currentSessionDetail;

      const pendingInput: PendingInputData = {
        text: inputText.value,
        attachments: attachments.value.length
          ? [...attachments.value]
          : undefined,
        virtualAttachments: cloneVirtualAttachments(virtualAttachments.value),
        temporaryModel: temporaryModel.value,
        thinkingOverride: inputManager.temporaryThinking.value,
        enableMacroParsing: settings.value.enableMacroParsing,
      };
      const mentions = activeSessionMentions(
        inputText.value,
        inputManager.sessionMentions.value
      );
      if (Object.keys(mentions).length) {
        try {
          pendingInput.sessionMentions =
            await chatStore.resolveSessionMentions(mentions);
        } catch (error) {
          reportSendFailure(error);
          return;
        }
        if (detail?.id !== chatStore.currentSessionDetail?.id) return;
      }

      chatStore.contextAnalyzerNodeId = detail?.activeLeafId ?? null;
      chatStore.contextAnalyzerPendingInput = pendingInput;
      chatStore.contextAnalyzerVisible = true;
    };

    const selectAttachmentPaths = async (): Promise<string[]> => {
      try {
        const selected = await open({ multiple: true, title: "选择附件" });
        return selected
          ? Array.isArray(selected)
            ? selected
            : [selected]
          : [];
      } catch (error) {
        errorHandler.error(error, "打开文件选择对话框失败");
        return [];
      }
    };

    // 处理输入补全
    const handleCompleteInput = (content: string) => {
      const options = continuationModel.value
        ? {
            modelId: continuationModel.value.modelId,
            profileId: continuationModel.value.profileId,
            sessionId: chatStore.currentSessionId || undefined,
          }
        : { sessionId: chatStore.currentSessionId || undefined };

      if (isDetached.value) {
        bus.requestAction("llm-chat:complete-input", {
          content,
          options,
        });
        customMessage.info("正在主窗口中执行智能补全...");
      } else {
        _completeInputCallback?.(content, options);
      }
    };

    // 处理粘贴事件，智能提取 Base64 图像
    const handlePaste = async (event: ClipboardEvent) => {
      const text = event.clipboardData?.getData("text/plain");
      if (event.clipboardData?.files.length) return;
      const shouldExtractBase64 =
        settings.value.extractBase64FromPaste &&
        !!text?.includes("data:image") &&
        !!text?.includes(";base64,");
      if (
        text &&
        !shouldExtractBase64 &&
        settings.value.longTextAsAttachment &&
        text.trim() &&
        textCharacterCount(text) >=
          Math.max(1, settings.value.textAttachmentThreshold)
      ) {
        const byteLength = new TextEncoder().encode(text).byteLength;
        if (byteLength > MAX_TEXT_ATTACHMENT_BYTES) {
          customMessage.warning(
            "单份文本附件最多支持 16 MiB，本次将粘贴到正文"
          );
          return;
        }
        event.preventDefault();
        const sessionId = inputManager.activeSessionId.value;
        const beforeText = inputText.value;
        const textarea = _textareaRef?.value ?? _textareaRef;
        const selection = textarea?.getSelectionRange() ?? {
          start: beforeText.length,
          end: beforeText.length,
        };
        if (byteLength > LARGE_TEXT_ATTACHMENT_BYTES) {
          try {
            await ElMessageBox.confirm(
              "这份文本较大，是否添加为文本附件？",
              "粘贴长文本",
              {
                confirmButtonText: "添加文本附件",
                cancelButtonText: "直接粘贴文本",
                distinguishCancelAndClose: true,
                lockScroll: false,
              }
            );
          } catch (action) {
            if (action === "cancel") {
              if (
                sessionId === inputManager.activeSessionId.value &&
                inputText.value === beforeText
              ) {
                textarea?.insertText(text, selection.start, selection.end);
              } else inputManager.addContent(text, "append", sessionId);
            }
            return;
          }
        }
        const attachment = createVirtualTextAttachment(
          text,
          inputManager.getDraftSnapshot(sessionId).virtualAttachments
        );
        try {
          inputManager.addVirtualAttachment(attachment, sessionId);
          latestTextPaste.value = {
            id: attachment.id,
            sessionId,
            beforeText,
            ...selection,
          };
          if (sessionId === inputManager.activeSessionId.value) {
            textarea?.recordExternalChange?.(
              () =>
                inputManager.removeVirtualAttachment(attachment.id, sessionId),
              () => inputManager.addVirtualAttachment(attachment, sessionId)
            );
            textarea?.focus();
          }
        } catch (error) {
          errorHandler.handle(error, {
            userMessage: "添加文本附件失败",
            showToUser: true,
          });
          if (
            sessionId === inputManager.activeSessionId.value &&
            inputText.value === beforeText
          ) {
            textarea?.insertText(text, selection.start, selection.end);
          } else inputManager.addContent(text, "append", sessionId);
        }
        return;
      }
      if (!shouldExtractBase64 || !text) return;

      const textarea = _textareaRef?.value ?? _textareaRef;
      const selection = textarea?.getSelectionRange() || {
        start: inputText.value.length,
        end: inputText.value.length,
      };

      try {
        event.preventDefault();
        const { processedText, newAssets } = await processInlineData(text, {
          sizeThresholdKB: 100,
          assetImportOptions: { sourceModule: "llm-chat-paste" },
        });
        if (newAssets.length > 0) {
          inputManager.addAssets(newAssets);
          customMessage.success(
            `已自动转换 ${newAssets.length} 个粘贴的图像为附件`
          );
        }
        if (textarea) {
          textarea.insertText(processedText, selection.start, selection.end);
          setTimeout(() => textarea.focus(), 0);
        }
      } catch (error) {
        errorHandler.handle(error, {
          userMessage: "Base64 粘贴提取处理失败",
          showToUser: false,
        });
        if (textarea) {
          textarea.insertText(text, selection.start, selection.end);
          setTimeout(() => textarea.focus(), 0);
        } else {
          inputText.value += text;
        }
      }
    };
    // 转写相关
    const handleTranscribeAll = async () => {
      for (const asset of attachments.value) {
        const latestAsset = await assetManagerEngine.getAssetById(asset.id);
        const assetToCheck = latestAsset || asset;
        const status =
          transcriptionManager.getTranscriptionStatus(assetToCheck);
        if (status === "none" || status === "error") {
          transcriptionManager.addTask(assetToCheck);
        }
      }
    };

    const handleSmartTranscribeAll = async (
      getWillUseTranscription?: (asset: any) => boolean
    ) => {
      // 默认转写判断逻辑：若未传参则通过 transcriptionManager 与当前激活模型做推导
      const checkFn =
        getWillUseTranscription ||
        ((asset: any) => {
          let modelId = "";
          let profileId = "";
          if (temporaryModel.value) {
            modelId = temporaryModel.value.modelId;
            profileId = temporaryModel.value.profileId;
          } else {
            const { currentAgentId } = useLlmChatUiState();
            if (currentAgentId.value) {
              const agent = agentStore.getAgentById(currentAgentId.value);
              if (agent) {
                modelId = agent.modelId;
                profileId = agent.profileId;
              }
            }
          }
          return transcriptionManager.computeWillUseTranscription(
            asset,
            modelId,
            profileId,
            undefined
          );
        });

      for (const asset of attachments.value) {
        const latestAsset = await assetManagerEngine.getAssetById(asset.id);
        const assetToCheck = latestAsset || asset;
        if (checkFn(assetToCheck)) {
          const status =
            transcriptionManager.getTranscriptionStatus(assetToCheck);
          if (status === "none" || status === "error") {
            transcriptionManager.addTask(assetToCheck);
          }
        }
      }
    };

    const handleForceTranscribeAll = async () => {
      for (const asset of attachments.value) {
        const latestAsset = await assetManagerEngine.getAssetById(asset.id);
        const assetToCheck = latestAsset || asset;
        // 只要是支持转写的类型，不管当前状态是什么，全部重新添加任务
        transcriptionManager.addTask(assetToCheck);
      }
    };
    const handleStopAllTranscriptions = () => {
      attachments.value.forEach((asset) => {
        const status = transcriptionManager.getTranscriptionStatus(asset);
        if (status === "pending" || status === "processing") {
          transcriptionManager.cancelTranscription(asset.id);
        }
      });
    };

    // 翻译输入
    // 翻译输入
    const handleTranslateInput = async () => {
      if (isTranslating.value) return;
      const text = inputText.value.trim();
      if (!text) return;

      isTranslating.value = true;
      const textarea = _textareaRef?.value ?? _textareaRef;
      const { start, end } = textarea
        ? textarea.getSelectionRange()
        : { start: 0, end: 0 };
      const hasSelection = start !== end;
      const textToTranslate = hasSelection
        ? inputText.value.substring(start, end)
        : text;
      const targetLang = "English";

      try {
        const translatedText = await translateText(
          textToTranslate,
          undefined,
          undefined,
          targetLang
        );
        if (translatedText) {
          if (hasSelection) {
            textarea?.insertText(translatedText, start, end);
          } else {
            inputText.value = translatedText;
          }
          customMessage.success("翻译完成");
        }
      } finally {
        isTranslating.value = false;
      }
    };

    // 压缩上下文
    const handleCompressContext = async () => {
      if (isCompressing.value) return;
      const fullSession = chatStore.currentFullSession;
      if (!fullSession?.index || !fullSession?.detail) return;

      try {
        const result = await manualCompress(
          fullSession.index,
          fullSession.detail,
          undefined,
          temporaryModel.value ? { ...temporaryModel.value } : undefined
        );
        if (result.success) {
          customMessage.success(
            `上下文压缩成功：已压缩 ${result.messageCount} 条消息`
          );
          triggerCalculation();
        } else if (result.failureReason === "not-needed") {
          customMessage.info("没有可压缩的消息，或历史记录不足");
        } else if (result.failureReason === "request-failed") {
          customMessage.error(
            result.error || "上下文压缩失败，请检查模型设置后重试"
          );
        }
      } catch (error) {
        errorHandler.handle(error, { showToUser: false });
        customMessage.error(
          error instanceof Error ? error.message : "上下文压缩失败，请重试"
        );
      }
    };

    // 路径转换与占位符清理
    const handleConvertPaths = async () => {
      const result = await inputManager.convertPathsToAttachments();
      if (result.totalCount === 0) {
        customMessage.info("未在输入内容中检测到本地文件路径");
        return;
      }
      const summary = `路径转附件完成：成功 ${result.successCount} 个，失败 ${result.failedCount} 个`;
      if (result.failedCount > 0) {
        const preview = (text: string, limit: number) => {
          const line = text.replace(/\s+/g, " ");
          return line.length > limit ? line.slice(0, limit - 1) + "…" : line;
        };
        const details = result.failures
          .slice(0, 3)
          .map(
            ({ path, reason }) =>
              `${preview(reason, 80)}\n${preview(path, 160)}`
          );
        if (result.failures.length > 3) {
          details.push(`另有 ${result.failures.length - 3} 条失败路径`);
        }
        customMessage.warning({
          message: h(
            "div",
            {
              style: {
                whiteSpace: "pre-wrap",
                maxHeight: "min(240px, 40vh)",
                overflowY: "auto",
              },
            },
            [
              summary,
              ...details,
              "请检查路径；说明文字另起一行或用引号包住路径，更便于识别。完整详情可复制。",
            ].join("\n")
          ),
          copyText: [
            summary,
            ...result.failures.map(({ path, reason }) => `${reason}\n${path}`),
          ].join("\n"),
          duration: 10000,
        });
      } else {
        customMessage.success(summary);
      }
    };

    const handleCleanupPlaceholders = () => {
      const { removedCount } = inputManager.cleanupInvalidPlaceholders();
      if (removedCount > 0) {
        customMessage.success(`已清理 ${removedCount} 个无效占位符`);
      } else {
        customMessage.info("未发现无效占位符");
      }
    };

    const clearTemporaryModel = () => inputManager.setTemporaryModel(null);
    const clearContinuationModel = () =>
      inputManager.setContinuationModel(null);

    const hasClipboardDraft = computed(() => draftClipboard.value !== null);

    const handleCutDraft = () => {
      inputManager.cutDraft(chatStore.currentSessionId);
    };

    const handlePasteDraft = () => {
      inputManager.pasteDraft(chatStore.currentSessionId);
    };

    return {
      // 菜单可见性
      moreMenuVisible,
      toolbarCustomizeVisible,
      anyMenuOpen,
      // 持久化设置
      settings,
      // 输入状态代理
      inputText,
      attachments,
      virtualAttachments,
      isEditingTextAttachment,
      canRestoreTextPaste,
      restorableTextPasteId,
      restoreTextPaste,
      isProcessingAttachments,
      hasAttachments,
      attachmentCount,
      temporaryModel,
      continuationModel,
      knowledgeReference,
      // Token 预览
      tokenCount,
      isCalculatingTokens,
      tokenEstimated,
      triggerCalculation,
      // 模型信息
      temporaryModelInfo,
      continuationModelInfo,
      // 业务 Actions
      isTranslating,
      isCompressing,
      isDetached,
      handleSwitchSession,
      handleNewSession,
      handleSelectTemporaryModel,
      handleSelectContinuationModel,
      clearTemporaryModel,
      clearContinuationModel,
      draftClipboard,
      hasClipboardDraft,
      handleCutDraft,
      handlePasteDraft,
      registerTextareaRef,
      registerSendCallback,
      registerCompleteInputCallback,
      handleSend,
      handleQuickAction,
      handleInsertMacro,
      handleAnalyzeContextWithInput,
      selectAttachmentPaths,
      handleCompleteInput,
      handlePaste,
      handleTranscribeAll,
      handleSmartTranscribeAll,
      handleForceTranscribeAll,
      handleStopAllTranscriptions,
      handleTranslateInput,
      handleCompressContext,
      handleCancelCompression,
      handleConvertPaths,
      handleCleanupPlaceholders,
    };
  }
);
