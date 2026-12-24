// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { unavailableTool } from "./unavailable";
import { skillBinding } from "../../shared/skills/agent-access";
import {
  SKILL_AGENT_TOOL_ID,
  SKILL_MANAGEMENT_TOOL_ID,
  type SkillCatalogEntry,
} from "../../shared/runtime/skills";
import { isToolId } from "../../shared/runtime/tool-id";
import type {
  ToolAgentReference,
  ToolDescriptor,
  ToolRuntimeRpc,
} from "../../shared/runtime/tools";
import type { ChatAgent } from "../../shared/agents/types";
import type { ToolDefinitionInput } from "../../shared/tool-calling/protocol";
import { applyToolMethodOverride } from "../../shared/tool-calling/native-declarations";
import {
  generateVcpToolDefinitions,
  generateVcpUsageInstructions,
} from "../../shared/tool-calling/vcp-definitions";
import {
  admitAgentSnapshot,
  isAgentMethodEnabled,
  resolveSavedAgent,
  validateAgentReference,
  type ToolAgentRepository,
} from "./agent-policy";
import { assertArguments, ToolRuntimeError } from "./types";
import type { BackendToolRegistry } from "./registry";
import type { BackendToolRuntime } from "./runtime";

type Selection = { includeToolIds?: string[]; sessionId?: string };
function validateSelection(input: Selection) {
  if (
    input.includeToolIds !== undefined &&
    (!Array.isArray(input.includeToolIds) ||
      input.includeToolIds.length > 1000 ||
      input.includeToolIds.some((id) => !isToolId(id)))
  )
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "工具列表无效，请重新选择");
}
function enabled(
  flags: Record<string, boolean>,
  id: string,
  fallback: boolean
): boolean {
  return Object.prototype.hasOwnProperty.call(flags, id) ? flags[id] : fallback;
}
function extensionEnabled(agent: ChatAgent, id: string): boolean {
  const config = agent.extensionConfig;
  if (!config?.enabled) return false;
  if (
    typeof config.defaultExtensionEnabled !== "boolean" ||
    !config.extensionToggles ||
    Object.values(config.extensionToggles).some(
      (value) => typeof value !== "boolean"
    )
  )
    throw new ToolRuntimeError(
      "INVALID_AGENT_POLICY",
      "环境扩展配置无效，请重新保存智能体"
    );
  return enabled(config.extensionToggles, id, config.defaultExtensionEnabled);
}
/** Accepted Agent and registry snapshot, shared by all macros in one assembly. */
export class BackendToolDiscovery {
  constructor(
    private agents: ToolAgentRepository,
    private registry: BackendToolRegistry,
    private runtime: BackendToolRuntime
  ) {}
  async createScope(reference: ToolAgentReference, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const agent = await resolveSavedAgent(this.agents, reference);
    signal?.throwIfAborted();
    const { policy, agent: admission } = admitAgentSnapshot(agent);
    const catalog = await this.registry.describe(undefined, signal);
    const protocol = agent.toolCallConfig!.protocol || "vcp";
    const access = admission.skills;
    const hasSkillTool =
      policy.enabled &&
      enabled(
        policy.toolToggles,
        SKILL_AGENT_TOOL_ID,
        policy.defaultToolEnabled
      ) &&
      catalog.some(
        (tool) =>
          tool.id === SKILL_AGENT_TOOL_ID && tool.enabled && tool.methods.length
      );
    const bound =
      hasSkillTool &&
      Object.keys(access?.bindings ?? {}).some((id) =>
        skillBinding(access, id)
      );
    const skills = bound
      ? (
          (await this.runtime.query(
            SKILL_MANAGEMENT_TOOL_ID,
            "get_skill_agent_catalog",
            {}
          )) as unknown as SkillCatalogEntry[]
        ).filter((skill) => skillBinding(access, skill.name))
      : [];
    signal?.throwIfAborted();
    function skillMethodAvailable(method: string): boolean {
      if (!hasSkillTool) return false;
      if (method === "skill_create") return access?.allowCreate === true;
      if (method === "skill_update")
        return (
          access?.allowUpdate === true &&
          skills.some((skill) => skill.source === "user")
        );
      return skills.length > 0;
    }
    const assertProtocol = () => {
      if (protocol !== "vcp")
        throw new ToolRuntimeError(
          "UNSUPPORTED_PROTOCOL",
          "工具调用协议尚未接入：" + protocol
        );
    };
    const select = (options: Selection): ToolDescriptor[] => {
      validateSelection(options);
      signal?.throwIfAborted();
      return catalog.filter((tool) => tool.enabled);
    };
    // Explicit directory queries report unavailable IDs; saved prompt macros use the live subset.
    const assertRequestedAvailable = (options: Selection) => {
      for (const id of options.includeToolIds ?? []) {
        const tool = catalog.find((tool) => tool.id === id);
        if (!tool) throw unavailableTool(id);
        if (!tool.enabled)
          throw new ToolRuntimeError(
            "TOOL_DISABLED",
            "工具已停用：" + tool.name
          );
      }
    };
    let visualPreview = false;
    let canvasDraftOwner = "";
    const getToolDefinitions = (
      options: Selection = {},
      history = false
    ): ToolDefinitionInput[] => {
      const available = select(options);
      const explicit = options.includeToolIds?.length
        ? new Set(options.includeToolIds)
        : undefined;
      if (!policy.enabled && !explicit) return [];
      const canSave =
        enabled(
          policy.toolToggles,
          "aio-file-operator",
          policy.defaultToolEnabled
        ) &&
        available.some(
          (t) =>
            t.id === "aio-file-operator" &&
            t.methods.some((m) => m.name === "write" && m.agentCallable)
        ) &&
        isAgentMethodEnabled(policy, "aio-file-operator", "write");
      const activity = isAgentMethodEnabled(
        policy,
        "sub-agent",
        "get_task_activity"
      );
      const mergeStatus =
        !history &&
        activity &&
        isAgentMethodEnabled(policy, "sub-agent", "get_task_status") &&
        !agent.toolCallConfig?.overrides?.["sub-agent:get_task_activity"]
          ?.enabled &&
        !agent.toolCallConfig?.overrides?.["sub-agent:get_task_status"]
          ?.enabled;
      return available
        .filter((tool) =>
          explicit
            ? explicit.has(tool.id)
            : enabled(policy.toolToggles, tool.id, policy.defaultToolEnabled)
        )
        .map((tool) => {
          const override = agent.toolCallConfig!.overrides?.[tool.id];
          const descriptionOverride =
            override?.enabled && override.description !== tool.description
              ? override.description
              : undefined;
          return {
            toolId: tool.id,
            toolName: override?.enabled
              ? override.displayName || tool.name
              : tool.name,
            toolDescription: override?.enabled
              ? override.description || tool.description
              : tool.description,
            methods: tool.methods
              .filter(
                (method) =>
                  method.agentCallable === true &&
                  !(
                    mergeStatus &&
                    tool.id === "sub-agent" &&
                    method.name === "get_task_activity"
                  ) &&
                  (visualPreview || !method.requiresVisualPreview) &&
                  (tool.id !== SKILL_AGENT_TOOL_ID ||
                    skillMethodAvailable(method.name)) &&
                  isAgentMethodEnabled(policy, tool.id, method.name)
              )
              .map((method) => {
                const override =
                  agent.toolCallConfig!.overrides?.[
                    `${tool.id}:${method.name}`
                  ];
                const visible = applyToolMethodOverride(
                  method,
                  override,
                  descriptionOverride
                );
                if (
                  tool.id === "sub-agent" &&
                  method.name === "get_task_status" &&
                  !activity
                )
                  visible.parameters = visible.parameters.filter(
                    (p) => p.name !== "activity"
                  );
                if (
                  !canSave &&
                  [
                    "aio-file-operator",
                    "web-distillery",
                    "agent-assets",
                  ].includes(tool.id)
                )
                  visible.parameters = visible.parameters.filter(
                    (p) => p.name !== "saveResult"
                  );
                if (
                  tool.id === "agent-assets" &&
                  !history &&
                  method.name === "collect_asset" &&
                  !override?.enabled
                )
                  visible.parameters = visible.parameters.filter(
                    (p) => p.name !== "asset_id"
                  );
                return visible;
              }),
          };
        });
    };
    return {
      agent: structuredClone(agent),
      getKnownToolMethods() {
        return catalog.flatMap((tool) =>
          tool.methods
            .filter((method) => method.agentCallable)
            .map((method) => ({ toolId: tool.id, method: method.name }))
        );
      },
      getSkillList(): string {
        signal?.throwIfAborted();
        if (
          !isAgentMethodEnabled(policy, SKILL_AGENT_TOOL_ID, "skill_get") ||
          !skills.length
        )
          return "";
        return [
          "## 可用技能",
          "需要完整说明时调用 skill_get。",
          ...skills.map(
            (skill) =>
              `- ${skill.name}：${skill.description.trim().split(/\r?\n/)[0].slice(0, 300)}`
          ),
        ].join("\n");
      },
      assertRequestedAvailable,
      getToolDefinitions,
      setVisualPreview(enabled: boolean, owner = "") {
        visualPreview = enabled;
        canvasDraftOwner = owner;
      },
      generatePrompt(options: Selection = {}): string {
        assertProtocol();
        return generateVcpToolDefinitions(getToolDefinitions(options));
      },
      getInstructions(): string {
        signal?.throwIfAborted();
        assertProtocol();
        return generateVcpUsageInstructions();
      },
      getAgentContexts: async (
        options: Selection = {},
        executionSignal?: AbortSignal
      ): Promise<string> => {
        const lifetime = new AbortController();
        const activeSignal = AbortSignal.any([
          lifetime.signal,
          ...(signal ? [signal] : []),
          ...(executionSignal ? [executionSignal] : []),
        ]);
        activeSignal?.throwIfAborted();
        const available = select(options);
        const explicit = new Set(options.includeToolIds ?? []);
        const selected = available.filter(
          (tool) =>
            tool.hasContext &&
            (explicit.has(tool.id) ||
              (policy.enabled &&
                enabled(
                  policy.toolToggles,
                  tool.id,
                  policy.defaultToolEnabled
                )) ||
              extensionEnabled(agent, tool.id))
        );
        // Each provider holds a registry lease. A failure rejects the assembly;
        // configured context cannot disappear while the model is still sent.
        try {
          const contexts = await Promise.all(
            selected.map(async (tool) => {
              const value = await this.runtime.getContext(
                tool.id,
                tool.id === "web-canvas"
                  ? { ...policy.toolSettings?.[tool.id], canvasDraftOwner }
                  : (policy.toolSettings?.[tool.id] ?? {}),
                activeSignal,
                options.sessionId,
                tool.id === "process" &&
                  selected.some((t) => t.id === "aio-file-operator")
              );
              return value.trim()
                ? `<context_provider id="${tool.id}">\n${value.trim()}\n</context_provider>`
                : "";
            })
          );
          activeSignal?.throwIfAborted();
          const content = contexts.filter(Boolean);
          return content.length
            ? ["## 环境与工具上下文", ...content].join("\n\n")
            : "";
        } finally {
          lifetime.abort();
        }
      },
    };
  }
  async describe(input: ToolRuntimeRpc["tools.describeAgent"]["params"]) {
    assertArguments(input);
    if (
      Object.keys(input).some(
        (key) => !["agent", "kind", "includeToolIds", "sessionId"].includes(key)
      ) ||
      (input.sessionId !== undefined &&
        (input.kind !== "context" ||
          typeof input.sessionId !== "string" ||
          !input.sessionId ||
          input.sessionId.length > 1024)) ||
      !["definitions", "context"].includes(input.kind)
    )
      throw new ToolRuntimeError(
        "INVALID_ARGUMENTS",
        "请选择工具定义或运行上下文"
      );
    validateSelection(input);
    input = structuredClone(input);
    validateAgentReference(input.agent);
    const scope = await this.createScope({ id: input.agent.id });
    scope.assertRequestedAvailable(input);
    const text =
      input.kind === "definitions"
        ? scope.generatePrompt(input)
        : await scope.getAgentContexts(input);
    return {
      agent: { id: scope.agent.id, revision: scope.agent.repositoryRevision! },
      text,
    };
  }
}
