// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createModuleLogger } from "@/utils/logger";
import { searchWithCache, getEntries, loadBaseMeta } from "../services/api";
import { createPlaceholderRetrieval } from "../../../backend/recall/placeholder-runtime";
export const { resolvePlaceholderRetrieval } = createPlaceholderRetrieval({
  logger: createModuleLogger("recall/placeholder-retrieval"),
  searchWithCache,
  getEntries,
  loadBaseMeta,
});
