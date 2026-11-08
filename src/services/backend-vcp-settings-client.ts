// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type {
  VcpSettingsScope,
  VcpSettingsSnapshot,
  VcpSettingsSave,
} from "@/shared/vcp/settings";
/** Settings requests bypass durable tool arguments/history, which must never retain VCP keys. */
export function createVcpSettingsClient<S extends VcpSettingsScope>(scope: S) {
  return {
    read: () =>
      backgroundJsRuntimeBridge.call<VcpSettingsSnapshot<S>>(
        "vcpSettings.read",
        { scope }
      ),
    save: (command: Omit<VcpSettingsSave<S>, "scope">) =>
      backgroundJsRuntimeBridge.call<{ revision: string }>("vcpSettings.save", {
        ...command,
        scope,
      }),
  };
}
