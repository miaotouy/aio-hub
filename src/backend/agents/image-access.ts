// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  effectiveAssetGroup,
  resolveAgentAssetRef,
} from "../../shared/agents/asset-refs";
import type { ChatAgent, AgentAsset } from "../../shared/agents/types";
import type { BeforeModelRequest } from "../../llm-apis/execution/modelRequestCheck";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import type { AgentPrivateAssets } from "./private-assets";

type Purpose = "vision" | "transcription" | "generation";
const labels = {
  vision: "视觉查看",
  transcription: "图片转写",
  generation: "参考图生成",
};
export type AgentImageReader = (
  ref: string,
  context: ToolCallContext,
  target: { purpose: Purpose; position?: string }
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
function permissions(agent: ChatAgent, asset: AgentAsset, purpose: Purpose) {
  const group = effectiveAssetGroup(asset, agent);
  const ids = agent.assetImageAccess?.find((rule) => rule.group === group)?.[
    purpose
  ];
  return Array.isArray(ids) ? ids : [];
}

/** 只在本次工具调用中保留读取依据。渠道重试、切换时按当前授权复核。 */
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
      purpose: Purpose;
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
  const read: AgentImageReader = async (
    ref,
    context,
    { purpose, position }
  ) => {
    const agent = await current(context);
    const asset =
      /^agent-asset:\/\/self\/[^/]+\/[^/]+$/.test(ref) &&
      resolveAgentAssetRef(ref, agent);
    if (!asset || !asset.entryId || asset.type !== "image")
      denied("未找到当前角色的图片，请用 query_assets 重新查询地址");
    if (!permissions(agent, asset, purpose).length)
      denied(
        `请在角色资产管理中为「${asset.id}」所在分组授权${labels[purpose]}`
      );
    const data = await files
      .readImage(agent.id, asset, context.signal)
      .catch(() => {
        context.signal.throwIfAborted();
        throw new ToolRuntimeError(
          "AGENT_IMAGE_UNAVAILABLE",
          "角色图片无法读取，请检查文件和图片格式"
        );
      });
    const items = reads.get(context) ?? [];
    items.push({
      ref,
      entryId: asset.entryId,
      path: asset.path,
      purpose,
      position,
    });
    reads.set(context, items);
    return {
      type: "image",
      id: `agent-asset-entry://${encodeURIComponent(agent.id)}/${encodeURIComponent(asset.entryId)}`,
      name: asset.id,
      ...data,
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
        if (
          profile.type === "virtual" ||
          !permissions(agent, asset, item.purpose).includes(profile.id)
        )
          denied(
            `${prefix}「${asset.id}」所在分组未授权「${profile.name}」用于${labels[item.purpose]}`
          );
      }
    };
  }
  return { read, guard };
}
