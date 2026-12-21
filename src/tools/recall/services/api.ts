// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { invoke } from "@/platform/native/core";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { useRecallCollectionStore } from "../stores/recallCollectionStore";
import * as pipeline from "./retrievalPipeline";
import { createRecallApi } from "../../../backend/recall/api-runtime";
export const { search, loadBaseMeta, clearRetrievalCache } = createRecallApi({
  invoke,
  logger: createModuleLogger("recall/api"),
  errorHandler: createModuleErrorHandler("recall/api"),
  pipeline,
  getSnapshot: () => useRecallCollectionStore(),
});
