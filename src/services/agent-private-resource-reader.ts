// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendToolsClient } from "./backend-tools-client";
import {
  AGENT_ASSET_TOOL,
  AGENT_ASSET_MAX_BYTES,
  AGENT_ASSET_CHUNK_BYTES,
} from "../shared/runtime/agent-assets";
/** The Agent owner validates the path and stable file version across bounded bridge reads. */
export async function readAgentPrivateResource(
  agentId: string,
  path: string
): Promise<Uint8Array> {
  let bytes: Uint8Array | undefined,
    version: string | undefined,
    offset = 0;
  do {
    const part = await backendToolsClient.query<{
      data: string;
      offset: number;
      size: number;
      version: string;
    }>(AGENT_ASSET_TOOL, "read", {
      agentId,
      path,
      offset,
      length: AGENT_ASSET_CHUNK_BYTES,
    });
    if (
      !Number.isSafeInteger(part.size) ||
      part.size < 0 ||
      part.size > AGENT_ASSET_MAX_BYTES ||
      (version !== undefined &&
        (part.version !== version || part.size !== bytes!.length))
    )
      throw Error("头像资源在读取时变化，请重新加载");
    const binary = atob(part.data);
    if (
      binary.length > AGENT_ASSET_CHUNK_BYTES ||
      part.offset !== offset + binary.length ||
      part.offset > part.size ||
      (!binary.length && offset < part.size)
    )
      throw Error("头像资源读取进度无效，请重试");
    bytes ??= new Uint8Array(part.size);
    version = part.version;
    for (let index = 0; index < binary.length; index++)
      bytes[offset + index] = binary.charCodeAt(index);
    offset = part.offset;
  } while (offset < bytes.length);
  return bytes;
}
