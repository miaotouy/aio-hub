// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { absoluteFilePath } from "./application-files";
import { FileSecurity, type AgentFileSecurity } from "./file-security";
export interface FileRecycleRequest {
  path: string;
  security: AgentFileSecurity;
}
/** Private capability: the backend supplies the path-bound approval, the native host rechecks the tree. */
export function fileRecycleRequest(input: unknown): FileRecycleRequest {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("回收站请求无效");
  const value = input as FileRecycleRequest;
  new FileSecurity(value.security);
  return { path: absoluteFilePath(value.path), security: value.security };
}
