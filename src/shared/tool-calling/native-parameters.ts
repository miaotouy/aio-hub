// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallConfig } from "../agents/types";
import { AGENT_ASSET_TOOL } from "../runtime/agent-assets";
import { isAssetInspection } from "../runtime/media-generation";
import type { ToolDefinitionInput } from "./protocol";

import { isAgentMethodEnabled, isRuleApproved } from "./method-policy";
import { methodDelivery } from "./native-directory";

/** Apply after role selection in both the backend catalog and the role editor. */
export function visibleToolMethods(
  tool: ToolDefinitionInput,
  config: ToolCallConfig | undefined,
  canSave: boolean,
  history = false
): ToolDefinitionInput {
  const { toolId, methods } = tool;
  const status =
    toolId === "sub-agent" && methods.find((m) => m.name === "get_task_status");
  const activity =
    toolId === "sub-agent" &&
    methods.find((m) => m.name === "get_task_activity");
  const merge =
    activity &&
    status &&
    !history &&
    !config?.overrides?.["sub-agent:get_task_activity"]?.enabled &&
    !config?.overrides?.["sub-agent:get_task_status"]?.enabled &&
    (!config?.formatMode ||
      config.formatMode === "text" ||
      methodDelivery(toolId, status, config) ===
        methodDelivery(toolId, activity, config));
  const hideSave =
    !canSave &&
    ["aio-file-operator", "web-distillery", "agent-assets"].includes(toolId);
  return {
    ...tool,
    methods: methods
      .filter((m) => !merge || m !== activity)
      .map((method) => {
        let hidden: string | undefined;
        if (method === status && !(merge || (history && activity)))
          hidden = "activity";
        else if (
          toolId === AGENT_ASSET_TOOL &&
          method.name === "collect_asset" &&
          !history &&
          !config?.overrides?.["agent-assets:collect_asset"]?.enabled
        )
          hidden = "asset_id";
        if (!hidden && !hideSave) return method;
        return {
          ...method,
          parameters: method.parameters.filter(
            (p) => p.name !== hidden && !(hideSave && p.name === "saveResult")
          ),
        };
      }),
  };
}

/** An inline roster discloses the same information as an approved list call. */
export function canShowDelegates(config?: ToolCallConfig) {
  const list = "sub-agent_list_available_agents";
  return (
    !!config?.enabled &&
    !!config.formatMode &&
    config.formatMode !== "text" &&
    config.maxIterations !== 1 &&
    config.methodDelivery?.[list] === "deferred" &&
    !config.overrides?.["sub-agent"]?.enabled &&
    !config.overrides?.["sub-agent:ask"]?.enabled &&
    !config.overrides?.["sub-agent:list_available_agents"]?.enabled &&
    (config.toolToggles?.["sub-agent"] ?? config.defaultToolEnabled) &&
    isAgentMethodEnabled(config, "sub-agent", "ask") &&
    isAgentMethodEnabled(config, "sub-agent", "list_available_agents") &&
    isRuleApproved(config, "sub-agent", "list_available_agents")
  );
}

/** Keep the registered parameters available for dispatch and text protocols. */
export function projectNativeParameters(
  tool: ToolDefinitionInput,
  config?: ToolCallConfig
): ToolDefinitionInput {
  if (config?.overrides?.[tool.toolId]?.enabled) return tool;
  return {
    ...tool,
    methods: tool.methods.map((method) => {
      if (
        method.bridgeNative !== undefined ||
        config?.overrides?.[`${tool.toolId}:${method.name}`]?.enabled
      )
        return method;
      if (
        tool.toolId === "sub-agent" &&
        method.name === "ask" &&
        tool.nativeDelegates?.length &&
        tool.nativeDelegates.length <= 4
      ) {
        return {
          ...method,
          description: [
            method.description,
            "可直接派给内置搭档：" +
              tool.nativeDelegates
                .map(
                  (t) => t.id + " " + t.name + " " + t.description.slice(0, 56)
                )
                .join("；"),
          ].join(" "),
        };
      }
      if (
        config?.nativeOrchestration &&
        tool.toolId === AGENT_ASSET_TOOL &&
        method.name === "query_assets"
      ) {
        return {
          ...method,
          description:
            method.description +
            " 返回 items:[{ref,group,name,type,description}]、total 和 next_offset，末页为 null。",
        };
      }
      if (tool.toolId === "comfyui" && method.name === "run_workflow") {
        return {
          ...method,
          parameters: method.parameters.map((p) =>
            p.name === "workflow"
              ? {
                  ...p,
                  description:
                    "新作业请照填查询结果里的 workflow 完整调用名。重取只传 run_id。",
                }
              : p
          ),
        };
      }
      if (
        tool.toolId === "media-generator:agent" &&
        method.name === "generate"
      ) {
        return {
          ...method,
          parameters: method.parameters.map((p) => {
            if (p.name === "model")
              return {
                ...p,
                description: "填写可用模型的完整标识，省略用该类型默认模型",
              };
            if (p.name === "params")
              return {
                ...p,
                description:
                  '按该模型的参数和限制填写，如 {"size":"1024x1024"}',
              };
            return p;
          }),
        };
      }
      if (isAssetInspection(tool.toolId, method.name)) {
        return {
          ...method,
          description:
            "查看图片、对比多图，或查看当前聊天中的音频或视频。多图按输入顺序编号；每次查看一个音频或视频时使用默认视图 auto。" +
            (config?.nativeOrchestration
              ? " info 按输入顺序返回 images:[{source,width,height,alpha,transparent_ratio}]，source 为原引用，alpha 为布尔值，transparent_ratio 为全透明像素占比 0–1。任一读取失败时整次报错。"
              : ""),
          parameters: method.parameters
            .filter(
              (parameter) => !["asset_id", "ref"].includes(parameter.name)
            )
            .map((parameter) =>
              parameter.name === "sources"
                ? {
                    ...parameter,
                    type: "string[]",
                    required: true,
                    description:
                      '1 至 12 张图片的角色素材地址、workspace:相对路径或聊天资产 ID，也可传单个聊天音视频资产 ID，如 ["音频ID"]。',
                  }
                : parameter
            ),
        };
      }
      if (tool.toolId === AGENT_ASSET_TOOL && method.name === "delete_assets") {
        return {
          ...method,
          description:
            "移除指定条目并保留 30 天。请从 query_assets 复制完整地址，单个也放进 refs。任一地址无效则整批保留。删除关联的跟随型预设附件需用户确认。",
          parameters: method.parameters
            .filter((parameter) => parameter.name !== "ref")
            .map((parameter) =>
              parameter.name === "refs"
                ? { ...parameter, required: true }
                : parameter
            ),
        };
      }
      return method;
    }),
  };
}
