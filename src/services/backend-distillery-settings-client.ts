// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type {
  DistillerySettingsSnapshot,
  DistillerySettingsSave,
} from "@/shared/web-distillery/settings";
/** Direct settings RPC keeps API keys outside durable tool arguments and history. */
export const distillerySettingsClient = {
  read: () =>
    backgroundJsRuntimeBridge.call<DistillerySettingsSnapshot>(
      "distillerySettings.read",
      null
    ),
  save: (command: DistillerySettingsSave) =>
    backgroundJsRuntimeBridge.call<{ revision: string }>(
      "distillerySettings.save",
      JSON.parse(JSON.stringify(command))
    ),
};
