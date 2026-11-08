// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { EnvExampleParseResult } from "../skills/env-example";
export interface SkillEnvironmentSnapshot {
  variables: Record<string, string>;
  example: EnvExampleParseResult;
  exists: boolean;
  revision: string;
}
