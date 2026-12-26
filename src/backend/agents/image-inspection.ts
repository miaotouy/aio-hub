// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isAssetReference } from "../../shared/agents/asset-refs";
import os from "node:os";
import fs from "node:fs/promises";
import { inspectImages } from "../../background-runtime/context/image-inspection";
import type { VisualPreviews } from "../visual-previews";
import type { workspaceImageReader } from "./workspace-image";
import {
  assertChatMedia,
  type AssetMediaPorts,
} from "../file-operator/inspect-media";
import type { JsonValue } from "../../shared/runtime/tools";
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
  runtimeRoot?: string;
  media?: AssetMediaPorts;
  previews: VisualPreviews;
  readWorkspaceImage: ReturnType<typeof workspaceImageReader>;
  images: ReturnType<typeof createAgentImageAccess>;
  models?(): Pick<ChannelModelServices, "createScope"> | undefined;
  generation(
    id: string
  ): Promise<Pick<ChatGenerationSnapshot, "binding" | "sessionId">>;
  chatSettings?(signal: AbortSignal): Promise<ChatSettings>;
}

const maxBytes = 64 * 1024 ** 2;
/** Optional metadata must never turn an already published image into a failed task. */
export function createImageInfoReader(root?: string) {
  if (!root) return;
  return async (file: string, signal: AbortSignal) => {
    try {
      if ((await fs.stat(file)).size > maxBytes) return;
      const bytes = await fs.readFile(file, { signal });
      return (await inspectImages(root, [bytes], "info", signal)).images[0];
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  };
}

async function readSource(
  ports: Ports,
  source: string,
  context: ToolCallContext
) {
  if (isAssetReference(source))
    return ports.images.readPreview(source, context);
  if (source.startsWith("workspace:"))
    return ports.readWorkspaceImage(source, context);
  assertChatMedia([source], context);
  const asset = await ports.media?.getAsset(source, context.signal);
  if (
    !ports.media ||
    !asset ||
    asset.id !== source ||
    asset.type !== "image" ||
    !asset.mimeType.startsWith("image/")
  )
    throw new ToolRuntimeError(
      "MEDIA_ASSET_UNAVAILABLE",
      "请使用聊天中可读的图片 ID"
    );
  const path = await ports.media.resolveAssetPath(asset.path, context.signal);
  if ((await fs.stat(path)).size > maxBytes)
    throw new ToolRuntimeError("IMAGE_TOO_LARGE", "请缩小图片后再查看");
  return {
    bytes: await fs.readFile(path, { signal: context.signal }),
    mimeType: asset.mimeType,
  };
}

/** The tool journal keeps a small receipt; only the active follow-up needs the picture. */
export function createAgentImageInspector(ports: Ports) {
  return async (
    sources: string[],
    view: "auto" | "contrast" | "info",
    question: string,
    context: ToolCallContext
  ): Promise<JsonValue> => {
    const { signal, chatGenerationId, chatSessionId, agent } = context;
    if (!chatGenerationId || !chatSessionId || !agent)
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
    const inputs: Buffer[] = [];
    let mimeType = "",
      size = 0;
    let library: { name: string; shortId: string | null } | undefined;
    for (const [index, source] of sources.entries()) {
      signal.throwIfAborted();
      try {
        const image = await readSource(ports, source, context);
        size += image.bytes.length;
        if (size > maxBytes)
          throw new ToolRuntimeError(
            "IMAGE_TOO_LARGE",
            "总大小超过 64 MiB，请分批查看"
          );
        inputs.push(image.bytes);
        mimeType = image.mimeType;
        if (sources.length === 1 && "library" in image) library = image.library;
      } catch (error) {
        signal.throwIfAborted();
        throw new ToolRuntimeError(
          error instanceof ToolRuntimeError ? error.code : "INVALID_IMAGE",
          `第 ${index + 1} 张：${error instanceof ToolRuntimeError ? error.message : "图片读取失败，请检查来源和权限"}`
        );
      }
    }
    const measured = ports.runtimeRoot
      ? await inspectImages(ports.runtimeRoot, inputs, view, signal).catch(
          (error) => {
            signal.throwIfAborted();
            throw new ToolRuntimeError("INVALID_IMAGE", error.message);
          }
        )
      : undefined;
    if (!measured && (view !== "auto" || inputs.length > 1))
      throw new ToolRuntimeError(
        "RUNTIME_UNAVAILABLE",
        "图片处理服务未就绪，请重启应用后重试"
      );
    const receipt = {
      success: true,
      ...(library ? { ref: sources[0], library } : {}),
      images: sources.map((source, index) => ({
        source,
        ...measured?.images[index],
      })),
      ...(view === "contrast" ? { layout: "每张左浅右深" } : {}),
    };
    if (view === "info") return receipt;
    const picture =
      measured?.preview ??
      `data:${mimeType};base64,${inputs[0].toString("base64")}`;
    const run = ports.previews.run(chatGenerationId);
    if (run?.canViewImages) {
      await ports.images.recheck(context);
      signal.throwIfAborted();
      run.images.set(context.taskId, picture);
      return {
        ...receipt,
        delivery: "image",
        ...(question ? { question } : {}),
      };
    }
    const models = ports.models?.();
    if (!models)
      throw new ToolRuntimeError("RUNTIME_UNAVAILABLE", "视觉分析服务未就绪");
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
                    "请按图中编号依次简述主体、外观、动作、构图和可见文字。",
                },
                { type: "image", imageBase64: picture },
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
      return { ...receipt, answer };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ToolRuntimeError) throw error;
      throw new ToolRuntimeError(
        "AGENT_IMAGE_INSPECTION_FAILED",
        error instanceof ModelRequestCheckError
          ? error.message
          : "查看图片失败，请检查模型和渠道设置"
      );
    } finally {
      await scope.dispose();
    }
  };
}
