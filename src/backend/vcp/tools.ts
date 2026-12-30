// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import type { ApprovalConversationContext } from "../../shared/chat/approval-context";
import {
  MEDIA_AGENT_TOOL_ID,
  MEDIA_CANCEL,
  MEDIA_GENERATE,
  MEDIA_TASK_STATUS,
  isChatMediaMethod,
} from "../../shared/runtime/media-generation";
import { SKILL_AGENT_TOOL_ID } from "../../shared/runtime/skills";
import { AGENT_ASSET_TOOL } from "../../shared/runtime/agent-assets";
import { AGENT_MANAGEMENT_TOOL_ID } from "../agents/agent-tool";
import type {
  ToolAgentReference,
  ToolTaskOwner,
} from "../../shared/runtime/tools";
import { assertArguments, ToolRuntimeError } from "../tools/types";
import type { BackendToolRuntime } from "../tools/runtime";
import type { VcpToolCommand } from "../../shared/vcp/tools";
import { readVcpDistributedConfig } from "./config";
import { transferSourceLabel } from "../../shared/file-operator/transfers";
export interface VcpCallbackCaller {
  agent: Pick<ToolAgentReference, "id">;
  owner: ToolTaskOwner;
  referenceMediaAssetIds?: readonly string[];
  recentUserMessage?: string;
  conversation?: ApprovalConversationContext;
}
export type VcpImageResultProjection = (
  value: unknown,
  signal: AbortSignal,
  readText: (path: string) => Promise<string>,
  method: string
) => Promise<{
  value: unknown;
  assetIds: string[];
}>;

export interface VerifiedVcpCallback extends VcpCallbackCaller {
  projectImageResult?: VcpImageResultProjection;
  signal: AbortSignal;
  assertActive(): void;
}
export const requiresVcpAgentContext = (toolId: string, method: string) =>
  toolId === SKILL_AGENT_TOOL_ID ||
  toolId === AGENT_MANAGEMENT_TOOL_ID ||
  toolId === AGENT_ASSET_TOOL ||
  toolId === MEDIA_AGENT_TOOL_ID ||
  isChatMediaMethod(toolId, method);
export class BackendVcpTools {
  constructor(
    private root: string,
    private tools: BackendToolRuntime,
    private lifetimeMs = 115000
  ) {}
  async submit(value: unknown, callback?: VerifiedVcpCallback) {
    assertArguments(value);
    const input = value as unknown as VcpToolCommand;
    if (
      Object.keys(value).some(
        (key) => !["toolId", "method", "args", "source"].includes(key)
      ) ||
      [input.toolId, input.method].some(
        (v) => typeof v !== "string" || !v || v.length > 256
      ) ||
      !input.source ||
      [input.source.serverId, input.source.requestId].some(
        (v) => typeof v !== "string" || !v || v.length > 4096
      )
    )
      throw new ToolRuntimeError("VCP_REQUEST_INVALID", "VCP 工具请求参数无效");
    assertArguments(input.args);
    assertArguments(input.source);
    if (
      Object.keys(input.source).some(
        (key) => !["serverId", "requestId"].includes(key)
      ) ||
      input.source.requestId.length > 256
    )
      throw new ToolRuntimeError("VCP_REQUEST_INVALID", "VCP 工具来源无效");
    const command = structuredClone(input);
    const catalog = await this.tools.registry.describe();
    const tool =
      catalog.find((x) => x.id === command.toolId) ??
      catalog.find((x) => x.id === command.toolId.replace(/_/g, "-"));
    if (!tool || tool.id.startsWith("vcp:"))
      throw new ToolRuntimeError(
        "TOOL_NOT_FOUND",
        "工具尚未接入后台：" + command.toolId
      );
    const method = tool.methods.find(
      (x) =>
        x.name === command.method ||
        x.protocolConfig?.vcpCommand?.trim() === command.method
    );
    const wantsAsync =
      command.args.async === true || command.args.async === "true";
    if (
      !method ||
      (tool.id === MEDIA_AGENT_TOOL_ID &&
        (method.name === MEDIA_CANCEL ||
          (method.name === MEDIA_GENERATE &&
            wantsAsync &&
            command.args.kind !== "image"))) ||
      method.requiresVisualPreview ||
      !(method.agentCallable || method.distributedExposed)
    )
      throw new ToolRuntimeError(
        "METHOD_NOT_ALLOWED",
        "工具方法未开放分布式调用"
      );
    const requiresAgent = requiresVcpAgentContext(tool.id, method.name);
    const agent = requiresAgent ? callback?.agent : undefined;
    if (requiresAgent && !agent)
      throw new ToolRuntimeError(
        "VCP_AGENT_CONTEXT_REQUIRED",
        `${tool.name}调用需要 AIO 会话授权，请从已授权的角色发起，并确认 VCP 服务端支持回调授权`
      );
    let allowAsyncMedia = false;
    const server = transferSourceLabel(command.source.serverId);
    const authorize = async () => {
      const config = await readVcpDistributedConfig(this.root);
      if (requiresAgent) callback!.assertActive();
      const exposed = (name: string) => {
        const id = `${tool.id}:${name}`;
        return (
          !config.disabledToolIds?.includes(id) &&
          (config.autoRegisterTools !== false ||
            !!config.exposedToolIds?.includes(id))
        );
      };
      const pair =
        tool.id === MEDIA_AGENT_TOOL_ID &&
        /^wss?:\/\//.test(server) &&
        exposed(MEDIA_GENERATE) &&
        exposed(MEDIA_TASK_STATUS);
      if (
        allowAsyncMedia &&
        !pair &&
        (method.name === MEDIA_TASK_STATUS || wantsAsync)
      )
        throw new ToolRuntimeError(
          "VCP_METHOD_NOT_EXPOSED",
          "节点的异步生图授权已变更"
        );
      allowAsyncMedia = pair;
      const current = this.tools.registry.list().find((x) => x.id === tool.id);
      if (!current?.enabled)
        throw new ToolRuntimeError("TOOL_DISABLED", "工具已停用");
      if (!(
        current.methods.find((x) => x.name === method.name)?.agentCallable ||
        current.methods.find((x) => x.name === method.name)?.distributedExposed
      ))
        throw new ToolRuntimeError(
          "METHOD_NOT_ALLOWED",
          "工具方法已停止分布式调用"
        );
      if (!exposed(method.name))
        throw new ToolRuntimeError(
          "VCP_METHOD_NOT_EXPOSED",
          "工具方法尚未暴露或已关闭分布式调用"
        );
    };
    return this.tools.submitDistributed(
      {
        operationId:
          "vcp-" +
          createHash("sha256")
            .update(
              JSON.stringify([
                command.source.serverId,
                command.source.requestId,
              ])
            )
            .digest("hex"),
        toolId: tool.id,
        method: method.name,
        args: command.args,
      },
      {
        identity: {
          ...command.source,
          ...(agent
            ? {
                agent: agent.id,
                generation: callback!.owner.generationId,
              }
            : {}),
        },
        ...(agent
          ? {
              agent,
              owner: callback!.owner,
              referenceMediaAssetIds: callback!.referenceMediaAssetIds,
              recentUserMessage: callback!.recentUserMessage,
              conversation: callback!.conversation,
            }
          : {}),
        source: {
          kind: "vcp",
          server,
          requestId: command.source.requestId,
        },
        get allowAsyncMedia() {
          return allowAsyncMedia;
        },
        timeoutMs: this.lifetimeMs,
        authorize,
      }
    );
  }
}
