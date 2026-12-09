// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  computed,
  reactive,
  toValue,
  type InjectionKey,
  type MaybeRefOrGetter,
  type Ref,
} from "vue";
import { useClipboard } from "@vueuse/core";
import type { MessageAction } from "@/shared/content-transform";
import customMessage from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";

export interface MessageActionContext {
  messageId?: string;
  sessionId?: string;
  readonly?: boolean;
  createBranch?: boolean;
  hasChildren?: boolean;
}
export function getMessageActionSendTitle(context: MessageActionContext) {
  if (context.readonly) return "当前会话为只读";
  if (context.createBranch && context.messageId)
    return context.hasChildren === false
      ? "在下方创建新消息并发送"
      : "从此处创建分支并发送";
  return "发送到当前分支";
}
export const messageActionContextKey: InjectionKey<Ref<MessageActionContext>> =
  Symbol("message-action-context");
// Shared by the card, its floating options and the full message while a send is pending.
const sending = reactive(new Set<string>());

export function useMessageAction(
  action: MaybeRefOrGetter<MessageAction>,
  context: MaybeRefOrGetter<MessageActionContext>
) {
  const errors = createModuleErrorHandler("MessageAction");
  const { copy, copied } = useClipboard();
  const key = computed(() =>
    JSON.stringify([toValue(context).sessionId, toValue(context).messageId])
  );
  const busy = computed(() => sending.has(key.value));
  const disabled = computed(
    () =>
      toValue(action).action !== "copy" &&
      (toValue(context).readonly || busy.value)
  );
  const tooltip = computed(() => {
    const item = toValue(action),
      ctx = toValue(context);
    const title =
      item.action === "copy"
        ? "复制内容"
        : ctx.readonly
          ? "当前会话为只读"
          : item.action === "input"
            ? "填入输入框"
            : getMessageActionSendTitle(ctx);
    return {
      title,
      preview: `${item.content.slice(0, 120)}${item.content.length > 120 ? "…" : ""}`,
      note:
        item.action === "send" && !ctx.readonly
          ? "发送时一并携带输入框草稿和附件"
          : undefined,
    };
  });
  async function execute() {
    if (disabled.value) return;
    const item = { ...toValue(action) },
      ctx = { ...toValue(context) };
    const pendingKey = key.value;
    if (item.action === "send") sending.add(pendingKey);
    try {
      if (item.action === "copy") {
        await copy(item.content);
        if (copied.value) customMessage.success("已复制到剪贴板");
        return;
      }
      let content = item.content;
      if (content.length > 5000) {
        content = content.slice(0, 5000);
        customMessage.warning("内容过长，已自动截断");
      }
      content = content.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
      const { llmChatService } =
        await import("@/tools/llm-chat/services/llmChatService");
      if (item.action === "input") {
        if (
          llmChatService.addContentToInput(content, {
            sessionId: ctx.sessionId,
          })
        )
          customMessage.success("已填入输入框");
        return;
      }
      const input = llmChatService.getInputState(ctx.sessionId);
      const draft = input.content.trim();
      await llmChatService.sendMessage(
        draft && draft !== content ? `${draft}\n${content}` : content,
        {
          ...(ctx.sessionId && { sessionId: ctx.sessionId }),
          ...(ctx.createBranch && ctx.messageId && { parentId: ctx.messageId }),
          ...(input.hasAttachments && { attachments: [...input.attachments] }),
          ...(input.temporaryModel !== undefined && {
            temporaryModel: input.temporaryModel,
          }),
        }
      );
    } catch (error) {
      errors.handle(error, { userMessage: "选项执行失败，请重试" });
    } finally {
      if (item.action === "send") sending.delete(pendingKey);
    }
  }
  return { execute, copied, disabled, busy, tooltip };
}
