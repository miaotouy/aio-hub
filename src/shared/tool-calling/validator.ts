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

import type { ToolDescriptor } from "../runtime/tools";
import type { ParsedToolRequest } from "../../tools/tool-calling/types";

/** A projection hint for the UI; Bun repeats admission and method validation. */
export function validateToolRequest(
  request: ParsedToolRequest,
  getTool: (id: string) => ToolDescriptor | undefined
): ParsedToolRequest {
  if (request.validation && !request.validation.isValid) return request;
  const tool = getTool(request.toolId);
  const method = tool?.methods.find(
    (method) => method.name === request.methodName
  );
  const error = !tool
    ? `工具“${request.toolId}”尚未接入后台，请调整工具绑定或稍后重试`
    : !tool.enabled
      ? `工具“${tool.name}”已停用，请在工具设置中启用`
      : !method?.agentCallable
        ? `方法“${request.methodName}”未开放给智能体调用`
        : undefined;
  return error
    ? {
        ...request,
        validation: { isValid: false, reason: error, errors: [error] },
      }
    : request;
}
