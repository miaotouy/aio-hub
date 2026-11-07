// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { toolCatalog } from "@/services/tool-catalog";
import { parseToolRequests } from "./parser";
import { executeToolRequests } from "./executor";
import { validateToolRequest } from "./validator";
import { createToolCallCycle } from "./cycle";
export { formatResultsForContext } from "./cycle";
export type { ToolCallEngineOptions } from "./cycle";
/** Renderer catalog and observation adapter for the shared production cycle. */
export const processToolCallCycle = createToolCallCycle({
  parseRequests: parseToolRequests,
  refresh: () => toolCatalog.refresh(),
  validateRequest: (request) =>
    validateToolRequest(request, (id) => toolCatalog.get(id)),
  executeRequests: executeToolRequests,
});
