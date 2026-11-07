// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { createModuleLogger } from "./logger";
import { createTextDecoder } from "./encoding-core";
export const { smartDecode } = createTextDecoder(
  createModuleLogger("utils/encoding")
);
