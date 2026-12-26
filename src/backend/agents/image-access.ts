// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  parseLibraryAssetRef,
  loadAssetLibraries,
  resolveOwnedAssetRef,
} from "../../shared/agents/asset-refs";
import type { ChatAgent } from "../../shared/agents/types";
import type { BeforeModelRequest } from "../../llm-apis/execution/modelRequestCheck";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import type { AgentPrivateAssets } from "./private-assets";

export type AgentImageReader = (
  ref: string,
  context: ToolCallContext,
  position?: string
) => Promise<{
  type: "image";
  id: string;
  name: string;
  mimeType: string;
  size: number;
  b64: string;
}>;

function denied(message: string): never {
  throw new ToolRuntimeError("AGENT_IMAGE_ACCESS_DENIED", message);
}

/** 模型发送和预览截图前复核素材的归属及当前授权。 */
export function createAgentImageAccess(
  getAgent: (id: string) => Promise<ChatAgent | null | undefined>,
  files: Pick<AgentPrivateAssets, "readImage">
) {
  const reads = new WeakMap<
    ToolCallContext,
    {
      ref: string;
      ownerId: string;
      entryId: string;
      path: string;
      position?: string;
    }[]
  >();
  async function current(context: ToolCallContext) {
    context.signal.throwIfAborted();
    if (!context.chatSessionId || !context.agent)
      denied("请在当前角色的聊天中使用素材地址");
    return (
      (await getAgent(context.agent.id)) ?? denied("角色已移除，请重新选择")
    );
  }
  async function load(
    ref: string,
    context: ToolCallContext,
    position?: string
  ) {
    const viewer = await current(context);
    const namespace =
      parseLibraryAssetRef(ref)?.namespace ??
      /^agent-asset:\/\/([^/]+)\/[^/]+\/[^/]+$/.exec(ref)?.[1];
    const libraries =
      namespace && namespace !== "self" && namespace !== viewer.shortId
        ? await loadAssetLibraries(viewer, getAgent, [ref])
        : [];
    const owned = namespace && resolveOwnedAssetRef(ref, viewer, libraries);
    if (!owned || !owned.asset.entryId || owned.asset.type !== "image")
      denied("图片不可用，请用 query_assets 查询可读的图片地址");
    const { owner, asset } = owned;
    const entryId = owned.asset.entryId;
    context.signal.throwIfAborted();
    const data = await files
      .readImage(owner.id, asset, context.signal)
      .catch(() => {
        context.signal.throwIfAborted();
        throw new ToolRuntimeError(
          "AGENT_IMAGE_UNAVAILABLE",
          "角色图片无法读取，请检查文件和图片格式"
        );
      });
    context.signal.throwIfAborted();
    const items = reads.get(context) ?? [];
    items.push({
      ref,
      ownerId: owner.id,
      entryId,
      path: asset.path,
      position,
    });
    reads.set(context, items);
    return { owner, entryId, asset, data };
  }
  async function readForInspection(
    ref: string,
    context: ToolCallContext,
    position?: string
  ) {
    const { owner, entryId, asset, data } = await load(ref, context, position);
    return {
      library: {
        name: owner.displayName || owner.name,
        shortId: owner.shortId ?? null,
      },
      image: {
        type: "image" as const,
        id: `agent-asset-entry://${encodeURIComponent(owner.id)}/${encodeURIComponent(entryId)}`,
        name: asset.id,
        mimeType: data.mimeType,
        size: data.bytes.length,
        b64: `data:${data.mimeType};base64,${data.bytes.toString("base64")}`,
      },
    };
  }
  const read: AgentImageReader = async (ref, context, position) =>
    (await readForInspection(ref, context, position)).image;

  async function recheck(context: ToolCallContext) {
    const items = reads.get(context);
    if (!items?.length) return;
    const viewer = await current(context);
    const libraries = items.some((item) => item.ownerId !== viewer.id)
      ? (
          await Promise.all(
            [...new Set(items.map((item) => item.ownerId))]
              .filter((id) => id !== viewer.id)
              .map(getAgent)
          )
        ).filter((v): v is ChatAgent => !!v)
      : [];
    context.signal.throwIfAborted();
    for (const item of items) {
      const owned = resolveOwnedAssetRef(item.ref, viewer, libraries);
      if (
        !owned ||
        owned.owner.id !== item.ownerId ||
        owned.asset.type !== "image" ||
        owned.asset.entryId !== item.entryId ||
        owned.asset.path !== item.path
      ) {
        const prefix = item.position ? `${item.position}：` : "";
        denied(`${prefix}角色图片已变更或不可访问，请重新查询：${item.ref}`);
      }
    }
  }
  function guard(
    context: ToolCallContext,
    check?: BeforeModelRequest
  ): BeforeModelRequest {
    return async (profile, modelId) => {
      await check?.(profile, modelId);
      await recheck(context);
    };
  }
  async function readPreview(ref: string, context: ToolCallContext) {
    const { owner, data } = await load(ref, context);
    return {
      ...data,
      library: {
        name: owner.displayName || owner.name,
        shortId: owner.shortId ?? null,
      },
    };
  }
  return { read, readForInspection, guard, readPreview, recheck };
}
