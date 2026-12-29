// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { createImageInfoReader } from "../agents/image-inspection";
import type { Asset } from "../../types/asset-management";
import fs from "node:fs/promises";
import type { LocalMediaReference } from "../../types/local-media";
import { isAssetReference } from "../../shared/agents/asset-refs";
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

async function mediaFileInfo(localPath: string, signal: AbortSignal) {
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
  signal.throwIfAborted();
  return info;
}

export function inspectAssetMedia(
  ports: AssetMediaPorts,
  inspectImage?: (
    sources: string[],
    view: "auto" | "contrast" | "info",
    question: string,
    context: ToolCallContext
  ) => Promise<JsonValue>,
  imageInfo?: ReturnType<typeof createImageInfoReader>
): ToolMethod {
  return {
    metadata: {
      name: INSPECT_ASSET_MEDIA,
      displayName: "查看资产媒体",
      description:
        "看图或对比多图，返回按顺序编号的画面和实测信息。聊天音视频用 asset_id。",
      agentCallable: true,
      executionMode: "sync",
      parameters: [
        {
          name: "sources",
          type: "array",
          required: false,
          description:
            '1–12 张，可混用角色素材、工作区相对路径和聊天资产 ID，如 ["agent-asset://self/组/名称","workspace:成品.webp","图片ID"]。',
        },
        {
          name: "view",
          type: "string",
          required: false,
          description:
            "auto 单图或编号拼板，contrast 浅深底对照，info 只查尺寸、格式、Alpha 和全透明比例",
        },
        {
          name: "asset_id",
          type: "string",
          required: false,
          description: "附件或生成回执中的 ID",
        },
        {
          name: "ref",
          type: "string",
          required: false,
          description:
            "直接使用 query_assets 返回的 ref，如 agent-asset://角色短码/组/名称",
        },
        {
          name: "question",
          type: "string",
          required: false,
          description: "想核对的画面细节",
        },
      ],
      returnType: "object",
    },
    async invoke(args, context) {
      let id = typeof args.asset_id === "string" ? args.asset_id.trim() : "";
      const ref = typeof args.ref === "string" ? args.ref.trim() : "";
      const question =
        typeof args.question === "string" ? args.question.trim() : "";
      const view = args.view ?? "auto";
      if (view !== "auto" && view !== "contrast" && view !== "info")
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "view 请选择 auto、contrast 或 info"
        );
      if (
        [args.sources, args.ref, args.asset_id].filter((v) => v !== undefined)
          .length !== 1
      )
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "请在 sources、asset_id 和 ref 中选择一项"
        );
      let asset: Asset | null;
      if (args.asset_id !== undefined && view === "auto") {
        if (!id)
          throw new ToolRuntimeError("INVALID_ARGUMENTS", "请填写媒体资产 ID");
        assertChatMedia([id], context);
        asset = await ports.getAsset(id, context.signal);
      } else {
        const input = args.sources === undefined ? [ref || id] : args.sources;
        if (
          !Array.isArray(input) ||
          !input.length ||
          input.length > 12 ||
          !input.every((v): v is string => typeof v === "string" && !!v.trim())
        )
          throw new ToolRuntimeError(
            "INVALID_ARGUMENTS",
            "请提供 1 至 12 个媒体来源字符串"
          );
        const sources = input.map((v) => v.trim());
        id = sources[0];
        asset =
          args.sources !== undefined &&
          sources.length === 1 &&
          view === "auto" &&
          !isAssetReference(id) &&
          !id.startsWith("workspace:") &&
          context.chatSessionId &&
          context.referenceMediaAssetIds?.includes(id)
            ? await ports.getAsset(id, context.signal)
            : null;
        if (
          asset?.id !== id ||
          (asset.type !== "audio" && asset.type !== "video")
        ) {
          if (!inspectImage)
            throw new ToolRuntimeError(
              "RUNTIME_UNAVAILABLE",
              "图片查看服务未就绪"
            );
          return inspectImage(sources, view, question, context);
        }
      }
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
      const file = await mediaFileInfo(path, context.signal);
      if (!file.size)
        throw new ToolRuntimeError(
          "MEDIA_ASSET_UNAVAILABLE",
          "媒体文件为空，请重新发送附件"
        );
      const info =
        asset.type === "image"
          ? await imageInfo?.(path, context.signal)
          : undefined;
      const localMedia: LocalMediaReference[] = [
        {
          id: asset.id,
          type: asset.type,
          name: asset.name,
          mimeType: asset.mimeType,
          size: file.size,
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
        ...(asset.type !== "image" && {
          media: {
            type: asset.type,
            mimeType: asset.mimeType,
            size: file.size,
          },
        }),
        ...(info ? { images: [{ source: id, ...info }] } : {}),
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
      nativeDirectory: {
        group: "workspace",
        delivery: "deferred",
        keywords: [
          "媒体文件路径",
          "图片路径",
          "图存在哪",
          "图片保存位置",
          "附件路径",
        ],
      },
      displayName: "查询媒体文件路径",
      description:
        "返回当前聊天媒体在 AIO 主机上的绝对路径。编辑前先复制副本。",
      agentCallable: true,
      parameters: [
        {
          name: "asset_id",
          type: "string",
          required: true,
          description: "附件或生成回执中的 ID",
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
      const info = await mediaFileInfo(localPath, context.signal);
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
