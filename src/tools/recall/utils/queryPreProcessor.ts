// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createModuleLogger } from "@/utils/logger";
import {
  preprocessQuery as preprocess,
  type PreprocessOptions,
} from "../../../shared/recall/query-preprocessor";
export * from "../../../shared/recall/query-preprocessor";
const logger = createModuleLogger("recall/query-preprocessor");
export function preprocessQuery(
  query: string,
  options: PreprocessOptions = {}
) {
  return preprocess(query, { logger, ...options });
}
