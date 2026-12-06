// Copyright 2026 miaotouy(Github@miaotouy)
import { describe, expect, it } from "vitest";
import { textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import {
  graphProcessSlots,
  projectGraphPresentation,
} from "./graphPresentation";

function node(
  id: string,
  parentId: string | null,
  role: ChatMessageNode["role"] = "assistant"
): ChatMessageNode {
  return {
    id,
    parentId,
    role,
    childrenIds: [],
    status: "complete",
    content: textMessageParts(id),
    metadata: {},
  } as ChatMessageNode;
}

describe("tree presentation projection", () => {
  const dailyNoteRequest = `<<<[TOOL_REQUEST]>>>
tool_name:「始」DailyNote「末」,
command:「始」create「末」,
Content:「始ESCAPE」记录 <<<[TOOL_REQUEST]>>> 示例「末ESCAPE」
<<<[END_TOOL_REQUEST]>>>`;

  it("folds body VCP requests with their results and keeps the answer outside", () => {
    const root = node("root", null, "user"),
      request = node("request", "root"),
      result = node("result", "request", "tool"),
      final = node("final", "result");
    request.content = textMessageParts(dailyNoteRequest);
    request.metadata = { vcpResponse: { requestId: "vcp" } } as any;
    result.metadata = {
      vcpResponse: { requestId: "vcp", kind: "tool" },
      toolCall: { requestId: "note", toolName: "DailyNote", status: "success" },
    } as any;
    const source = { root, request, result, final };
    const group = projectGraphPresentation(
      source,
      "root",
      new Map()
    ).groupById.get("request")!;
    expect(
      group.slots.map((s) => [s.kind, s.members.map((m) => m.id)])
    ).toEqual([
      ["process", ["request", "result"]],
      ["message", ["final"]],
    ]);
    expect(group.slots[0]).toMatchObject({
      title: "DailyNote",
      expanded: false,
    });
    const opened = projectGraphPresentation(
      source,
      "root",
      new Map(),
      new Map([[group.slots[0].id, true]])
    ).groupById.get("request")!;
    expect(opened.slots[0].expanded).toBe(true);
    expect(opened.slots[0].members[0].content).toEqual(
      textMessageParts(dailyNoteRequest)
    );
  });

  it("summarizes text requests even when upstream result metadata is absent", () => {
    const first = node("first", "root"),
      second = node("second", "first"),
      final = node("final", "second");
    first.content = second.content = textMessageParts(dailyNoteRequest);
    expect(
      graphProcessSlots([first, second, final], new Map())[0]
    ).toMatchObject({
      kind: "process",
      title: "DailyNote × 2",
      members: [first, second],
      expanded: false,
    });
  });

  it.each([
    `正在记录。\n${dailyNoteRequest}`,
    `\`\`\`text\n${dailyNoteRequest}\n\`\`\``,
    `\`${dailyNoteRequest.replace(/\n/g, " ")}\``,
    dailyNoteRequest.replace(/TOOL_REQUEST/g, "TOOL_REQUEST_ESCAPE"),
    dailyNoteRequest.replace("<<<[END_TOOL_REQUEST]>>>", ""),
  ])("keeps prose, examples and unfinished requests visible (%#)", (text) => {
    const request = node("request", "root"),
      thinking = node("thinking", "request");
    request.content = textMessageParts(text);
    thinking.content = [];
    expect(
      graphProcessSlots([request, thinking], new Map()).map((s) => s.kind)
    ).toEqual(["message", "message"]);
  });

  it("folds continued mixed-result batches together and counts failed requests once", () => {
    const request = node("request", "root"),
      result = node("result", "request", "tool"),
      thinking = node("thinking", "result"),
      final = node("final", "thinking");
    const calls = [
      { requestId: "read", toolName: "ReadFile", status: "success" },
      { requestId: "search", toolName: "Search", status: "error" },
    ];
    request.content = [];
    request.metadata = { toolCallsRequested: calls } as any;
    result.metadata = { toolCalls: calls } as any;
    thinking.content = [];
    const slots = graphProcessSlots(
      [request, result, thinking, final],
      new Map()
    );
    expect(slots.map((s) => [s.kind, s.members.map((m) => m.id)])).toEqual([
      ["process", ["request", "result", "thinking"]],
      ["message", ["final"]],
    ]);
    expect(slots[0]).toMatchObject({
      failedToolCallCount: 1,
      expanded: false,
    });
    expect(slots[0].members[1]).toBe(result);
  });

  it("keeps terminal tool failures and message-level diagnostics visible", () => {
    const request = node("request", "root"),
      result = node("result", "request", "tool"),
      final = node("final", "result");
    request.content = [];
    result.metadata = {
      toolCall: { requestId: "read", toolName: "ReadFile", status: "error" },
    } as any;
    expect(
      graphProcessSlots([request, result], new Map()).find(
        (s) => s.id === result.id
      )
    ).toMatchObject({ kind: "message", members: [result] });
    result.metadata!.error = "Tool result could not be saved";
    expect(
      graphProcessSlots([request, result, final], new Map()).find(
        (s) => s.id === result.id
      )
    ).toMatchObject({ kind: "message", members: [result] });
  });

  it("keeps the root independent, ends groups at forks and respects compression owners", () => {
    const source = Object.fromEntries(
      [
        node("root", null),
        node("a", "root"),
        node("b", "a"),
        node("c", "b"),
        node("d", "c"),
        node("fork", "b"),
      ].map((n) => [n.id, n])
    );
    const result = projectGraphPresentation(
      source,
      "root",
      new Map([
        ["c", "one"],
        ["d", "two"],
      ])
    );
    expect(result.groupById.get("root")!.members.map((m) => m.id)).toEqual([
      "root",
    ]);
    expect(result.groupById.get("a")!.members.map((m) => m.id)).toEqual([
      "a",
      "b",
    ]);
    expect(result.memberToGroupId.get("c")).toBe("c");
    expect(result.memberToGroupId.get("d")).toBe("d");
    expect(result.memberToGroupId.get("fork")).toBe("fork");
  });

  it("shares tool ownership rules and exposes approvals and deliverables outside process capsules", () => {
    const root = node("root", null, "user"),
      call = node("call", "root"),
      tool = node("tool", "call", "tool"),
      final = node("final", "tool");
    call.content = [];
    call.metadata = {
      toolCallsRequested: [
        { requestId: "req", toolName: "ReadFile", status: "complete" },
      ],
    } as any;
    tool.metadata = {
      toolCall: { requestId: "req", toolName: "ReadFile", status: "complete" },
    } as any;
    const source = { root, call, tool, final };
    const result = projectGraphPresentation(source, "root", new Map());
    const group = result.groupById.get("call")!;
    expect(group.tailId).toBe("final");
    expect(
      group.slots.map((s) => [s.kind, s.members.map((m) => m.id)])
    ).toEqual([
      ["process", ["call", "tool"]],
      ["message", ["final"]],
    ]);
    tool.metadata!.toolCall!.status = "awaiting_approval";
    expect(
      projectGraphPresentation(source, "root", new Map())
        .groupById.get("call")!
        .slots.map((s) => s.kind)
    ).toEqual(["message", "message", "message"]);
    tool.metadata!.toolCall!.requestId = "unrelated";
    expect(
      projectGraphPresentation(source, "root", new Map()).memberToGroupId.get(
        "tool"
      )
    ).toBe("tool");
  });
});
