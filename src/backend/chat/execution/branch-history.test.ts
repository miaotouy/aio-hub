// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import {
  legacyMessageParts,
  textMessageParts,
} from "../../../shared/chat/content";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type { ParsedToolRequest } from "../../../shared/tool-calling/types";
import { wrapToolResultBatch } from "../../../utils/vcpToolBatch";
import { branchHistoryResult } from "./branch-history";

function node(
  id: string,
  text: string,
  options: Partial<ChatMessageNode> = {}
): ChatMessageNode {
  return {
    id,
    parentId: "parent",
    childrenIds: [],
    role: "user",
    status: "complete",
    content: textMessageParts(text),
    ...options,
  };
}

function request(
  methodName: string,
  nativeArgs?: ParsedToolRequest["nativeArgs"],
  args: ParsedToolRequest["args"] = {}
): ParsedToolRequest {
  return {
    methodName,
    nativeArgs,
    args,
    requestId: "request",
    toolId: "chat-runtime",
    toolName: methodName,
    rawBlock: "",
  };
}

it("filters the branch before taking the newest five matches and reports original offsets", () => {
  const matchedText = "K字😀".repeat(70) + "A.[x]\n请保留原话";
  const allowed = Array.from({ length: 6 }, (_, index) =>
    node(String(index), matchedText)
  );
  allowed[5].metadata = { userProfileDisplayName: "小橘" };
  const excluded = [
    node("root", matchedText, { parentId: null }),
    node("disabled", matchedText, { isEnabled: false }),
    node("summary", matchedText, { metadata: { isCompressionNode: true } }),
    node("system", matchedText, { role: "system" }),
    node("tool", matchedText, { role: "tool" }),
    node("native", matchedText, {
      role: "assistant",
      metadata: { toolCallFormat: "native" },
    }),
    node("raw-call", `<<<[TOOL_REQUEST]>>>\n${matchedText}`, {
      role: "assistant",
    }),
    node("raw-receipt", wrapToolResultBatch(matchedText), {
      role: "assistant",
    }),
    node("receipt", matchedText, {
      metadata: { vcpResponse: { kind: "tool", requestId: "remote" } },
    }),
    node("preset", matchedText, { metadata: { isPresetDisplay: true } }),
    node("greeting", matchedText, {
      role: "assistant",
      metadata: { isGreeting: true },
    }),
    node("event", matchedText, {
      metadata: { origin: { kind: "system", channel: "system_event" } },
    }),
    node("reasoning", "", {
      role: "assistant",
      content: legacyMessageParts("回答", matchedText),
    }),
  ];
  const path = [...allowed, ...excluded];

  const result = branchHistoryResult(
    request("search_sessions", { query: " a.[X] ", limit: 10 }),
    path
  );
  expect(result.status).toBe("success");
  const reply = JSON.parse(result.result);
  expect(reply).toMatchObject({
    kind: "history_reference",
    sessionId: "current",
    offsetUnit: "utf16",
  });
  expect(reply.matches.map(({ nodeId }: { nodeId: string }) => nodeId)).toEqual(
    ["5", "4", "3", "2", "1"]
  );
  const match = reply.matches[0];
  expect(match).toMatchObject({
    role: "user",
    author: "小橘",
    matchOffset: matchedText.indexOf("A.[x]"),
    truncated: true,
  });
  expect(
    matchedText.slice(match.offset, match.offset + match.excerpt.length)
  ).toBe(match.excerpt);
  const recovered = branchHistoryResult(
    request("read_session", {
      nodeId: match.nodeId,
      offset: match.offset,
      before: 0,
      after: 0,
    }),
    path
  );
  expect(JSON.parse(recovered.result).messages[0].text).toBe(
    matchedText.slice(match.offset)
  );
});

