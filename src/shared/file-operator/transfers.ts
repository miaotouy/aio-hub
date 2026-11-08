// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolTaskSnapshot } from "../runtime/tools";
import type {
  ExternalFileTransferSource,
  ExternalFileTransferResult,
} from "../../tools/aio-file-operator/types";
export interface FileTransferCommand {
  operationId: string;
  path: string;
  source: ExternalFileTransferSource;
}
export type FileTransferChunk =
  | { status: "pending" }
  | {
      status: "ready";
      offset: number;
      nextOffset: number;
      eof: boolean;
      data: string;
      normalizedPath: string;
      size: number;
      mimeType: string;
    };
export interface FileTransferRpc {
  "fileOperator.prepareTransfer": {
    params: FileTransferCommand;
    result: ToolTaskSnapshot;
  };
  "fileOperator.readTransferChunk": {
    params: { taskId: string; offset: number };
    result: FileTransferChunk;
  };
  "fileOperator.closeTransfer": { params: { taskId: string }; result: null };
}
export const FILE_TRANSFER_METHODS = [
  "fileOperator.prepareTransfer",
  "fileOperator.readTransferChunk",
  "fileOperator.closeTransfer",
] as const;
export function transferSourceLabel(serverId: string) {
  try {
    const origin = new URL(serverId).origin;
    return origin === "null" ? "VCP 节点" : origin;
  } catch {
    return "VCP 节点";
  }
}
export type { ExternalFileTransferResult };
