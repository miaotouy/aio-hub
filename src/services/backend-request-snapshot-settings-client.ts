// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createRequestSnapshotSettingsClient } from "@/shared/runtime/request-snapshot-settings";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const requestSnapshotSettingsClient =
  createRequestSnapshotSettingsClient({
    call: (method, payload) =>
      backgroundJsRuntimeBridge.call(
        method,
        JSON.parse(JSON.stringify(payload)),
        120000
      ),
  });
