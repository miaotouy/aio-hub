// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  ASSET_QUERY_COMMANDS,
  ASSET_TASK_COMMANDS,
  type AssetManagementRequest,
} from "../../shared/runtime/assets";
import { assertArguments } from "../../backend/tools/types";
/** A private, allowlisted host port while the native catalog still owns files and backup transactions. */
export type AssetManagementPort = (
  request: AssetManagementRequest
) => Promise<unknown>;
export function assetManagementRequest(value: unknown): AssetManagementRequest {
  assertArguments(value);
  if (
    Object.keys(value).some((key) => key !== "command" && key !== "args") ||
    typeof value.command !== "string" ||
    ![...ASSET_QUERY_COMMANDS, ...ASSET_TASK_COMMANDS].includes(
      value.command as AssetManagementRequest["command"]
    )
  )
    throw new Error("资产管理请求无效");
  assertArguments(value.args);
  return value as unknown as AssetManagementRequest;
}
