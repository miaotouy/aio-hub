// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import type { PipelineContext } from "../../tools/llm-chat/types/pipeline";

// Local exchange files keep media out of the bounded JSON control channel.
const MAX_BYTES = 128 * 1024 * 1024;
/** Preserve shared object identity, including placement anchors and object-keyed media caches. */
function encode(
  value: unknown,
  seen = new Map<object, number>(),
  ancestors = new Set<object>(),
  depth = 0
): unknown {
  if (depth > 100) throw new Error("上下文数据嵌套过深");
  if (value === null || ["string", "boolean"].includes(typeof value))
    return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value === undefined) return ["undefined"];
  if (!value || typeof value !== "object")
    throw new Error("上下文值需要可传输的数据");
  if (ancestors.has(value)) throw new Error("上下文数据存在循环");
  if (seen.has(value)) return ["ref", seen.get(value)];
  const id = seen.size;
  seen.set(value, id);
  ancestors.add(value);
  const next = (v: unknown) => encode(v, seen, ancestors, depth + 1);
  const node = (type: string, data: unknown) => ["node", id, type, data];
  try {
    if (Array.isArray(value)) return node("array", value.map(next));
    if (value instanceof Map)
      return node(
        "map",
        [...value].map(([k, v]) => [next(k), next(v)])
      );
    if (value instanceof Set) return node("set", [...value].map(next));
    if (value instanceof Date) return node("date", value.toISOString());
    if (value instanceof ArrayBuffer)
      return node("buffer", Buffer.from(value).toString("base64"));
    if (value instanceof Uint8Array)
      return node("bytes", Buffer.from(value).toString("base64"));
    if (![Object.prototype, null].includes(Object.getPrototypeOf(value)))
      throw new Error("上下文值需要普通数据对象");
    return node(
      "object",
      Object.entries(value).map(([k, v]) => [k, next(v)])
    );
  } finally {
    ancestors.delete(value);
  }
}
function decode(value: any, seen = new Map<number, any>(), depth = 0): any {
  if (depth > 100) throw new Error("插件上下文数据嵌套过深");
  if (!Array.isArray(value)) {
    if (
      value === null ||
      ["string", "boolean"].includes(typeof value) ||
      (typeof value === "number" && Number.isFinite(value))
    )
      return value;
    throw new Error("插件上下文数据格式无效");
  }
  if (value[0] === "undefined") return undefined;
  const [tag, id, type, data] = value;
  if (!Number.isSafeInteger(id) || id < 0)
    throw new Error("插件上下文引用无效");
  if (tag === "ref" && seen.has(id)) return seen.get(id);
  if (tag !== "node" || seen.has(id)) throw new Error("插件上下文引用无效");
  const next = (v: unknown) => decode(v, seen, depth + 1);
  if (type === "date" && typeof data === "string") {
    const date = new Date(data);
    if (!Number.isFinite(date.getTime())) throw new Error("插件上下文日期无效");
    seen.set(id, date);
    return date;
  }
  if ((type === "bytes" || type === "buffer") && typeof data === "string") {
    const bytes = new Uint8Array(Buffer.from(data, "base64"));
    const result = type === "bytes" ? bytes : bytes.buffer;
    seen.set(id, result);
    return result;
  }
  if (!Array.isArray(data)) throw new Error("插件上下文数据格式无效");
  if (type === "array") {
    const result: unknown[] = [];
    seen.set(id, result);
    for (const item of data) result.push(next(item));
    return result;
  }
  if (type === "set") {
    const result = new Set();
    seen.set(id, result);
    for (const item of data) result.add(next(item));
    return result;
  }
  if (type === "map") {
    const result = new Map();
    seen.set(id, result);
    for (const [k, v] of data) result.set(next(k), next(v));
    return result;
  }
  if (type === "object") {
    const result = {};
    seen.set(id, result);
    for (const [k, v] of data) {
      if (typeof k !== "string") throw new Error("插件上下文键无效");
      Object.defineProperty(result, k, {
        value: next(v),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return result;
  }
  throw new Error("插件上下文数据类型无效");
}
export async function writePluginChatTransfer(
  filename: string,
  value: unknown
) {
  const text = JSON.stringify(encode(value));
  if (Buffer.byteLength(text) > MAX_BYTES)
    throw new Error("插件上下文超过 128 MiB，请减少媒体或历史内容");
  await fs.writeFile(filename, text, { flag: "wx", mode: 0o600 });
}
export async function readPluginChatTransfer(filename: string): Promise<any> {
  const handle = await fs.open(filename, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES)
      throw new Error("插件上下文交换文件过大或无效");
    const bytes = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const chunk = await handle.read(bytes, size, bytes.length - size, null);
      if (!chunk.bytesRead) break;
      size += chunk.bytesRead;
    }
    if (size > stat.size) throw new Error("插件上下文交换文件读取期间变化");
    return decode(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, size)
        )
      )
    );
  } finally {
    await handle.close();
  }
}
/** Function-bearing owner services stay private; their original map entries survive commit. */
export function pluginChatSnapshot(context: PipelineContext) {
  const sharedData = new Map<string, unknown>();
  for (const [key, value] of context.sharedData) {
    if (typeof key !== "string") continue;
    try {
      encode(value);
      sharedData.set(key, value);
    } catch {
      /* owner-only port */
    }
  }
  return {
    messages: context.messages,
    logs: context.logs,
    sharedData,
    index: context.index,
    detail: context.detail,
    userProfile: context.userProfile,
    agentConfig: context.agentConfig,
    settings: context.settings,
    capabilities: context.capabilities,
    timestamp: context.timestamp,
    previewPurpose: context.previewPurpose,
    isVcpTextChannel: context.isVcpTextChannel,
  };
}
/** Validate the entire mutable result before changing the production context. */
export function commitPluginChat(
  context: PipelineContext,
  result: any,
  exposed: Set<string>
) {
  if (
    !result ||
    !Array.isArray(result.messages) ||
    !Array.isArray(result.logs) ||
    !(result.sharedData instanceof Map)
  )
    throw new Error("插件处理器返回的上下文无效");
  for (const m of result.messages)
    if (
      !m ||
      !["system", "user", "assistant", "tool"].includes(m.role) ||
      !(typeof m.content === "string" || Array.isArray(m.content))
    )
      throw new Error("插件处理器返回的消息无效");
  for (const log of result.logs)
    if (
      !log ||
      typeof log.processorId !== "string" ||
      !["info", "warn", "error"].includes(log.level) ||
      typeof log.message !== "string"
    )
      throw new Error("插件处理器返回的日志无效");
  for (const key of result.sharedData.keys())
    if (
      typeof key !== "string" ||
      (context.sharedData.has(key) && !exposed.has(key))
    )
      throw new Error("插件处理器尝试覆盖后台专属上下文");
  context.messages = result.messages;
  context.logs = result.logs;
  for (const key of exposed) context.sharedData.delete(key);
  for (const [key, value] of result.sharedData)
    context.sharedData.set(key, value);
}
