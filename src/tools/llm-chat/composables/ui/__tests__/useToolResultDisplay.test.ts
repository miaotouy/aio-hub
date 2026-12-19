// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";
import { useToolResultDisplay } from "../useToolResultDisplay";
import {
  formatToolResult,
  nativeResultRows,
  previewToolResult,
} from "../../../utils/toolResultContent";
afterEach(() => vi.useRealTimers());
// Protect timely first output, bounded trailing refresh and authoritative completion after cancellation.
it("shows first text immediately, coalesces live updates and flushes completion", async () => {
  vi.useFakeTimers();
  const source = ref(""),
    expanded = ref(true),
    streaming = ref(true);
  const scope = effectScope();
  const display = scope.run(() =>
    useToolResultDisplay({
      source: () => source.value,
      expanded: () => expanded.value,
      streaming: () => streaming.value,
    })
  )!;
  source.value = '{"first":';
  expect(display.content.value).toBe(source.value);
  source.value = '{"first":1';
  source.value = '{"first":12';
  expect(display.content.value).toBe('{"first":');
  await vi.advanceTimersByTimeAsync(100);
  expect(display.content.value).toBe('{"first":12');
  source.value = '{"first":123}';
  streaming.value = false;
  expect(display.content.value).toBe('{\n  "first": 123\n}');
  await vi.advanceTimersByTimeAsync(200);
  expect(display.content.value).toBe('{\n  "first": 123\n}');
  expanded.value = false;
  source.value =
    "[[AIO工具调用结果信息汇总:\r\nlatest\r\nAIO工具调用结果结束]]";
  expect(display.preview.value).toBe("latest");
  expect(display.content.value).toBe("");
  expanded.value = true;
  expect(display.content.value).toBe("latest");
  streaming.value = true;
  source.value = "pending";
  scope.stop();
  await vi.advanceTimersByTimeAsync(200);
  expect(display.content.value).toBe("latest");
});
it("keeps nested JSON values, escaped keys and surrounding tool text intact", () => {
  const value = {
    'quoted"key': [1, null, { a: { b: { c: [true, "value"] } } }],
  };
  const result = formatToolResult(
    `[[AIO工具调用结果信息汇总:\r\nBefore\r\n${JSON.stringify(value)}\r\nAfter\r\nAIO工具调用结果结束]]`
  );
  expect(
    JSON.parse(result.slice(result.indexOf("{"), result.lastIndexOf("}") + 1))
  ).toEqual(value);
  expect(result.startsWith("Before\n")).toBe(true);
  expect(result.endsWith("\nAfter")).toBe(true);
  expect(formatToolResult('{"partial":')).toBe('{"partial":');
});

it("renders command streams as lines with exit status while keeping unrelated JSON intact", () => {
  const receipt = {exitCode: 1, stdout: "one\r\ntwo", stderr: "\x1b[31merror\x1b[0m", truncated: true, durationMs: 5};
  const text = formatToolResult(JSON.stringify(receipt));
  expect(text).toContain("one\ntwo");
  expect(text).toContain("退出码 1");
  expect(text).toContain("已截断");
  expect(text).toMatch(/标准错误\nerror$/);
  const other = {...receipt, custom: 1};
  expect(JSON.parse(formatToolResult(JSON.stringify(other)))).toEqual(other);
});

// Collapsed VCP results show useful result text, while the saved batch remains intact.
it("previews framed VCP results without protocol wrappers", () => {
  const stamp = "2026-10-30T11:16:59.391+08:00";
  const raw = `<<<[ROLE_DIVIDE_USER]>>>\n<<<[VCP_TOOL_BATCH_START:${stamp}]>>>\n[[VCP调用结果信息汇总:\n- 工具名称: DailyNote\n- 执行状态: SUCCESS\n- 返回内容: done\nVCP调用结果结束]]\n<<<[VCP_TOOL_BATCH_END:${stamp}]>>>\n<<<[END_ROLE_DIVIDE_USER]>>>`;
  expect(previewToolResult(raw)).toBe(
    "- 工具名称: DailyNote\n- 执行状态: SUCCESS\n- 返回内容: done"
  );
  expect(formatToolResult(raw)).toBe(raw);
});

it("pairs native results by ID even with repeated names and keeps edited text authoritative", () => {
  const calls = [
    { requestId: "a", toolName: "查看", status: "success" },
    { requestId: "b", toolName: "查看", status: "error" },
  ];
  const first = "回执\n\n查看\n正文里的同名标题";
  const second = JSON.stringify({ status: "error", error: "图片丢失" });
  const source = `查看\n${first}\n\n查看\n图片丢失`;
  const exchange = {
    target: { adapterId: "openai-responses" as const, profileId: "p", modelId: "m" },
    display: { assistant: "", result: source },
    messages: [
      { role: "tool" as const, toolCallId: "b", content: second },
      { role: "tool" as const, toolCallId: "a", content: first },
    ],
  };
  expect(nativeResultRows(calls, exchange, source)).toEqual([first, "图片丢失"]);
  expect(nativeResultRows(calls, exchange, "修改后的回执")).toBeUndefined();
  expect(nativeResultRows(calls, {
    ...exchange,
    messages: [{ role: "tool", content: exchange.messages.map(m => ({
      type: "tool_result", toolResultId: m.toolCallId, toolResultContent: m.content,
    })) }],
  }, source)).toEqual([first, "图片丢失"]);
});
