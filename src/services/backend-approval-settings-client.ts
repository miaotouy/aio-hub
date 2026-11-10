// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type {
  ApprovalSettingsSave,
  ApprovalSettingsSnapshot,
} from "@/shared/runtime/approval-settings";
export const approvalSettingsClient = {
  read: () =>
    backgroundJsRuntimeBridge.call<ApprovalSettingsSnapshot>(
      "approvalSettings.read",
      null
    ),
  save: (command: ApprovalSettingsSave) =>
    backgroundJsRuntimeBridge.call<{ revision: string }>(
      "approvalSettings.save",
      JSON.parse(JSON.stringify(command))
    ),
};
