// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { registerKnowledgeMacros } from "../../tools/llm-chat/macro-engine/macros/knowledge-runtime";
import os from "node:os";
import { version as applicationVersion } from "../../../package.json";
import type { BackendToolDiscovery } from "../tools/discovery";
import type { UserProfile } from "../../shared/user-profiles/types";
import type { ContextServicePorts } from "../../tools/llm-chat/core/pipeline/ports";
import { ContextDependencyError } from "../../tools/llm-chat/core/pipeline/errors";
import { createMacroRegistryRuntime } from "../../tools/llm-chat/macro-engine/runtime/registry";
import { createMacroProcessorClass } from "../../tools/llm-chat/macro-engine/runtime/processor";
import {
  createMacroProcessingFunctions,
  type MacroContextData,
} from "../../tools/llm-chat/macro-engine/runtime/processing";
import {
  MacroPhase,
  MacroType,
} from "../../tools/llm-chat/macro-engine/runtime/definitions";
import { registerRecallMacros } from "../../tools/llm-chat/macro-engine/macros/recall";
import { registerCoreMacros } from "../../tools/llm-chat/macro-engine/macros/core";
import { registerDateTimeMacros } from "../../tools/llm-chat/macro-engine/macros/datetime";
import { registerVariableMacros } from "../../tools/llm-chat/macro-engine/macros/variables";
import { registerFunctionMacros } from "../../tools/llm-chat/macro-engine/macros/functions";
import { registerAssetMacros } from "../../tools/llm-chat/macro-engine/macros/assets";
import { registerToolMacros } from "../../tools/llm-chat/macro-engine/macros/tools";
import {
  registerSystemMacros,
  type SystemMacroPorts,
} from "../../tools/llm-chat/macro-engine/macros/system";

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
    discovery?: DiscoveryScope;
    userProfile: UserProfile | null;
    signal?: AbortSignal;
    system?: SystemMacroPorts;
    listKnowledgeLibraries?(
      signal?: AbortSignal
    ): Promise<import("../../tools/knowledge-base/types").KnowledgeLibrary[]>;
  }
) {
  const { logger, errorHandler, discovery } = options;
  const lifetime = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, lifetime.signal])
    : lifetime.signal;
  signal.throwIfAborted();
  const { getMacroRegistry } = createMacroRegistryRuntime({
    logger,
    wrapRegistryMap: (map) => map,
  });
  const registry = getMacroRegistry();
  registerCoreMacros(registry);
  registerDateTimeMacros(registry);
  registerVariableMacros(registry);
  registerFunctionMacros(registry);
  registerAssetMacros(registry);
  registerRecallMacros(registry);
  registerKnowledgeMacros(registry, {
    loadLibraries: () =>
      waitForOwnerOperation(() => {
        if (!options.listKnowledgeLibraries)
          throw new ContextDependencyError(
            "知识库目录服务尚未连接，请重启应用后重试"
          );
        return options.listKnowledgeLibraries(signal);
      }, signal),
  });
  registerSystemMacros(
    registry,
    options.system ?? createNodeSystemMacroPorts(logger)
  );
  const requireDiscovery = () => {
    if (!discovery)
      throw new ContextDependencyError("请先选择智能体，再使用工具相关宏");
    return discovery;
  };
  const selection = (
    input: Parameters<
      import("../../tools/llm-chat/macro-engine/macros/tools").ToolMacroPorts["generatePrompt"]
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
    return { includeToolIds: input.includeToolIds };
  };
  registerToolMacros(registry, {
    generatePrompt: (input) =>
      requireDiscovery().generatePrompt(selection(input)),
    getInstructions: () => {
      signal.throwIfAborted();
      return requireDiscovery().getInstructions();
    },
    getAgentContexts: (input) =>
      requireDiscovery().getAgentContexts(selection(input), signal),
  });
  // These services retain their Renderer owners until their respective domain
  // batches land. Register explicit failures so configured context stays visible.
  for (const [name, label] of [["cssvar", "主题变量"]]) {
    registry.register({
      name,
      description: label,
      type: MacroType.VALUE,
      phase: MacroPhase.SUBSTITUTE,
      acceptsArgs: true,
      priority: 100,
      supported: true,
      contextFree: false,
      execute: async () => {
        throw new ContextDependencyError(
          label + "宏正在迁移，请在该能力接入后台后重试"
        );
      },
    });
  }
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
    dispose: () => lifetime.abort(),
  };
}
