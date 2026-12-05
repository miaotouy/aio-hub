// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createModuleLogger } from "@/utils/logger";
import { createSessionLoader } from "../../../../backend/chat/pipeline/processors/session-loader";

import { getContextTokenCalculator } from "../context-utils/token-calculator";

export const sessionLoader = createSessionLoader({
  logger: createModuleLogger("primary:session-loader"),
  getContextTokenCalculator,
});
