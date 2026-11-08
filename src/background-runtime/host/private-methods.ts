// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ASSET_HOST_METHODS } from "../assets/private-protocol";
import { RECALL_BACKUP_HOST_METHOD } from "../recall/private-protocol";
export const PRIVATE_HOST_METHODS = [
  ...ASSET_HOST_METHODS,
  RECALL_BACKUP_HOST_METHOD,
] as const;
export type PrivateHostMethod = (typeof PRIVATE_HOST_METHODS)[number];
