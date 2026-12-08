// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ToolArguments,
  ToolMethodDescriptor,
  ToolParameter,
  JsonValue,
} from "../../shared/runtime/tools";
import type { RecallCollectionMeta } from "../../shared/recall/types/recall-collection";
import type { RecallEntry } from "../../shared/recall/types/recall-entry";
import type { ContextRecallPort } from "../../background-runtime/host/context-recall";
import { createBackendRecallScope } from "../chat/recall";
import {
  ToolRuntimeError,
  type ToolCallContext,
  type ToolService,
} from "./types";

export interface BackendRecallPorts extends Omit<
  Parameters<typeof createBackendRecallScope>[0],
  "signal" | "invoke"
> {
  invoke: ContextRecallPort;
}
const parameter = (
  name: string,
  type: string,
  description: string,
  required = false
): ToolParameter => ({ name, type, description, required });
const collection = [
  parameter(
    "recallId",
    "string",
    "绑定思绪集 ID；省略时用名称，只有一个绑定时可自动选择"
  ),
  parameter("recallName", "string", "绑定思绪集的完整名称；同名时使用 ID"),
];
const entry = [
  ...collection,
  parameter("entryId", "string", "条目 ID，与 key 二选一"),
  parameter("key", "string", "完整条目标题，精确匹配，与 entryId 二选一"),
];
const methods: ToolMethodDescriptor[] = [
  {
    name: "listRecallCollections",
    displayName: "列出绑定思绪集",
    description:
      "列出当前角色已启用的绑定思绪集，返回 ID、当前名称和条目数量。",
    parameters: [],
    returnType: "object",
    agentCallable: true,
  },
  {
    name: "searchEntries",
    displayName: "搜索思绪",
    description:
      "主动搜索当前角色绑定的思绪集，返回条目 ID、来源、内容片段和原始分数。algorithmic 使用关键词与标签；comprehensive 使用全局 Embedding 模型。完整正文用 readEntry 继续读取。",
    parameters: [
      parameter("query", "string", "非空查询文本", true),
      parameter(
        "recallIds",
        "string[]",
        "限定绑定思绪集 ID；省略时搜索全部有效绑定"
      ),
      parameter(
        "recallNames",
        "string[]",
        "限定绑定思绪集完整名称；可与 recallIds 合并"
      ),
      parameter("presetId", "string", "algorithmic（默认）或 comprehensive"),
      parameter("tags", "string[]", "标签过滤"),
      parameter("limit", "number", "返回数量，1 到 50，默认 10"),
      parameter(
        "maxChars",
        "number",
        "正文片段总字符预算，1 到 50000，默认 12000"
      ),
    ],
    returnType: "object",
    agentCallable: true,
  },
  {
    name: "readEntry",
    displayName: "读取思绪条目",
    description: "读取绑定思绪集内的指定条目，正文支持按字符位置继续读取。",
    parameters: [
      ...entry,
      parameter("offset", "number", "正文起始字符位置，默认 0"),
      parameter("maxChars", "number", "正文字符预算，1 到 50000，默认 12000"),
    ],
    returnType: "object",
    agentCallable: true,
  },
  {
    name: "upsertEntry",
    displayName: "创建或更新思绪",
    description:
      "在绑定思绪集中按完整标题创建或更新条目正文；更新时保留未指定的标签、优先级、启用状态及附件。保存后可用关键词检索，向量同步在思绪工作台执行。",
    parameters: [
      ...collection,
      parameter("key", "string", "完整条目标题", true),
      parameter("content", "string", "完整 Markdown 正文", true),
      parameter("tags", "string[]", "替换标签，省略时保留原值"),
      parameter("priority", "number", "整数优先级，新条目默认 100"),
      parameter("enabled", "boolean", "是否启用，新条目默认 true"),
    ],
    returnType: "object",
    agentCallable: true,
  },
  {
    name: "updateEntryContent",
    displayName: "修改思绪条目",
    description:
      "按 ID 或完整标题修改一个条目；targetContent 与 replaceWith 用于唯一片段替换，replaceContent 用于完整正文替换。dryRun 可预览。保存后在思绪工作台同步向量。",
    parameters: [
      ...entry,
      parameter("targetContent", "string", "要替换的唯一原文片段"),
      parameter("replaceWith", "string", "新片段，允许空字符串"),
      parameter("replaceContent", "string", "新的完整正文，与片段替换二选一"),
      parameter("replaceKey", "string", "新的完整标题"),
      parameter("replaceTags", "string[]", "替换标签"),
      parameter("replacePriority", "number", "替换整数优先级"),
      parameter("dryRun", "boolean", "只预览，默认 false"),
    ],
    returnType: "object",
    agentCallable: true,
  },
];
function fail(code: string, message: string): never {
  throw new ToolRuntimeError(code, message);
}
function text(value: unknown, name: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && !value.trim()))
    fail("INVALID_ARGUMENTS", `${name} 需要${allowEmpty ? "" : "非空"}文本`);
  return value;
}
function strings(value: unknown, name: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 1000)
    fail("INVALID_ARGUMENTS", `${name} 需要文本列表（最多 1000 项）`);
  return value.map((v) => text(v, name));
}
function integer(
  value: unknown,
  name: string,
  fallback: number,
  min: number,
  max: number
) {
  if (value === undefined) return fallback;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    fail("INVALID_ARGUMENTS", `${name} 需为 ${min} 至 ${max} 的整数`);
  return value;
}
function flag(value: unknown, name: string, fallback: boolean) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean")
    fail("INVALID_ARGUMENTS", `${name} 需要开关值`);
  return value;
}
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));
export function createRecallTool(ports: BackendRecallPorts): ToolService {
  return {
    id: "recall-basic",
    name: "思绪",
    description: "主动检索、读取和记录当前角色绑定的思绪。",
    methods: methods.map((metadata) => ({
      metadata,
      completionBound: ["upsertEntry", "updateEntryContent"].includes(
        metadata.name
      ),
      async invoke(args, context) {
        // Only the backend admission snapshot supplies the scope. Empty bindings never mean all collections.
        const bindings = context.agent?.recallBindings ?? [];
        if (!bindings.length)
          fail("RECALL_DISABLED", "请在当前角色的思绪设置中启用并绑定思绪集");
        for (const key of Object.keys(args))
          if (!metadata.parameters.some((p) => p.name === key))
            fail("INVALID_ARGUMENTS", `思绪工具参数无效：${key}`);
        const invoke = <T>(
          command: string,
          payload: Record<string, unknown>
        ) => {
          context.signal.throwIfAborted();
          return ports.invoke<T>(command, payload, context.signal);
        };
        const loadMeta = async (recallId: string) => {
          if (!bindings.some((b) => b.recallId === recallId))
            fail("RECALL_UNAUTHORIZED", "该思绪集未在当前角色中启用绑定");
          const meta = await invoke<RecallCollectionMeta | null>(
            "recall_load_base_meta",
            { recallId }
          );
          if (!meta) fail("RECALL_NOT_FOUND", "绑定的思绪集已删除，请重新选择");
          return meta;
        };
        const byName = async (name: string) => {
          // Names are resolved from current metadata so a rename cannot redirect an old binding.
          const metas = await loadBound();
          const matches = metas.filter((meta) => meta.name === name);
          if (matches.length !== 1)
            fail(
              "RECALL_UNAUTHORIZED",
              "思绪集名称未匹配唯一有效绑定，请用 listRecallCollections 返回的 ID"
            );
          return matches[0].id;
        };
        const loadBound = async () => {
          const metas: RecallCollectionMeta[] = [];
          for (const id of new Set(bindings.map((b) => b.recallId))) {
            const meta = await invoke<RecallCollectionMeta | null>(
              "recall_load_base_meta",
              { recallId: id }
            );
            if (meta) metas.push(meta);
          }
          return metas;
        };
        const target = async () => {
          const id =
            args.recallId === undefined
              ? undefined
              : text(args.recallId, "recallId");
          const name =
            args.recallName === undefined
              ? undefined
              : text(args.recallName, "recallName");
          if (id) {
            const meta = await loadMeta(id);
            if (name && meta.name !== name)
              fail("INVALID_ARGUMENTS", "思绪集名称与 ID 不一致");
            return meta;
          }
          if (name) return loadMeta(await byName(name));
          const ids = [...new Set(bindings.map((b) => b.recallId))];
          if (ids.length !== 1)
            fail("INVALID_ARGUMENTS", "请指定目标思绪集 ID 或名称");
          return loadMeta(ids[0]);
        };
        const locate = async (
          meta: RecallCollectionMeta
        ): Promise<RecallEntry> => {
          const id =
            args.entryId === undefined
              ? undefined
              : text(args.entryId, "entryId");
          const key =
            args.key === undefined ? undefined : text(args.key, "key");
          if ((id === undefined) === (key === undefined))
            fail("INVALID_ARGUMENTS", "请通过 entryId 或完整 key 定位一个条目");
          const matches = meta.entries.filter((item) =>
            id ? item.id === id : item.key === key
          );
          if (matches.length !== 1)
            fail(
              "RECALL_ENTRY_NOT_FOUND",
              "条目未匹配唯一结果，请核对条目 ID 和完整标题"
            );
          const found = await invoke<RecallEntry | null>("recall_load_entry", {
            recallId: meta.id,
            entryId: matches[0].id,
          });
          if (!found) fail("RECALL_ENTRY_NOT_FOUND", "思绪条目已删除");
          return found;
        };
        if (metadata.name === "listRecallCollections") {
          const metas = await loadBound();
          return json({
            bases: metas.map((meta) => ({
              id: meta.id,
              name: meta.name,
              description: meta.description,
              entryCount: meta.entries.length,
            })),
          });
        }
        if (metadata.name === "searchEntries") {
          const query = text(args.query, "query");
          const requested = strings(args.recallIds, "recallIds");
          const names = strings(args.recallNames, "recallNames");
          if (requested?.length === 0 || names?.length === 0)
            fail("INVALID_ARGUMENTS", "指定搜索范围时请至少选择一个思绪集");
          let recallIds = [...(requested ?? [])];
          // Validate explicit IDs before resolving any other source.
          for (const id of recallIds)
            if (!bindings.some((b) => b.recallId === id))
              fail("RECALL_UNAUTHORIZED", "搜索范围包含未绑定的思绪集");
          for (const name of names ?? []) recallIds.push(await byName(name));
          if (!requested && !names)
            recallIds = (await loadBound()).map((meta) => meta.id);
          else for (const id of new Set(recallIds)) await loadMeta(id);
          recallIds = [...new Set(recallIds)];
          if (!recallIds.length)
            fail("RECALL_NOT_FOUND", "当前绑定的思绪集均已删除，请重新选择");
          const presetId = args.presetId ?? "algorithmic";
          if (presetId !== "algorithmic" && presetId !== "comprehensive")
            fail(
              "INVALID_ARGUMENTS",
              "请选择 algorithmic 或 comprehensive 检索预设"
            );
          const limit = integer(args.limit, "limit", 10, 1, 50);
          let remaining = integer(args.maxChars, "maxChars", 12000, 1, 50000);
          const tags = strings(args.tags, "tags");
          const scope = createBackendRecallScope({
            ...ports,
            signal: context.signal,
          });
          try {
            const response = await scope.search({
              query,
              recallIds,
              presetId,
              limit,
              tags,
            });
            let truncated = false;
            const results = response.results
              .filter((hit) => recallIds.includes(hit.recallId))
              .slice(0, limit)
              .map((hit, index) => {
                const content = hit.entry.content.slice(0, remaining);
                remaining -= content.length;
                truncated ||= content.length < hit.entry.content.length;
                return {
                  index: index + 1,
                  id: hit.entry.id,
                  key: hit.entry.key,
                  content,
                  score: hit.score,
                  recallId: hit.recallId,
                  recallName: hit.recallName,
                  tags: hit.entry.tags.map((tag) => tag.name),
                };
              });
            context.signal.throwIfAborted();
            return json({
              results,
              count: results.length,
              truncated,
              presetId,
            });
          } finally {
            await scope.dispose();
          }
        }
        const meta = await target();
        if (metadata.name === "readEntry") {
          const found = await locate(meta);
          const offset = integer(
            args.offset,
            "offset",
            0,
            0,
            Number.MAX_SAFE_INTEGER
          );
          const max = integer(args.maxChars, "maxChars", 12000, 1, 50000);
          const content = found.content.slice(offset, offset + max);
          const nextOffset = Math.min(
            found.content.length,
            offset + content.length
          );
          return json({
            entry: { ...found, content },
            recallId: meta.id,
            recallName: meta.name,
            totalChars: found.content.length,
            nextOffset,
            truncated: nextOffset < found.content.length,
          });
        }
        return writeEntry(args, context, meta, locate, invoke, metadata.name);
      },
    })),
  };
}
async function writeEntry(
  args: ToolArguments,
  context: ToolCallContext,
  meta: RecallCollectionMeta,
  locate: (meta: RecallCollectionMeta) => Promise<RecallEntry>,
  invoke: <T>(command: string, args: Record<string, unknown>) => Promise<T>,
  method: string
) {
  const now = Math.floor(Date.now() / 1000);
  let entry: RecallEntry;
  let previousContent: string | undefined;
  let isNew = false;
  const dryRun = flag(args.dryRun, "dryRun", false);
  if (method === "upsertEntry") {
    const key = text(args.key, "key");
    const content = text(args.content, "content", true);
    const matches = meta.entries.filter((item) => item.key === key);
    if (matches.length > 1)
      fail("RECALL_ENTRY_AMBIGUOUS", "存在多个同名条目，请用条目 ID 更新");
    isNew = matches.length === 0;
    entry = isNew
      ? {
          id: crypto.randomUUID(),
          key,
          content,
          tags: [],
          assets: [],
          priority: 100,
          enabled: true,
          createdAt: now,
          updatedAt: now,
        }
      : await locate(meta);
    previousContent = isNew ? undefined : entry.content;
    entry = {
      ...entry,
      content,
      tags:
        args.tags === undefined
          ? entry.tags
          : strings(args.tags, "tags")!.map((name) => ({ name, weight: 1 })),
      priority: integer(
        args.priority,
        "priority",
        entry.priority,
        -2147483648,
        2147483647
      ),
      enabled: flag(args.enabled, "enabled", entry.enabled),
    };
  } else {
    entry = { ...(await locate(meta)) };
    previousContent = entry.content;
    const partial =
      args.targetContent !== undefined || args.replaceWith !== undefined;
    if (partial) {
      if (args.replaceContent !== undefined)
        fail("INVALID_ARGUMENTS", "片段替换与完整正文替换请选择一种");
      const target = text(args.targetContent, "targetContent");
      const replacement = text(args.replaceWith, "replaceWith", true);
      const index = entry.content.indexOf(target);
      if (index < 0 || entry.content.indexOf(target, index + 1) >= 0)
        fail(
          "RECALL_REPLACE_AMBIGUOUS",
          "原文片段需在条目中唯一匹配，请读取正文后调整片段"
        );
      entry.content =
        entry.content.slice(0, index) +
        replacement +
        entry.content.slice(index + target.length);
    } else if (args.replaceContent !== undefined)
      entry.content = text(args.replaceContent, "replaceContent", true);
    if (args.replaceKey !== undefined)
      entry.key = text(args.replaceKey, "replaceKey");
    if (
      meta.entries.some(
        (item) => item.id !== entry.id && item.key === entry.key
      )
    )
      fail("RECALL_ENTRY_AMBIGUOUS", "目标标题已被其他条目使用");
    if (args.replaceTags !== undefined)
      entry.tags = strings(args.replaceTags, "replaceTags")!.map((name) => ({
        name,
        weight: 1,
      }));
    entry.priority = integer(
      args.replacePriority,
      "replacePriority",
      entry.priority,
      -2147483648,
      2147483647
    );
    if (
      !partial &&
      !["replaceContent", "replaceKey", "replaceTags", "replacePriority"].some(
        (key) => args[key] !== undefined
      )
    )
      fail("INVALID_ARGUMENTS", "请提供需要修改的正文、标题、标签或优先级");
  }
  // Native storage owns hashes, summaries, cache invalidation and stale vector removal.
  entry = {
    ...entry,
    summary: entry.content === previousContent ? entry.summary : "",
    updatedAt: now,
  };
  if (!dryRun) {
    context.signal.throwIfAborted();
    entry = await invoke<RecallEntry>("recall_upsert_entry", {
      recallId: meta.id,
      entry,
    });
  }
  return json({
    success: true,
    recallId: meta.id,
    entryId: entry.id,
    key: entry.key,
    isNew,
    dryRun,
    vectorized: false,
    ...(dryRun ? { content: entry.content } : {}),
  });
}
