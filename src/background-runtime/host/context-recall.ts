// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** Private context capability. Native editors and context assembly share one Recall owner. */
const fields = {
  recall_compile_retrieval_pipeline: ["presetId", "runId", "limit"],
  recall_run_retrieval_pipeline: ["request"],
  recall_load_model_vectors: ["recallId", "modelId"],
  recall_rebuild_tag_pool_index: ["modelId"],
  recall_retrieval_cache_get: ["input"],
  recall_retrieval_cache_set: ["input", "entry", "maxItems"],
  recall_get_entries: ["ids"],
  recall_load_entry: ["recallId", "entryId"],
  recall_upsert_entry: ["recallId", "entry"],
  recall_load_base_meta: ["recallId", "modelId"],
  recall_get_embedding_cache: ["modelId", "text"],
  recall_set_embedding_cache: ["modelId", "text", "vector", "maxItems"],
  recall_get_library_stats: ["modelId"],
} as const;
export type ContextRecallCommand = keyof typeof fields;
export interface ContextRecallRequest {
  command: ContextRecallCommand;
  args: Record<string, unknown>;
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function contextRecallRequest(value: unknown): ContextRecallRequest {
  if (
    !object(value) ||
    Object.keys(value).some((k) => !["command", "args"].includes(k)) ||
    typeof value.command !== "string" ||
    !Object.prototype.hasOwnProperty.call(fields, value.command) ||
    !object(value.args)
  )
    throw new Error("上下文召回请求无效");
  const command = value.command as ContextRecallCommand;
  const args = value.args;
  const allowed: readonly string[] = fields[command];
  if (Object.keys(args).some((k) => !allowed.includes(k)))
    throw new Error("上下文召回参数无效");
  for (const key of allowed) {
    const v = args[key];
    if (
      (key === "limit" ||
        (key === "modelId" && command === "recall_load_base_meta")) &&
      v == null
    )
      continue;
    const valid = ["request", "input", "entry"].includes(key)
      ? object(v)
      : key === "ids"
        ? Array.isArray(v) &&
          v.length <= 100000 &&
          v.every((id) => typeof id === "string")
        : key === "vector"
          ? Array.isArray(v) &&
            v.length > 0 &&
            v.length <= 65536 &&
            v.every((n) => typeof n === "number" && Number.isFinite(n))
          : ["maxItems", "limit"].includes(key)
            ? typeof v === "number" &&
              Number.isSafeInteger(v) &&
              v > 0 &&
              v <= 100000
            : key === "presetId"
              ? v === "algorithmic" || v === "comprehensive"
              : typeof v === "string" &&
                v.length <= (key === "text" ? 1000000 : 4096);
    if (!valid) throw new Error("上下文召回参数无效：" + key);
  }
  return { command, args };
}
export type ContextRecallPort = <T>(
  command: string,
  args?: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<T>;
