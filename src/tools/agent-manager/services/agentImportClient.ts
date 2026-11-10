// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  AGENT_IMPORT_TOOL,
  type AgentImportEntry,
  type AgentImportResult,
} from "@/shared/runtime/agent-imports";
import {
  AGENT_ASSET_RESTORE_INPUT,
  AGENT_ASSET_MAX_BYTES,
} from "@/shared/runtime/agent-assets";
import type { JsonValue } from "@/shared/runtime/tools";
import { withAssetSource, executeAgentTask } from "./agentPrivateAssetClient";
export interface AgentImportInput extends Omit<AgentImportEntry, "files"> {
  assets: Record<string, ArrayBuffer>;
}
/** The window only captures input and transfers bytes; the accepted batch belongs to the backend. */
export async function importAgentsInBackground(
  inputs: AgentImportInput[]
): Promise<AgentImportResult> {
  const parts: ArrayBuffer[] = [],
    entries: AgentImportEntry[] = [];
  let total = 0;
  for (const input of inputs) {
    const { assets, ...entry } = input;
    let offset = 0;
    const files = [];
    for (const [name, data] of Object.entries(assets)) {
      files.push({
        path: name.replace(/\\/g, "/"),
        offset,
        size: data.byteLength,
      });
      offset += data.byteLength;
      parts.push(data);
    }
    if (files.length > 4096) throw Error("单个智能体最多支持 4096 个资源文件");
    total += offset;
    entries.push(JSON.parse(JSON.stringify({ ...entry, files })));
  }
  if (!entries.length || entries.length > 128 || total > AGENT_ASSET_MAX_BYTES)
    throw Error("每批支持 1 至 128 个智能体，资源总量需在 256 MiB 以内");
  const owner = "import-" + crypto.randomUUID();
  return withAssetSource(
    owner,
    AGENT_ASSET_RESTORE_INPUT,
    new Blob(parts),
    (source) => {
      if (source.kind !== "upload") throw Error("导入资源准备失败");
      return executeAgentTask<AgentImportResult>(AGENT_IMPORT_TOOL, "import", {
        owner,
        token: source.token,
        entries: entries as unknown as JsonValue,
      });
    }
  );
}
