// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { JsonSettingsRepository } from "../storage/json-document";
import { normalizeApprovalSettings } from "../../shared/runtime/approval-settings";

export class ApprovalSettingsRepository extends JsonSettingsRepository<
  ReturnType<typeof normalizeApprovalSettings>
> {
  constructor(root: string, changed?: () => void) {
    super({
      root,
      file: "decision-arbiter/channel.json",
      code: "APPROVAL_SETTINGS",
      label: "审批模型设置",
      normalize: normalizeApprovalSettings,
      changed,
    });
  }
}
