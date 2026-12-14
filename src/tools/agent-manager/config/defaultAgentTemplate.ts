// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import guide from "@/config/agent-presets/agent-config-wizard";
import { presetOrigin } from "../services/presetUpdates";

/** First-use chat setup uses the same guide as the preset picker. */
export function createDefaultAgentTemplate() {
  return {
    ...structuredClone(guide),
    presetOrigin: presetOrigin({ id: "agent-config-wizard", ...guide }),
  };
}
