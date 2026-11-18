// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const AGENT_EXPORT_TOOL = "agent-exports";
export interface AgentExportOptions {
  includeAssets: boolean;
  includeWorldbooks?: boolean;
  embedWorldbooks?: boolean;
  format?: "json" | "yaml";
  exportType?: "zip" | "folder" | "file" | "png";
  separateFolders?: boolean;
  legacyMessageContent?: boolean;
}
export type AgentExportPreview =
  { kind: "avatar"; agentId: string } | { kind: "bytes"; data: string };
export interface AgentExportCommand extends AgentExportOptions {
  agents: { id: string; expectedRevision: number }[];
  destination: string;
  preview?: AgentExportPreview;
}
export interface AgentExportResult {
  count: number;
  paths: string[];
}
/** Portable names are also compared case-insensitively by the bundle writer. */
export function agentExportName(name: string): string {
  return (
    name
      .replace(/[\\/:*?"<>|\x00-\x1f\x80-\x9f]/g, "_")
      .replace(/\u3000/g, "_")
      .trim()
      .replace(/[. ]+$/g, "")
      .replace(/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i, "_$1")
      .slice(0, 80)
      .replace(/[\uD800-\uDBFF]$/, "")
      .replace(/[. ]+$/g, "") || "Agent"
  ).normalize("NFC");
}
export function agentExportBaseName(
  names: string[],
  date = new Date()
): string {
  const safe = names.map(agentExportName);
  const name =
    safe.length > 3
      ? safe.slice(0, 2).join(" & ") + "_等" + safe.length + "个智能体"
      : safe.join(" & ");
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    name
      .slice(0, 160)
      .replace(/[\uD800-\uDBFF]$/, "")
      .replace(/[. ]+$/g, "") +
    "_" +
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    "_" +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}
