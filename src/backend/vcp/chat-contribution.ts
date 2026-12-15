// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { vcpHttpBase } from "../../shared/vcp/emoticons";
import { randomUUID } from "node:crypto";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import type { ToolRuntimeRpc } from "../../shared/runtime/tools";
import {
  VCP_CONTEXT_TOOL_ID,
  VCP_ENVIRONMENT_SOURCE,
  readVcpEnvironmentConfig,
  VCP_MEMORY_SOURCE,
  VCP_MODULE_ID,
  readVcpMemoryConfig,
} from "../../shared/vcp/agent-contribution";
import {
  createVcpContextProcessor,
  VcpAnalysisCache,
} from "./context-processor";
import type { BackendServices } from "../services";
import type { ChatModuleContribution } from "../chat/module-contributions";

// One bounded analysis cache per backend; each generation still owns its processor.
const analysisCaches = new WeakMap<
  Pick<BackendServices, "call">,
  VcpAnalysisCache
>();

export function createVcpChatContribution(
  backend: Pick<BackendServices, "call">,
  wsUrl = ""
): ChatModuleContribution {
  let analysisCache = analysisCaches.get(backend);
  if (!analysisCache) {
    analysisCache = new VcpAnalysisCache();
    analysisCaches.set(backend, analysisCache);
  }
  return {
    sources: [
      {
        id: VCP_ENVIRONMENT_SOURCE,
        generate(agent) {
          const config = readVcpEnvironmentConfig(
            agent.moduleConfig?.[VCP_MODULE_ID]
          );
          if (!config.enabled) return "";
          // Resolve only the VCP connector slots. VCP expands the resulting category and its other macros.
          return config.template.replace(
            /\{\{\s*(vcp_image_base|vcp_emoticons|vcp_emoticons_dir)\s*\}\}/g,
            (_, key) => {
              if (key === "vcp_image_base") return vcpHttpBase(wsUrl);
              if (!/^[^{}\r\n/\\]+$/.test(agent.name)) return "";
              const category = `${agent.name}表情包`;
              return key === "vcp_emoticons" ? `{{${category}}}` : category;
            }
          );
        },
      },
      {
        id: VCP_MEMORY_SOURCE,
        generate(agent) {
          const config = readVcpMemoryConfig(
            agent.moduleConfig?.[VCP_MODULE_ID]
          );
          return config.enabled ? config.directiveText : "";
        },
      },
    ],
    processors: [
      createVcpContextProcessor({
        analysisCache,
        async resolveContext(request, signal) {
          signal?.throwIfAborted();
          const tools = createBackendToolsClient({
            call: <M extends keyof ToolRuntimeRpc>(
              method: M,
              payload: ToolRuntimeRpc[M]["params"]
            ) =>
              backend.call(method, payload) as Promise<
                ToolRuntimeRpc[M]["result"]
              >,
          });
          const receipt = await tools.submit({
            operationId: `vcp-context-${randomUUID()}`,
            toolId: VCP_CONTEXT_TOOL_ID,
            method: "ResolveContext",
            args: { ...request },
          });
          try {
            const task = await tools.waitForTask(receipt.id, { signal });
            if (task.status !== "completed")
              throw new Error(task.error?.message ?? "VCP 上下文加载失败");
            return task.result;
          } finally {
            await tools.cancelAndDrain(receipt.id);
          }
        },
      }),
    ],
  };
}
