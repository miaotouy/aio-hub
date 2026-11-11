// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { toolCatalog } from "@/services/tool-catalog";
import { parseToolRequests } from "./parser";
import { executeToolRequests } from "./executor";
import { validateToolRequest } from "../../../shared/tool-calling/validator";
import { createToolCallCycle } from "../../../backend/tool-calling/cycle";
export { formatResultsForContext } from "../../../backend/tool-calling/cycle";
export type { ToolCallEngineOptions } from "../../../backend/tool-calling/cycle";
/** Renderer catalog and observation adapter for the shared production cycle. */
export const processToolCallCycle = createToolCallCycle({
  parseRequests: parseToolRequests,
  refresh: () => toolCatalog.refresh(),
  validateRequest: (request) =>
    validateToolRequest(request, (id) => toolCatalog.get(id)),
  executeRequests: executeToolRequests,
});
