// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createFileOperatorSettingsClient } from "../shared/file-operator/settings";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const fileOperatorSettingsClient = createFileOperatorSettingsClient({
  call: (method, payload) => backgroundJsRuntimeBridge.call(method, payload),
});
