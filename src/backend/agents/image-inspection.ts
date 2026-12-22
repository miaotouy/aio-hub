// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import os from "node:os";
import { version } from "../../../package.json";
import { ModelRequestCheckError } from "../../llm-apis/execution/modelRequestCheck";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import { transcriptionModelIdentifier } from "../../shared/chat/transcription-policy";
import type { ChatGenerationSnapshot } from "../../shared/runtime/chat-generation";
import type { ChatSettings } from "../../shared/chat/types/settings";
import { parseModelCombo } from "../../utils/modelIdUtils";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import type { createAgentImageAccess } from "./image-access";

interface Ports {
  images: ReturnType<typeof createAgentImageAccess>;
  models?(): Pick<ChannelModelServices, "createScope"> | undefined;
  generation(
    id: string
  ): Promise<Pick<ChatGenerationSnapshot, "binding" | "sessionId">>;
  chatSettings?(signal: AbortSignal): Promise<ChatSettings>;
}

/** 单次看图只把文本答案写入工具回执，后续换模型和回放都无需再发送原图。 */
export function createAgentImageInspector(ports: Ports) {
  return async (ref: string, question: string, context: ToolCallContext) => {
    const { signal, chatGenerationId, chatSessionId, agent } = context;
    const models = ports.models?.();
    if (!models || !chatGenerationId || !chatSessionId || !agent)
      throw new ToolRuntimeError(
        "REFERENCE_CHAT_REQUIRED",
        "请在当前角色的聊天中查看图片"
      );
    const { binding, sessionId } = await ports.generation(chatGenerationId);
    if (sessionId !== chatSessionId || binding.agentId !== agent.id)
      throw new ToolRuntimeError(
        "REFERENCE_NOT_IN_CONTEXT",
        "请从当前对话重新发起图片查看"
      );
    const scope = await models.createScope({
      signal,
      headers: {
        appName: "AIO Hub",
        appVersion: version,
        userAgent: `AIOHub/${version}`,
        secChUa: '"AIO Hub"',
        secChUaPlatform: os.platform(),
        acceptLanguage: Intl.DateTimeFormat().resolvedOptions().locale,
      },
      beforeModelRequest: ports.images.guard(context, async (profile, id) => {
        if (
          !profile.models.find((model) => model.id === id)?.capabilities?.vision
        )
          throw new Error(`「${profile.name}」当前模型无法查看图片`);
      }),
    });
    try {
      const settings = await ports.chatSettings?.(signal);
      const model = scope
        .getProfiles()
        .find((profile) => profile.id === binding.profileId)
        ?.models.find((m) => m.id === binding.modelId);
      const transcribe =
        settings?.transcription.enabled &&
        (settings.transcription.strategy === "always" ||
          !model?.capabilities?.vision);
      if (transcribe && settings.transcription.image?.mode === "ocr")
        throw new ToolRuntimeError(
          "AGENT_IMAGE_OCR",
          "请在聊天转写设置中选择视觉模型，或使用支持看图的聊天模型并开启智能转写"
        );
      const [profileId, modelId] = transcribe
        ? parseModelCombo(
            transcriptionModelIdentifier({ type: "image" }, settings, binding)
          )
        : [binding.profileId, binding.modelId];
      if (
        !profileId ||
        !modelId ||
        (!transcribe && !model?.capabilities?.vision)
      )
        throw new ToolRuntimeError(
          "AGENT_IMAGE_MODEL_REQUIRED",
          "请选择支持看图的聊天模型，或配置图片转写模型"
        );
      const purpose = transcribe ? "transcription" : "vision";
      const { image, library } = await ports.images.readForInspection(
        ref,
        context
      );
      const response = await scope.sendRequest(
        {
          profileId,
          modelId,
          signal,
          stream: false,
          _forceChatMode: true,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text:
                    question ||
                    "请描述图片中的主体、外观、动作、构图和可见文字。",
                },
                { type: "image", imageBase64: image.b64 },
              ],
            },
          ],
        },
        {
          toolId: "aio-file-operator",
          purpose: `inspect-${purpose}`,
          taskId: context.taskId,
          sessionId,
          agentId: agent.id,
        }
      );
      const answer = response.content?.trim();
      if (!answer)
        throw new ToolRuntimeError(
          "AGENT_IMAGE_EMPTY",
          "模型未返回图片描述，请更换模型或重试"
        );
      return { success: true, ref, library, answer };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ToolRuntimeError) throw error;
      throw new ToolRuntimeError(
        "AGENT_IMAGE_INSPECTION_FAILED",
        error instanceof ModelRequestCheckError
          ? error.message
          : "查看角色图片失败，请检查模型和渠道设置"
      );
    } finally {
      await scope.dispose();
    }
  };
}
