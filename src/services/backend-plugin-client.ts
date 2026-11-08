// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type {
  PluginManagementRpc,
  PluginSettingsSave,
  PluginStatesSave,
} from "../shared/runtime/plugins";
function call<M extends keyof PluginManagementRpc>(
  method: M,
  params: PluginManagementRpc[M]["params"]
) {
  return backgroundJsRuntimeBridge.call<PluginManagementRpc[M]["result"]>(
    method,
    params
  );
}
export const backendPluginClient = {
  readRuntime: () => call("plugins.readRuntime", null),
  refreshRuntime: () => call("plugins.refreshRuntime", null),
  catalog: () => call("plugins.catalog", null),
  readSettings: (id: string) => call("plugins.readSettings", { id }),
  saveSettings: (command: PluginSettingsSave) =>
    call("plugins.saveSettings", command),
  readStates: () => call("plugins.readStates", null),
  saveStates: (command: PluginStatesSave) =>
    call("plugins.saveStates", command),
};
