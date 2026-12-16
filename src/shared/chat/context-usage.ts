// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

export type InputCategory =
  | "preset"
  | "user"
  | "assistant"
  | "summary"
  | "tools"
  | "exchange"
  | "memory"
  | "environment"
  | "recall"
  | "worldbook"
  | "media"
  | "other";
export type InputBreakdown = Partial<Record<InputCategory, number>>;
/** One model call. Local input shares stay independent of provider calibration. */
export interface RequestContextUsage {
  breakdown: InputBreakdown;
  input: number;
  output: number;
  inputReported?: boolean;
  outputReported?: boolean;
}
