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

import type { ToolCallingProtocol } from "../../../shared/tool-calling/protocol";
import type { ParsedToolRequest } from "../../../shared/tool-calling/types";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { toolCatalog } from "@/services/tool-catalog";

const logger = createModuleLogger("tool-calling/parser");
const errorHandler = createModuleErrorHandler("tool-calling/parser");

/**
 * 从完整的 assistant 回复文本中解析工具调用请求
 */
export function parseToolRequests(
  fullText: string,
  protocol: ToolCallingProtocol
): ParsedToolRequest[] {
  if (!fullText) {
    return [];
  }

  try {
    const requests = protocol.parseToolRequests(fullText);

    for (const request of requests) {
      const method = toolCatalog
        .get(request.toolId)
        ?.methods.find((method) => method.name === request.methodName);
      if (method?.displayName) request.methodDisplayName = method.displayName;
    }

    logger.debug("工具请求解析完成", {
      protocol: protocol.id,
      requestCount: requests.length,
    });
    return requests;
  } catch (error) {
    errorHandler.error(error, "工具请求解析失败，已回退为空结果", {
      protocol: protocol.id,
      inputLength: fullText.length,
    });
    return [];
  }
}
