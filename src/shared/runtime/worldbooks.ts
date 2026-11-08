// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  STWorldbook,
  WorldbookMetadata,
} from "../../tools/st-worldbook-manager/types/worldbook";
export interface WorldbookSummary extends WorldbookMetadata {
  revision: string;
}
export interface WorldbookSnapshot {
  metadata: WorldbookMetadata;
  content: STWorldbook;
  revision: string;
}
export interface WorldbooksSnapshot {
  items: WorldbookSummary[];
  revision: string;
}
export interface WorldbookChange {
  id: string;
  expectedRevision: string | null;
  content?: STWorldbook;
  metadata?: Partial<Pick<WorldbookMetadata, "name" | "description" | "tags">>;
  delete?: boolean;
}
export interface WorldbooksWrite {
  operationId: string;
  changes: WorldbookChange[];
}
export interface WorldbooksReceipt {
  revision: string;
  results: Array<{ id: string; revision: string | null }>;
}
export interface WorldbooksRpc {
  "worldbooks.list": { params: null; result: WorldbooksSnapshot };
  "worldbooks.read": { params: { id: string }; result: WorldbookSnapshot };
  "worldbooks.write": { params: WorldbooksWrite; result: WorldbooksReceipt };
}
export const WORLDBOOK_METHODS = [
  "worldbooks.list",
  "worldbooks.read",
  "worldbooks.write",
] as const satisfies readonly (keyof WorldbooksRpc)[];
export function createWorldbooksClient(transport: {
  call<M extends keyof WorldbooksRpc>(
    method: M,
    payload: WorldbooksRpc[M]["params"]
  ): Promise<WorldbooksRpc[M]["result"]>;
}) {
  return {
    list: () => transport.call("worldbooks.list", null),
    read: (id: string) => transport.call("worldbooks.read", { id }),
    write: (command: WorldbooksWrite) =>
      transport.call("worldbooks.write", command),
  };
}
