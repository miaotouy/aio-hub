// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { resolveSearchLibraries } from "../../shared/knowledge/access";
import { AsyncOperationOwner } from "../../utils/asyncOperationOwner";
import { registerKnowledgeMacros } from "./macro-engine/macros/knowledge-runtime";
import os from "node:os";
import { version as applicationVersion } from "../../../package.json";
import type { BackendToolDiscovery } from "../tools/discovery";
import type { UserProfile } from "../../shared/user-profiles/types";
import type { ContextServicePorts } from "../../shared/chat/pipeline/ports";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import { createMacroRegistryRuntime } from "./macro-engine/runtime/registry";
import { createMacroProcessorClass } from "./macro-engine/runtime/processor";
import {
  createMacroProcessingFunctions,
  type MacroContextData,
} from "./macro-engine/runtime/processing";
import { registerCssVariableMacros } from "./macro-engine/macros/css-variables";
import { registerRecallMacros } from "./macro-engine/macros/recall";
import { registerCoreMacros } from "./macro-engine/macros/core";
import { registerDateTimeMacros } from "./macro-engine/macros/datetime";
import { registerVariableMacros } from "./macro-engine/macros/variables";
import { registerFunctionMacros } from "./macro-engine/macros/functions";
import { registerAssetMacros } from "./macro-engine/macros/assets";
import { registerToolMacros } from "./macro-engine/macros/tools";
import {
  registerSystemMacros,
  type SystemMacroPorts,
} from "./macro-engine/macros/system";

type DiscoveryScope = Awaited<ReturnType<BackendToolDiscovery["createScope"]>>;
/** Same platform/architecture vocabulary as the desktop host adapters. */
export function createNodeSystemMacroPorts(
  logger: ContextServicePorts["logger"]
): SystemMacroPorts {
  return {
    type: () =>
      (({ win32: "windows", darwin: "macos" }) as Record<string, string>)[
        os.platform()
      ] ?? os.platform(),
    version: os.release,
    arch: () =>
      (
        ({ x64: "x86_64", arm64: "aarch64", ia32: "x86" }) as Record<
          string,
          string
        >
      )[os.arch()] ?? os.arch(),
    platform: () =>
      (({ win32: "windows", darwin: "macos" }) as Record<string, string>)[
        os.platform()
      ] ?? os.platform(),
    hostname: async () => os.hostname(),
    locale: async () => Intl.DateTimeFormat().resolvedOptions().locale,
    getVersion: async () => applicationVersion,
    logger,
  };
}
/** One registry, accepted identity, and cancellation lifetime per assembly. */
export function createBackendMacroScope(
  options: ContextServicePorts & {
    themeVariables?: Readonly<Record<string, string>>;
    discovery?: DiscoveryScope;
    userProfile: UserProfile | null;
    signal?: AbortSignal;
    system?: SystemMacroPorts;
    workspacePath?: SystemMacroPorts["workspacePath"];
    getAssetAgent?(
      id: string
    ): Promise<import("../../shared/agents/types").ChatAgent | null>;
    listKnowledgeLibraries?(
      signal?: AbortSignal
    ): Promise<import("../../shared/knowledge/types").KnowledgeLibrary[]>;
  }
) {
  const { logger, errorHandler, discovery } = options;
  const owner = new AsyncOperationOwner(options.signal);
  const signal = owner.signal;
  signal.throwIfAborted();
  const { getMacroRegistry } = createMacroRegistryRuntime({
    logger,
    wrapRegistryMap: (map) => map,
  });
  const registry = getMacroRegistry();
  registerCoreMacros(
    registry,
    () =>
      discovery
        ?.getToolDefinitions()
        .some(
          (tool) =>
            tool.toolId === "aio-file-operator" &&
            tool.methods.some((method) => method.name === "render_preview")
        ) ?? false
  );
  registerDateTimeMacros(registry);
  registerVariableMacros(registry);
  registerFunctionMacros(registry);
  const { getAssetAgent } = options;
  registerAssetMacros(
    registry,
    getAssetAgent && ((id) => owner.observe(() => getAssetAgent(id)))
  );
  registerRecallMacros(registry);
  const loadLibraries = () =>
    owner.observe(() => {
      if (!options.listKnowledgeLibraries)
        throw new ContextDependencyError(
          "知识库目录服务尚未连接，请重启应用后重试"
        );
      return options.listKnowledgeLibraries(signal);
    });
  registerKnowledgeMacros(registry, { loadLibraries });
  registerSystemMacros(registry, {
    ...(options.system ?? createNodeSystemMacroPorts(logger)),
    workspacePath: options.workspacePath ?? options.system?.workspacePath,
  });
  const requireDiscovery = () => {
    if (!discovery)
      throw new ContextDependencyError("请先选择智能体，再使用工具相关宏");
    return discovery;
  };
  const selection = (
    input: Parameters<
      import("./macro-engine/macros/tools").ToolMacroPorts["generatePrompt"]
    >[0]
  ) => {
    signal.throwIfAborted();
    const discovery = requireDiscovery();
    if (
      input.agent.id !== discovery.agent.id ||
      (input.agent.expectedRevision !== undefined &&
        input.agent.expectedRevision !== discovery.agent.repositoryRevision)
    )
      throw new ContextDependencyError(
        "上下文中的智能体版本已变化，请重新组装请求"
      );
    return { includeToolIds: input.includeToolIds, sessionId: input.sessionId };
  };
  registerToolMacros(registry, {
    getSkillList: () => discovery?.getSkillList() ?? "",
    generatePrompt: (input) =>
      requireDiscovery().generatePrompt(selection(input)),
    getInstructions: () => {
      signal.throwIfAborted();
      return requireDiscovery().getInstructions();
    },
    getAgentContexts: (input) =>
      owner.observe(() =>
        requireDiscovery().getAgentContexts(selection(input), signal)
      ),
  });
  const themeVariables = { ...options.themeVariables };
  registerCssVariableMacros(registry, (name) => themeVariables[name] ?? "");
  const Processor = createMacroProcessorClass({
    logger,
    errorHandler,
    getRegistry: getMacroRegistry,
  });
  const processing = createMacroProcessingFunctions({ logger, errorHandler });
  const agent = discovery ? structuredClone(discovery.agent) : undefined;
  const userProfile = options.userProfile
    ? structuredClone(options.userProfile)
    : undefined;
  const buildMacroContext = (data: MacroContextData) => {
    signal.throwIfAborted();
    return processing.buildMacroContext({
      ...data,
      agent: structuredClone(agent),
      userProfile: userProfile ? structuredClone(userProfile) : undefined,
      signal,
    });
  };
  return {
    searchContext: {
      access: agent?.knowledgeAccess,
      resolveScope: (names?: string[]) =>
        resolveSearchLibraries(agent?.knowledgeAccess, names, loadLibraries),
    },
    buildMacroContext,
    processMacros: processing.processMacros,
    createMacroProcessor: () => new Processor(),
    async processText(
      text: string,
      data: Omit<MacroContextData, "agent" | "userProfile" | "signal"> = {}
    ) {
      return processing.processMacros(
        new Processor(),
        text,
        buildMacroContext(data)
      );
    },
    dispose: () => owner.dispose(),
  };
}
