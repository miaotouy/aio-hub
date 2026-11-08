// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { EventEmitter } from "node:events";
export interface UtilityWorker extends EventEmitter {
  postMessage(message: unknown): void;
  kill(): boolean;
  readonly pid?: number;
}