it("reads the closest eligible messages and returns exact body text without attachment details", () => {
  const anchor = node("answer", "", {
    role: "assistant",
    content: legacyMessageParts("第一行\n    第二行\n", "推理密文"),
    metadata: { agentDisplayName: "图书管理员" },
    virtualAttachments: [
      { id: "note", kind: "text", title: "附件标题", text: "附件正文" },
    ],
    localMedia: [
      {
        id: "image",
        type: "image",
        name: "附件名",
        path: "E:/附件.png",
        mimeType: "image/png",
        size: 32,
      },
    ],
  });
  const path = [
    node("old", "较早一条"),
    node("before", "旧要求：处理附件"),
    node("summary", "压缩摘要", {
      metadata: {
        isCompressionNode: true,
        compressedNodeIds: ["old", "before"],
      },
    }),
    anchor,
    node("hidden", "禁用", { isEnabled: false }),
    node("after", "下一条发言"),
    node("later", "再下一条发言"),
  ];

  const result = branchHistoryResult(
    request("read_session", undefined, {
      command: "read_session",
      nodeId: "answer",
      sessionId: "current",
    }),
    path
  );
  expect(result.status).toBe("success");
  expect(JSON.parse(result.result)).toMatchObject({
    kind: "history_reference",
    messages: [
      { nodeId: "before", text: "旧要求：处理附件" },
      {
        nodeId: "answer",
        author: "图书管理员",
        text: "第一行\n    第二行\n",
        offset: 0,
        truncated: false,
      },
      { nodeId: "after", text: "下一条发言" },
    ],
  });
  const search = branchHistoryResult(
    request("search_sessions", { query: "附件" }),
    path
  );
  expect(
    JSON.parse(search.result).matches.map(
      ({ nodeId }: { nodeId: string }) => nodeId
    )
  ).toEqual(["before"]);
  expect(result.result).not.toMatch(/推理密文|附件名|附件标题|附件正文|E:\//u);
  for (const nodeId of ["summary", "hidden", "sibling", "current-user"]) {
    expect(
      branchHistoryResult(request("read_session", { nodeId }), path).status
    ).toBe("error");
  }
});

it("quotes fenced examples and visible answers without exposing inline reasoning", () => {
  const example = [
    "协议示例",
    "```text",
    "<<<[TOOL_REQUEST]>>>",
    "tool_name:「始」example「末」",
    "<<<[END_TOOL_REQUEST]>>>",
    "<think>示范标签</think>",
    "```",
  ].join("\n");
  const path = [
    node(
      "old",
      "<think>隐藏推理</think>  原文\n<analysis>隐藏过程</analysis>结束",
      { role: "assistant" }
    ),
    node("example", example, { role: "assistant" }),
    node("partial", "开头<thinking>隐藏草稿", { role: "assistant" }),
  ];
  const search = branchHistoryResult(
    request("search_sessions", { query: "隐藏" }),
    path,
    ["analysis"]
  );
  expect(JSON.parse(search.result).matches).toEqual([]);
  const read = branchHistoryResult(
    request("read_session", { nodeId: "example" }),
    path,
    ["analysis"]
  );
  expect(
    JSON.parse(read.result).messages.map((m: { text: string }) => m.text)
  ).toEqual(["  原文\n结束", example, "开头"]);
});

it("reads and searches fenced receipt examples while excluding tool receipts", () => {
  const batch = wrapToolResultBatch("回执示例 <think>示范标签</think>");
  const legacy = "[[VCP调用结果信息汇总:回执示例 VCP调用结果结束]]";
  const assistant = [
    "上文",
    "````text",
    batch,
    "```",
    legacy,
    "````",
    "下文",
  ].join("\n");
  const user = ["~~~text", legacy, "~~~"].join("\r\n");
  const path = [
    node("answer", "<think>隐藏过程</think>" + assistant, {
      role: "assistant",
    }),
    node("question", user),
    node("tool-node", assistant, { role: "tool" }),
    node("tool-origin", user, {
      metadata: { origin: { kind: "tool", channel: "main_chat" } },
    }),
    node("vcp-origin", user, {
      metadata: { vcpResponse: { kind: "tool", requestId: "remote" } },
    }),
    node("raw-receipt", assistant + "\n" + legacy),
    node("partial-receipt", ["```text", batch].join("\n")),
    node(
      "crossing-receipt",
      "```text\n" + wrapToolResultBatch("回执示例\n```")
    ),
  ];

  const search = branchHistoryResult(
    request("search_sessions", { query: "回执示例" }),
    path
  );
  expect(JSON.parse(search.result).matches).toMatchObject([
    { nodeId: "question", matchOffset: user.indexOf("回执示例") },
    { nodeId: "answer", matchOffset: assistant.indexOf("回执示例") },
  ]);
  for (const [nodeId, text] of [
    ["answer", assistant],
    ["question", user],
  ]) {
    const read = branchHistoryResult(
      request("read_session", { nodeId, before: 0, after: 0 }),
      path
    );
    expect(read.status).toBe("success");
    expect(JSON.parse(read.result).messages).toMatchObject([{ nodeId, text }]);
  }
  for (const { id: nodeId } of path.slice(2)) {
    expect(
      branchHistoryResult(request("read_session", { nodeId }), path).status
    ).toBe("error");
  }
});

it("caps context and continues an anchor at the exact next position", () => {
  const body = "首😀".repeat(3700) + "最后一行\n";
  const path = Array.from({ length: 9 }, (_, index) =>
    node(String(index), index === 4 ? body : "邻居".repeat(1000))
  );
  const first = branchHistoryResult(
    request("read_session", { nodeId: "4", before: 20, after: 20 }),
    path
  );
  expect(first.status).toBe("success");
  const { messages } = JSON.parse(first.result);
  expect(messages.map(({ nodeId }: { nodeId: string }) => nodeId)).toEqual([
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
  ]);
  expect(
    messages.reduce(
      (total: number, entry: { text: string }) => total + entry.text.length,
      0
    )
  ).toBeLessThanOrEqual(6000);
  const firstPage = messages[3];
  expect(firstPage.truncated).toBe(true);
  expect(firstPage.nextOffset).toBe(firstPage.text.length);

  const second = branchHistoryResult(
    request("read_session", undefined, {
      command: "read_session",
      nodeId: "4",
      before: "0",
      after: "0",
      offset: String(firstPage.nextOffset),
    }),
    path
  );
  const {
    messages: [secondPage],
  } = JSON.parse(second.result);
  const last = branchHistoryResult(
    request("read_session", {
      nodeId: "4",
      before: 0,
      after: 0,
      offset: secondPage.nextOffset,
    }),
    path
  );
  const {
    messages: [lastPage],
  } = JSON.parse(last.result);
  expect(secondPage.offset).toBe(firstPage.nextOffset);
  expect(lastPage.offset).toBe(secondPage.nextOffset);
  expect(firstPage.text + secondPage.text + lastPage.text).toBe(body);
  expect(lastPage.nextOffset).toBeUndefined();
});

it("rejects out-of-scope and invalid arguments in both protocols", () => {
  const path = [node("message", "match")];
  for (const invalid of [
    request("search_sessions", {
      query: "match",
      sessionId: "another-session",
    }),
    request("search_sessions", { query: "match", limit: "2" }),
    request("search_sessions", { query: " " }),
    request("search_sessions", { query: "match", command: "search_sessions" }),
    request("read_session", { nodeId: "message", branchId: "other" }),
    request("read_session", { nodeId: "message", before: -1 }),
    request("read_session", { nodeId: "message", offset: 6 }),
    request("read_session", undefined, { nodeId: "message", after: "1.5" }),
    request("read_session", undefined, {
      nodeId: "message",
      sessionId: "sibling",
    }),
    request("other_method", { query: "match" }),
  ]) {
    const result = branchHistoryResult(invalid, path);
    expect(result.status).toBe("error");
    expect(typeof JSON.parse(result.result).error).toBe("string");
  }
});

it("searches saved branches once, leaves out the current input subtree, and reads along the selected path", () => {
  const shared = node("shared", "原话共有", {
    timestamp: "2026-01-01T01:00:00Z",
  });
  const main = node("main", "原话主线", {
    parentId: shared.id,
    timestamp: "2026-01-01T04:00:00Z",
  });
  const side = node("side", "原话旁支", {
    parentId: shared.id,
    timestamp: "2026-01-01T02:00:00Z",
    updatedAt: "2026-01-01T05:00:00Z",
  });
  const left = node("left", "左侧后续", { parentId: side.id });
  const right = node("right", "右侧后续", { parentId: side.id });
  const input = node("input", "原话第一条合并输入", { parentId: main.id });
  const nextInput = node("next-input", "原话第二条合并输入", {
    parentId: input.id,
  });
  const running = node("running", "原话本轮生成", {
    parentId: nextInput.id,
    role: "assistant",
  });
  const newSibling = node("new-sibling", "原话本轮的另一条回复", {
    parentId: input.id,
    role: "assistant",
  });
  const path = [shared, main];
  const nodes = Object.fromEntries(
    [
      shared,
      main,
      side,
      left,
      right,
      input,
      nextInput,
      running,
      newSibling,
    ].map((entry) => [entry.id, entry])
  );
  const options = { nodes, firstInputNodeId: input.id };
  const call = (name: string, args: ParsedToolRequest["nativeArgs"]) =>
    branchHistoryResult(request(name, args), path, [], options);

  expect(
    JSON.parse(call("search_sessions", { query: "原话" }).result).matches
  ).toMatchObject([
    { nodeId: side.id, onCurrentPath: false },
    { nodeId: main.id, onCurrentPath: true },
    { nodeId: shared.id, onCurrentPath: true },
  ]);
  expect(
    JSON.parse(call("read_session", { nodeId: shared.id }).result).messages
  ).toMatchObject([{ nodeId: shared.id }, { nodeId: main.id }]);
  expect(
    JSON.parse(call("read_session", { nodeId: side.id }).result)
  ).toMatchObject({
    messages: [{ nodeId: shared.id }, { nodeId: side.id }],
    nextBranches: [{ nodeId: left.id }, { nodeId: right.id }],
  });
  expect(call("read_session", { nodeId: running.id }).status).toBe("error");
});

it("reads a mentioned branch from its last visible message and pages back without exposing private content", () => {
  const tool = node("tool", "工具密文", { role: "tool" });
  const files = node("files", "", {
    virtualAttachments: [
      { id: "note", kind: "text", title: "附件密文", text: "附件原文" },
    ],
  });
  const first = node("first", "第一条");
  const second = node("second", "<private>思考密文</private>第二条", {
    role: "assistant",
  });
  const third = node("third", "第三条");
  const final = node("final", "<thought>思考密文</thought>第四条", {
    role: "assistant",
    virtualAttachments: files.virtualAttachments,
  });
  const path = [first, tool, second, third, final, files];
  const options = {
    sessionId: "k7m2",
    tagsForNode: (entry: ChatMessageNode) =>
      entry.id === second.id ? ["private"] : ["thought"],
  };
  const call = (name: string, args = {}, sourcePath = path) =>
    branchHistoryResult(request(name, args), sourcePath, [], options);
  const tail = call("read_session", { sessionId: "k7m2" });
  expect(tail.status).toBe("success");
  expect(JSON.parse(tail.result)).toMatchObject({
    sessionId: "k7m2",
    nodeId: final.id,
    firstNodeId: second.id,
    totalReadable: 4,
    hasEarlier: true,
    skipped: { toolInteractions: 1, attachmentOnly: 1 },
    messages: [
      { nodeId: second.id, text: "第二条" },
      { nodeId: third.id, text: "第三条" },
      { nodeId: final.id, text: "第四条", attachmentCount: 1 },
    ],
  });
  expect(tail.result).not.toMatch(/密文|附件原文/u);
  for (const nodeId of ["", "last"])
    expect(call("read_session", {sessionId:"k7m2",nodeId}).result).toBe(tail.result);
  const earlier = call("read_session", {
    sessionId: "k7m2",
    nodeId: second.id,
    before: 3,
    after: 0,
  });
  expect(JSON.parse(earlier.result)).toMatchObject({
    firstNodeId: first.id,
    hasEarlier: false,
    messages: [{ nodeId: first.id }, { nodeId: second.id }],
  });
  expect(
    JSON.parse(
      call("search_sessions", { sessionId: "k7m2", query: "密文" }).result
    ).matches
  ).toEqual([]);
  expect(
    JSON.parse(
      call("read_session", { sessionId: "k7m2" }, [tool, files]).result
    )
  ).toMatchObject({
    messages: [],
    totalReadable: 0,
    firstNodeId: null,
    hasEarlier: false,
  });
  expect(
    call("read_session", { sessionId: "other", nodeId: first.id }).status
  ).toBe("error");
  expect(call("read_session", { sessionId: "k7m2", offset: 2 }).status).toBe(
    "error"
  );
  expect(
    call("read_session", { sessionId: "k7m2", nodeId: "sibling" }).status
  ).toBe("error");
});
