// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isEqual } from "lodash-es";
import type { ChatMessageNode } from "./types/message";
import { formatFencedText } from "./fenced-text";

type Metadata = NonNullable<ChatMessageNode["metadata"]>;
export type NativeHistoryRequest = NonNullable<
  Metadata["toolCallsRequested"]
>[number];
type ReceiptCall = NonNullable<Metadata["toolCall"]>;
export type NativeArgumentEdit = { requestId: string; arguments: string };

export function nativeHistoryRequests(node: ChatMessageNode) {
  const calls = node.metadata?.toolCallsRequested;
  return node.role === "assistant" &&
    node.metadata?.toolCallFormat === "native" &&
    Array.isArray(calls)
    ? calls
    : [];
}

export function receiptCalls(node: ChatMessageNode | undefined): ReceiptCall[] {
  const metadata = node?.metadata;
  return Array.isArray(metadata?.toolCalls)
    ? metadata.toolCalls
    : metadata?.toolCall
      ? [metadata.toolCall]
      : [];
}

export function parseNativeArguments(
  text: string | undefined
): Record<string, unknown> | undefined {
  if (typeof text !== "string") return;
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    return;
  }
}

export function displayNativeArguments(args: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key,
      typeof value === "string" ? value : JSON.stringify(value),
    ])
  );
}

/** Gemini may omit provider IDs. Its saved exchange preserves receipt order. */
function savedWireCall(result: ChatMessageNode, requestId: string) {
  const index = receiptCalls(result).findIndex(
    (call) => call.requestId === requestId
  );
  if (index < 0) return;
  const content = result.metadata?.nativeToolExchange?.messages?.[0]?.content;
  if (!Array.isArray(content)) return;
  const uses = content.filter((part) => part.type === "tool_use");
  return (
    uses.find((part) => part.toolUseId === requestId) ??
    (uses[index]?.toolUseId === "" ? uses[index] : undefined)
  );
}

function sameArgumentJson(left: string, right: string) {
  return (
    left === right ||
    isEqual(
      parseNativeArguments(left) ?? left,
      parseNativeArguments(right) ?? right
    )
  );
}

export function matchesNativeReceipt(
  request: NativeHistoryRequest,
  receipt: ReceiptCall
) {
  return (
    request.requestId === receipt.requestId &&
    (!request.toolId || !receipt.toolId || request.toolId === receipt.toolId) &&
    (!request.methodName ||
      !receipt.methodName ||
      request.methodName === receipt.methodName) &&
    (!request.nativeFunctionName ||
      !receipt.nativeFunctionName ||
      request.nativeFunctionName === receipt.nativeFunctionName) &&
    !!receipt.rawArgs &&
    isEqual(request.args, receipt.rawArgs) &&
    (request.nativeArguments === undefined ||
      receipt.nativeArguments === undefined ||
      sameArgumentJson(request.nativeArguments, receipt.nativeArguments))
  );
}

export function matchesNativeExchange(
  node: ChatMessageNode,
  result: ChatMessageNode
) {
  const requests = nativeHistoryRequests(node);
  const receipts = receiptCalls(result);
  if (!requests.length)
    return node.metadata?.toolCallFormat !== "native" && !receipts.length;
  return (
    requests.length === receipts.length &&
    requests.every((request, index) => {
      const receipt = receipts[index];
      if (!matchesNativeReceipt(request, receipt)) return false;
      const wire = savedWireCall(result, request.requestId);
      if (!wire) return false;
      return (
        (!request.nativeFunctionName ||
          request.nativeFunctionName === wire.toolName) &&
        (request.nativeArguments === undefined ||
          sameArgumentJson(
            request.nativeArguments,
            wire.rawArguments ?? JSON.stringify(wire.toolInput)
          ))
      );
    })
  );
}

/** Old exchanges provide typed wire data; old display fields on their own are strings. */
export function resolveNativeHistoryCall(
  request: NativeHistoryRequest,
  node: ChatMessageNode,
  nodes?: Record<string, ChatMessageNode>
) {
  if (request.nativeArguments !== undefined && request.nativeFunctionName)
    return {
      name: request.nativeFunctionName,
      arguments: request.nativeArguments,
    };
  for (const id of node.childrenIds) {
    const result = nodes?.[id];
    if (result?.role !== "tool" || result.parentId !== node.id) continue;
    const receipt = receiptCalls(result).find(
      (call) => call.requestId === request.requestId
    );
    const wire = savedWireCall(result, request.requestId);
    if (!wire || !receipt) continue;
    const original = wire.rawArguments ?? JSON.stringify(wire.toolInput);
    const input = parseNativeArguments(original);
    if (!input || isEqual(request.args, receipt.rawArgs))
      return {
        name: wire.toolName,
        arguments: request.nativeArguments ?? original,
      };
    // An older advanced edit may have changed only the string projection.
    const edited = projectNativeArgumentEdits(
      request.args,
      receipt.rawArgs ?? {},
      input
    );
    return {
      name: wire.toolName,
      arguments: request.nativeArguments ?? JSON.stringify(edited),
    };
  }
  return {
    name: request.nativeFunctionName,
    arguments: request.nativeArguments ?? JSON.stringify(request.args ?? {}),
  };
}

export function projectNativeArgumentEdits(
  fields: Record<string, string>,
  previous: Record<string, unknown>,
  original: Record<string, unknown>
) {
  const previousFields = new Map(Object.entries(previous));
  const nextFields = new Map(Object.entries(fields));
  const entries = Object.entries(original).filter(
    ([key]) => !previousFields.has(key) || nextFields.has(key)
  );
  const updated = new Map(entries);
  for (const [key, value] of nextFields) {
    if (!previousFields.has(key) || value !== previousFields.get(key)) {
      if (updated.has(key) && typeof updated.get(key) !== "string") {
        try {
          updated.set(key, JSON.parse(value));
          continue;
        } catch {
          // The advanced editor can explicitly replace a typed value with text.
        }
      }
      updated.set(key, value);
    }
  }
  return Object.fromEntries(updated);
}

export function describeNativeHistory(
  node: ChatMessageNode,
  nodes: Record<string, ChatMessageNode>,
  next?: ChatMessageNode
) {
  const requests = nativeHistoryRequests(node);
  if (requests.length) {
    const receipts =
      next?.parentId === node.id && next.role === "tool"
        ? receiptCalls(next)
        : [];
    return requests
      .map((request) => {
        const raw = resolveNativeHistoryCall(request, node, nodes).arguments;
        const receipt = receipts.find(
          (call) => call.requestId === request.requestId
        );
        const edited = receipt
          ? !matchesNativeReceipt(request, receipt)
          : request.argumentsEdited;
        return `[历史工具请求${edited ? " · 参数已编辑" : ""}] ${request.toolName}\n${formatFencedText(raw)}`;
      })
      .join("\n\n");
  }
  if (node.role !== "tool" || node.metadata?.toolCallFormat !== "native")
    return "";
  const parent = node.parentId && nodes[node.parentId];
  if (!parent) return "";
  const parentRequests = nativeHistoryRequests(parent);
  const oldReceipts = receiptCalls(node).filter((call) => {
    const request = parentRequests.find(
      (item) => item.requestId === call.requestId
    );
    return request && !matchesNativeReceipt(request, call);
  });
  if (!oldReceipts.length) return "";
  return `[历史回执 · 以下调用使用了编辑前的参数]\n${oldReceipts
    .map(
      (call) =>
        `${call.toolName}\n${formatFencedText(call.nativeArguments ?? JSON.stringify(call.rawArgs ?? {}))}`
    )
    .join("\n")}`;
}
