// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { toolCatalog } from "@/services/tool-catalog";
import { useVcpRuntimeStore } from "../stores/vcpRuntimeStore";
export { BUILTIN_VCP_TOOLS } from "@/shared/vcp/manifests";
export function getExposableTools() {
  return toolCatalog
    .list()
    .filter((tool) => tool.enabled && !tool.id.startsWith("vcp:"))
    .map((tool) => ({
      toolId: tool.id,
      toolName: tool.name,
      toolDescription: tool.description,
      methods: tool.methods.filter(
        (method) =>
          !method.requiresVisualPreview &&
          (method.agentCallable || method.distributedExposed)
      ),
    }))
    .filter((tool) => tool.methods.length > 0);
}

export function useVcpDistributedNode() {
  const runtime = useVcpRuntimeStore();
  return { reregisterTools: () => runtime.command("registerTools") };
}
