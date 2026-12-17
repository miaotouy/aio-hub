// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { resolveAgentAssetRef } from "../../shared/agents/asset-refs";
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

/** 模型发送前复核本次读取的角色图片仍指向同一条目。 */
export function createAgentImageAccess(
  getAgent: (id: string) => Promise<ChatAgent | null>,
  files: Pick<AgentPrivateAssets, "readImage">
) {
  const reads = new WeakMap<
    ToolCallContext,
    {
      ref: string;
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
  async function load(ref: string, context: ToolCallContext) {
    const agent = await current(context);
    const asset =
      /^agent-asset:\/\/self\/[^/]+\/[^/]+$/.test(ref) &&
      resolveAgentAssetRef(ref, agent);
    if (!asset || !asset.entryId || asset.type !== "image")
      denied("未找到当前角色的图片，请用 query_assets 重新查询地址");
    const data = await files
      .readImage(agent.id, asset, context.signal)
      .catch(() => {
        context.signal.throwIfAborted();
        throw new ToolRuntimeError(
          "AGENT_IMAGE_UNAVAILABLE",
          "角色图片无法读取，请检查文件和图片格式"
        );
      });
    return { agentId: agent.id, entryId: asset.entryId, asset, data };
  }
  const read: AgentImageReader = async (ref, context, position) => {
    const { agentId, entryId, asset, data } = await load(ref, context);
    const items = reads.get(context) ?? [];
    items.push({
      ref,
      entryId,
      path: asset.path,
      position,
    });
    reads.set(context, items);
    return {
      type: "image",
      id: `agent-asset-entry://${encodeURIComponent(agentId)}/${encodeURIComponent(entryId)}`,
      name: asset.id,
      mimeType: data.mimeType,
      size: data.bytes.length,
      b64: `data:${data.mimeType};base64,${data.bytes.toString("base64")}`,
    };
  };
  function guard(
    context: ToolCallContext,
    check?: BeforeModelRequest
  ): BeforeModelRequest {
    return async (profile, modelId) => {
      await check?.(profile, modelId);
      const items = reads.get(context);
      if (!items?.length) return;
      const agent = await current(context);
      for (const item of items) {
        const prefix = item.position ? `${item.position}：` : "";
        const asset = resolveAgentAssetRef(item.ref, agent);
        if (
          !asset ||
          asset.type !== "image" ||
          asset.entryId !== item.entryId ||
          asset.path !== item.path
        )
          denied(`${prefix}角色图片已变更，请重新选择：${item.ref}`);
      }
    };
  }
  async function readPreview(ref: string, context: ToolCallContext) {
    return (await load(ref, context)).data;
  }
  return { read, guard, readPreview };
}
