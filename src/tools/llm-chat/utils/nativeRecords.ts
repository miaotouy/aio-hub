// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ChatMessageNode,
  NativeToolCallFields,
} from "@/shared/chat/types/message";
import {
  matchesNativeReceipt,
  nativeHistoryRequests,
  parseNativeArguments,
  receiptCalls,
  resolveNativeHistoryCall,
  type NativeHistoryRequest,
} from "@/shared/chat/native-tool-history";
import type { NativeToolPreview } from "@/shared/runtime/chat-generation";
import { nativeRecordKind } from "./nativeRecordDisplay";
import { nativeResultsById, previewToolError } from "./toolResultContent";

type Receipt = ReturnType<typeof receiptCalls>[number];
export type RecordPreview = NativeToolPreview & { interrupted?: boolean };
interface RecordStatus {
  status: string;
  tone?: "success" | "warning";
  pending?: boolean;
  errorSummary?: string;
}
export interface NativeRecord extends RecordStatus {
  nodeId: string;
  toolId: string;
  methodName: string;
  streaming: boolean;
  raw: string;
  pathBased?: boolean;
  fields?: Record<string, unknown>;
  activeField?: string;
}
export function isRecordCall<T extends NativeToolCallFields>(
  call: T
): call is T & { toolId: string; methodName: string } {
  return !!nativeRecordKind(call.toolId, call.methodName);
}
function identity(request: NativeHistoryRequest, receipt?: Receipt) {
  return {
    toolId: request.toolId ?? receipt?.toolId,
    methodName: request.methodName ?? receipt?.methodName,
  };
}
export function hasNativeRecord(
  message: ChatMessageNode,
  result?: ChatMessageNode
) {
  const requests = nativeHistoryRequests(message);
  if (!requests.length) return false;
  const receipts = receiptCalls(result);
  return requests.some((request) =>
    isRecordCall(
      identity(
        request,
        receipts.find((call) => call.requestId === request.requestId)
      )
    )
  );
}
const warning = (status: string, reason?: unknown): RecordStatus => ({
  status,
  tone: "warning",
  errorSummary: previewToolError(reason),
});
function recordStatus(
  request: NativeHistoryRequest,
  receipt: Receipt | undefined,
  raw: string,
  output: string | undefined,
  message: ChatMessageNode,
  child?: ChatMessageNode
): RecordStatus {
  if (
    receipt ? !matchesNativeReceipt(request, receipt) : request.argumentsEdited
  )
    return { status: "已编辑 · 待重新执行", tone: "warning", pending: true };
  const args = parseNativeArguments(raw);
  if (!args) return warning("参数有误");
  const status = receipt?.status ?? request.status;
  const active = [message, child].some(
    (node) => node?.status === "generating" || node?.status === "waiting"
  );
  if (
    status === "pending" ||
    status === "executing" ||
    status === "awaiting_approval"
  ) {
    if (child?.metadata?.isCancelled || message.metadata?.isCancelled)
      return warning("已取消");
    if (child?.status === "error" || message.status === "error")
      return warning("已中断");
    if (!active) return warning("未收到回执");
  }
  switch (status) {
    case "cancelled":
      return warning("已取消");
    case "denied":
      return warning("已拒绝 · 未写入", request.error);
    case "error":
      return warning("写入失败", request.error ?? output);
    case "awaiting_approval":
      return { status: "待审批", pending: true };
    case "executing":
      return { status: "执行中", pending: true };
    case "pending":
      return { status: "待执行", pending: true };
  }
  if (!receipt) return warning("未收到回执");
  const result = parseNativeArguments(output);
  if (
    result?.error ||
    result?.success === false ||
    ["failed", "error"].includes(String(result?.status))
  )
    return warning("写入失败", result?.error ?? result?.message);
  if (args.dryRun === true || args.dryRun === "true" || result?.dryRun === true)
    return { status: "仅预览" };
  // Recall returns success; the VCP bridge can unwrap the DailyNote result.
  if (
    result?.success === true ||
    result?.status === "success" ||
    ((request.toolId ?? receipt.toolId) === "vcp:DailyNote" &&
      (result?.fileName || result?.targetFile))
  )
    return { status: "已保存", tone: "success" };
  return warning("未确认写入");
}

/** One selected assistant and its direct child only. A rerun can reuse provider IDs. */
export function nativeRecords(
  message: ChatMessageNode,
  result?: ChatMessageNode,
  preview?: RecordPreview
): NativeRecord[] {
  const requests = nativeHistoryRequests(message);
  const cards: NativeRecord[] = [];
  const key = (index: number) => `${message.id}:stream:${index}`;
  if (!requests.length && preview?.nodeId === message.id) {
    for (const call of preview.calls) {
      if (!isRecordCall(call)) continue;
      cards.push({
        nodeId: key(call.index),
        toolId: call.toolId,
        methodName: call.methodName,
        raw: call.text,
        pathBased: call.pathBased,
        fields: call.fields,
        activeField: call.activeField,
        streaming: !preview.interrupted,
        ...(preview.interrupted ? warning("已中断") : { status: "落笔中" }),
      });
    }
    return cards;
  }
  const child =
    result?.parentId === message.id && result.role === "tool"
      ? result
      : undefined;
  const receipts = receiptCalls(child);
  const results = nativeResultsById(child?.metadata?.nativeToolExchange);
  for (const request of requests) {
    const receipt = receipts.find(
      (call) => call.requestId === request.requestId
    );
    const { toolId, methodName } = identity(request, receipt);
    if (!toolId || !methodName || !nativeRecordKind(toolId, methodName))
      continue;
    const raw = resolveNativeHistoryCall(
      request,
      message,
      child && { [child.id]: child }
    ).arguments;
    cards.push({
      nodeId:
        request.previewIndex === undefined
          ? `${message.id}:request:${request.requestId}`
          : key(request.previewIndex),
      toolId,
      methodName,
      raw,
      streaming: false,
      ...recordStatus(
        request,
        receipt,
        raw,
        results.get(request.requestId),
        message,
        child
      ),
    });
  }
  return cards;
}
