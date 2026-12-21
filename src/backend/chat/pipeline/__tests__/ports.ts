// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ContextTokenPorts } from "../../../../shared/chat/pipeline/ports";

export const logger = { debug() {}, info() {}, warn() {}, error() {} };

// One token per character makes budget and separator costs deterministic.
const count = async (text: string) => ({
  count: text.length,
  isEstimated: false,
  tokenizerName: "fixture",
});
export const calculator = {
  calculateTokens: count,
  calculateMessageTokens: count,
};
export const tokenPorts: ContextTokenPorts = {
  logger,
  getContextTokenCalculator: () => calculator,
};
