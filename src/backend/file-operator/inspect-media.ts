// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Asset } from "../../types/asset-management";
import fs from "node:fs/promises";
import type { LocalMediaReference } from "../../types/local-media";
import type { JsonValue } from "../../shared/runtime/tools";
import {
  INSPECT_ASSET_MEDIA,
  GET_ASSET_MEDIA_PATH,
} from "../../shared/runtime/media-generation";
import {
  ToolRuntimeError,
  type ToolMethod,
  type ToolCallContext,
} from "../tools/types";

export interface AssetMediaPorts {
  chatSettings?(
    signal: AbortSignal
  ): Promise<import("../../shared/chat/types/settings").ChatSettings>;
  getAsset(id: string, signal: AbortSignal): Promise<Asset | null>;
  resolveAssetPath(relative: string, signal: AbortSignal): Promise<string>;
}

export function assertChatMedia(
  ids: readonly string[],
  context: ToolCallContext
) {
  if (!context.chatSessionId || !context.referenceMediaAssetIds)
    throw new ToolRuntimeError(
      "REFERENCE_CHAT_REQUIRED",
      "请在聊天中使用消息附件或生成结果中的媒体资产 ID"
    );
  const allowed = new Set(context.referenceMediaAssetIds);
  if (ids.some((id) => !allowed.has(id)))
    throw new ToolRuntimeError(
      "REFERENCE_NOT_IN_CONTEXT",
      "本轮聊天无法访问该媒体资产，请重新发送附件"
    );
}

export function inspectAssetMedia(
  ports: AssetMediaPorts,
  inspectImage?: (
    ref: string,
    question: string,
    context: ToolCallContext
  ) => Promise<JsonValue>
): ToolMethod {
  return {
    metadata: {
      name: INSPECT_ASSET_MEDIA,
      displayName: "查看资产媒体",
      description:
        "用 asset_id 查看当前聊天中的图片、音频或视频；或用 ref 单次调用聊天视觉模型或图片转写模型查看角色图片，返回文字答案。两者选一。",
      agentCallable: true,
      executionMode: "sync",
      parameters: [
        {
          name: "asset_id",
          type: "string",
          description: "消息附件或生成回执中的媒体资产 ID",
        },
        {
          name: "ref",
          type: "string",
          description: "query_assets 返回的 agent-asset://self/组/名称",
        },
        {
          name: "question",
          type: "string",
          description: "需要核对的细节，例如：招牌上是否写着 OPEN？",
        },
      ],
      returnType: "object",
    },
    async invoke(args, context) {
      const id = typeof args.asset_id === "string" ? args.asset_id.trim() : "";
      const ref = typeof args.ref === "string" ? args.ref.trim() : "";
      const question =
        typeof args.question === "string" ? args.question.trim() : "";
      if (
        (args.asset_id !== undefined && args.ref !== undefined) ||
        (!id && !ref)
      )
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "请在 asset_id 和 ref 中选择一项填写"
        );
      if (ref) {
        if (!inspectImage)
          throw new ToolRuntimeError(
            "RUNTIME_UNAVAILABLE",
            "当前环境无法查看角色图片"
          );
        return inspectImage(ref, question, context);
      }
      assertChatMedia([id], context);
      const asset = await ports.getAsset(id, context.signal);
      if (
        !asset ||
        (asset.type !== "image" &&
          asset.type !== "audio" &&
          asset.type !== "video") ||
        !asset.mimeType.startsWith(asset.type + "/")
      )
        throw new ToolRuntimeError(
          "MEDIA_ASSET_UNAVAILABLE",
          "该资产已移除或无法作为媒体读取，请重新发送附件"
        );
      const path = await ports.resolveAssetPath(asset.path, context.signal);
      const localMedia: LocalMediaReference[] = [
        {
          id: asset.id,
          type: asset.type,
          name: asset.name,
          mimeType: asset.mimeType,
          size: asset.size,
          path,
          assetPath: asset.path,
          ...(asset.type === "image"
            ? { agentImageResult: "inspect" as const }
            : {}),
        },
      ];
      return {
        success: true,
        assetIds: [id],
        ...(question ? { question } : {}),
        localMedia,
      } as unknown as JsonValue;
    },
  };
}

export function getAssetMediaPath(ports: AssetMediaPorts): ToolMethod {
  return {
    kind: "query",
    metadata: {
      name: GET_ASSET_MEDIA_PATH,
      displayName: "查询媒体文件路径",
      description:
        "按当前聊天的 asset_id 查询图片、音频或视频的本机绝对路径，用于脚本处理或 copy_file 复制到项目目录。路径属于 AIO 所在机器；读取、复制和执行继续遵循对应工具权限。请先复制成副本再编辑。",
      agentCallable: true,
      parameters: [
        {
          name: "asset_id",
          type: "string",
          required: true,
          description: "当前聊天附件或生成回执中的媒体资产 ID",
        },
      ],
      returnType: "object",
    },
    async invoke(args, context) {
      const id = typeof args.asset_id === "string" ? args.asset_id.trim() : "";
      if (!id)
        throw new ToolRuntimeError("INVALID_ARGUMENTS", "请提供媒体资产 ID");
      assertChatMedia([id], context);
      const asset = await ports.getAsset(id, context.signal);
      if (
        !asset ||
        !["image", "audio", "video"].includes(asset.type) ||
        !asset.mimeType.startsWith(asset.type + "/")
      )
        throw new ToolRuntimeError(
          "MEDIA_ASSET_UNAVAILABLE",
          "媒体资产已移除，请重新发送附件"
        );
      const localPath = await ports.resolveAssetPath(
        asset.path,
        context.signal
      );
      const info = await fs
        .stat(localPath)
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
      if (!info?.isFile())
        throw new ToolRuntimeError(
          "MEDIA_ASSET_UNAVAILABLE",
          "媒体原文件已移除，请重新发送附件"
        );
      context.signal.throwIfAborted();
      return {
        success: true,
        id,
        name: asset.name,
        type: asset.type,
        mimeType: asset.mimeType,
        size: info.size,
        path: `appdata://${asset.path}`,
        localPath,
      };
    },
  };
}
