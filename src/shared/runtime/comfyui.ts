// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export type AppValue = string | number | boolean;
export type AppInput = {
  label: string;
  kind: "image" | "text" | "integer" | "number" | "boolean" | "choice";
  initial: AppValue;
  options?: AppValue[];
  multiline?: boolean;
  min?: number;
  max?: number;
  step?: number;
};
export type ComfyApp = {
  id: string;
  port: number;
  name: string;
  inputs: AppInput[];
};
export type AppCandidate = {
  id: string;
  name: string;
  created: number;
  count: number;
  issue: string;
};
