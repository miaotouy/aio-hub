// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type {
  ToolRuntimeSettings,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
export interface StoredToolTask {
  fingerprint: string;
  snapshot: ToolTaskSnapshot;
  admission?: import("./agent-policy").AgentToolAdmission;
}
export interface ToolRuntimeState {
  version: 1;
  settings: ToolRuntimeSettings;
  tasks: StoredToolTask[];
}
export interface ToolRuntimeStorage {
  read(): Promise<unknown>;
  /** Omitted taskIds replaces the journal; an empty list updates settings only. */
  write(state: ToolRuntimeState, taskIds?: readonly string[]): Promise<void>;
  close?(): Promise<void>;
}
