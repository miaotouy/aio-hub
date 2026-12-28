// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { legacyMessageParts, textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import { projectMessagePresentation } from "../messagePresentation";
import { nativeRecords } from "../nativeRecords";
import { projectMessageProcesses } from "../messageProcesses";
import { getPresentationCharacterCount } from "../../composables/ui/useMessagePresentation";

function node(
  id: string,
  role: ChatMessageNode["role"],
  parentId: string | null,
  text = ""
): ChatMessageNode {
  return {
    id,
    role,
    parentId,
    childrenIds: [],
    status: "complete",
    content: textMessageParts(text),
    metadata: role === "assistant" ? { agentId: "agent" } : {},
  };
}
function loop(commentary = "") {
  const a = node("a", "assistant", "u", commentary);
  a.metadata!.toolCallsRequested = [
    { requestId: "read", toolName: "read", args: {}, status: "completed" },
  ];
  const t = node("t", "tool", "a", "result");
  t.metadata!.toolCall = {
    requestId: "read",
    toolName: "read",
    status: "success",
  };
  return [
    node("u", "user", null, "question"),
    a,
    t,
    node("f", "assistant", "t", "answer"),
  ];
}
function run(
  nodes: ChatMessageNode[],
  extra: Partial<ChatGenerationSnapshot> = {}
): ChatGenerationSnapshot {
  return {
    id: "run",
    operationId: "op",
    sessionId: "session",
    assistantNodeId: "a",
    acceptedSessionRevision: 1,
    acceptedAt: 1000,
    updatedAt: 9000,
    revision: 1,
    status: "completed",
    binding: {
      agentId: "agent",
      agentRevision: 1,
      profileId: "p",
      modelId: "m",
    },
    sessionRevision: 1,
    ownerId: "owner",
    sequence: 1,
    streamBytes: 0,
    nodeIds: nodes
      .filter((node) => node.role !== "user")
      .map((node) => node.id),
    ...extra,
  };
}
function project(
  nodes: ChatMessageNode[],
  runs: ChatGenerationSnapshot[] = [],
  choices = new Map<string, boolean>(),
  compact = true,
  autoCollapseTurnProcess = true
) {
  return projectMessageProcesses(
    projectMessagePresentation(nodes, compact),
    runs,
    choices,
    compact,
    autoCollapseTurnProcess
  );
}
function topology(p: ReturnType<typeof project>) {
  expect(p.groups.flatMap((group) => group.slotIds)).toEqual(
    p.slots.map((slot) => slot.id)
  );
  p.slots.forEach((slot, index) =>
    expect(p.rows.get(slot.id)?.index).toBe(index)
  );
}

const explanation = [
  "三个进程同时操作同一个构建目录时，Cargo 会等待目录锁释放。开发服务正在编译，后台验证又启动一次构建，编辑器的工作区检查也会参与竞争。即使机器还有空闲内存，这些任务也只能排队访问被占用的目录，所以控制台会持续显示等待提示。",
  "可以先把后台验证安排到开发编译结束之后，再检查编辑器是否启用了保存时检查。确实需要并行构建时，给任务分别配置独立的输出目录，代价是增加磁盘占用和重复编译。日常只查看差异与源码时，轻量编辑器也能满足需要，具体选择取决于是否依赖调试器。",
];

describe("message process projection", () => {
  it("keeps reading rows outside both folds, preserving original diagnostic addresses and source order", () => {
    const nodes = loop("先记下来");
    const request = nodes[1];
    const pending = nodes.slice(0, 2);
    request.status = "generating";
    delete request.metadata!.toolCallsRequested;
    const live = projectMessageProcesses(
      projectMessagePresentation(pending, true),
      [run(pending, { status: "running" })],
      new Map(),
      true,
      true,
      undefined,
      new Set([request.id]),
      new Set([request.id])
    );
    topology(live);
    const reading = live.slots.at(-1)!;
    expect(reading.kind).toBe("records");
    expect(live.rows.get(request.id)).not.toBe(live.rows.get(reading.id));
    request.status = "complete";
    request.metadata!.toolCallFormat = "native";
    request.metadata!.toolCallsRequested = [
      {
        requestId: "read",
        toolName: "工具",
        args: { Content: "一" },
        toolId: "vcp:DailyNote",
        methodName: "create",
        status: "completed",
      },
    ];
    const closed = project(nodes, [run(nodes)]);
    const header = closed.slots[1];
    expect(header).toMatchObject({ kind: "turn", expanded: false });
    expect(closed.slots.map((s) => s.id)).toEqual([
      "u",
      header.id,
      reading.id,
      "f",
    ]);
    const expanded = project(nodes, [run(nodes)], new Map([[header.id, true]]));
    for (const p of [closed, expanded]) {
      topology(p);
      expect(
        p.slots.filter((s) => s.kind === "records").map((s) => s.id)
      ).toEqual([reading.id]);
      expect(p.slots[p.rows.get(request.id)!.index].members).toContain(request);
      expect(p.rows.get(request.id)!.index).toBeLessThan(
        p.rows.get(reading.id)!.index
      );
    }
  });

  it("pairs same-method records by stream index then request ID, even when receipts arrive in reverse", () => {
    const [, a, t] = loop();
    delete a.metadata!.toolCallsRequested;
    const calls = [3, 6, 8].map((index, i) => ({
      index,
      toolId: i === 1 ? "other" : "vcp:DailyNote",
      methodName: "create",
      name: "同名",
      text: `{"Content":"${i}`,
      length: 13,
    }));
    const streaming = nativeRecords(a, undefined, { nodeId: a.id, calls });
    expect(streaming.map((card) => card.raw)).toEqual([
      calls[0].text,
      calls[2].text,
    ]);
    const requests = calls.map((call, i) => ({
      toolName: call.name,
      requestId: `call-${i}`,
      previewIndex: call.index,
      toolId: call.toolId,
      methodName: call.methodName,
      args: { Content: String(i) },
      nativeArguments: call.text + '"}',
      status: "completed" as const,
    }));
    a.metadata!.toolCallFormat = "native";
    a.metadata!.toolCallsRequested = requests;
    t.metadata = {
      toolCallFormat: "native",
      toolCalls: requests
        .map((r) => ({ ...r, rawArgs: r.args, status: "success" as const }))
        .reverse(),
      nativeToolExchange: {
        target: {
          profileId: "p",
          modelId: "m",
          adapterId: "openai-chat-completions",
        },
        display: { assistant: "", result: "" },
        messages: requests
          .map((r, i) => ({
            role: "tool" as const,
            toolCallId: r.requestId,
            content: JSON.stringify({ success: i === 0 }),
          }))
          .reverse(),
      },
    };
    const saved = nativeRecords(a, t, { nodeId: a.id, calls });
    expect(saved.map((card) => card.nodeId)).toEqual(
      streaming.map((card) => card.nodeId)
    );
    expect(saved.map((card) => card.tone)).toEqual(["success", "warning"]);
    requests[0].nativeArguments = '{"Content":"重写"}';
    expect(nativeRecords(a, t)[0]).toMatchObject({
      raw: requests[0].nativeArguments,
      tone: "warning",
    });
    expect(nativeRecords(a, { ...t, parentId: "another-branch" })[0].tone).toBe(
      "warning"
    );
    expect(nativeRecords(a, t)[1].raw).toBe(requests[2].nativeArguments);
  });

  it("treats a successful dry run as a preview, and only recovers identity from the selected receipt", () => {
    const [, a, t] = loop();
    const args = { key: "entry", replaceWith: "", targetContent: "old" };
    const request = {
      toolName: "修改",
      requestId: "call_0",
      args,
      status: "completed" as const,
    };
    a.metadata = { toolCallFormat: "native", toolCallsRequested: [request] };
    const receipt = {
      ...request,
      toolId: "recall-basic",
      methodName: "updateEntryContent",
      rawArgs: args,
      status: "success" as const,
    };
    t.metadata = {
      toolCallFormat: "native",
      toolCalls: [receipt],
      nativeToolExchange: {
        target: {
          adapterId: "gemini-generate-content",
          profileId: "p",
          modelId: "m",
        },
        display: { assistant: "", result: "" },
        messages: [
          {
            role: "tool",
            content: [
              {
                type: "tool_result",
                toolResultId: "",
                toolName: "change",
                toolResultContent: '{"success":true,"dryRun":true}',
              },
            ],
          },
        ],
      },
    };
    expect(nativeRecords(a, t)).toMatchObject([
      { status: "仅预览", methodName: "updateEntryContent" },
    ]);
    expect(nativeRecords(a, { ...t, parentId: "sibling" })).toEqual([]);
    t.metadata.toolCalls![0].status = "denied";
    expect(nativeRecords(a, t)).toMatchObject([
      { tone: "warning", raw: JSON.stringify(args) },
    ]);
  });

  it("keeps the dispatch card outside both step and turn folding", () => {
    const nodes = loop();
    nodes[2].metadata!.toolCall!.resultMetadata = {
      backgroundTask: { taskId: "task", childSessionId: "child" },
    };
    for (const runs of [[], [run(nodes)]]) {
      const presentation = project(nodes, runs);
      expect(presentation.slots.find((slot) => slot.id === "t")).toMatchObject({
        kind: "message",
        message: nodes[2],
      });
    }
  });

  it("keeps an external dispatch receipt visible in a collapsed turn", () => {
    const nodes = loop();
    nodes[2].metadata!.toolCall!.resultMetadata = {
      externalAgentTask: { taskId: "task", linkId: "link", executor: "Codex" },
    };
    const presentation = project(nodes, [run(nodes)]);
    expect(presentation.slots.find((slot) => slot.id === "t")).toMatchObject({
      kind: "message",
      message: nodes[2],
    });
  });

  it("uses text VCP calls as process steps and keeps a terminal request inside the process", () => {
    const nodes = loop();
    const requestText = `<<<[TOOL_REQUEST]>>>
tool_name:「始」read「末」
<<<[END_TOOL_REQUEST]>>>`;
    nodes[1].content = textMessageParts(requestText);
    delete nodes[1].metadata!.toolCallsRequested;
    nodes[1].metadata!.vcpResponse = {
      requestId: "vcp",
      kind: "assistant",
    } as any;
    nodes[2].metadata!.vcpResponse = { requestId: "vcp", kind: "tool" } as any;
    const p = project(nodes, [run(nodes)]);
    expect(p.slots.map((s) => s.kind)).toEqual([
      "message",
      "process",
      "message",
    ]);
    expect(p.slots[1]).toMatchObject({
      bounded: true,
      expanded: false,
      members: nodes.slice(1, 3),
    });
    expect(project(nodes).slots[1].title).toBe("read");
    const unfinished = nodes.slice(0, 2);
    unfinished.push(node("next", "assistant", "a", requestText));
    const pending = project(unfinished, [run(unfinished)]);
    expect(pending.slots[1].members).toEqual(unfinished.slice(1));
    topology(p);
    topology(pending);
  });

  it("keeps a single answer with reasoning in its existing message and leaves noncompact layouts flat", () => {
    const nodes = loop();
    const answer = nodes[3];
    answer.content = legacyMessageParts("answer", "reasoning");
    expect(
      project([nodes[0], answer], [run([answer])]).slots.map((s) => s.kind)
    ).toEqual(["message", "message"]);
    expect(
      project(nodes, [run(nodes)], new Map(), false).slots.map((s) => s.message)
    ).toEqual(nodes);
  });

  it("groups legacy silent tool loops without inventing a turn duration", () => {
    const nodes = loop();
    const p = project(nodes);
    expect(p.slots.map((s) => s.kind)).toEqual([
      "message",
      "process",
      "message",
    ]);
    expect(p.slots[1]).toMatchObject({
      title: "read",
      expanded: false,
      bounded: true,
    });
    expect(p.slots[1].members).toEqual(nodes.slice(1, 3));
    expect(p.rows.get("t")?.index).toBe(1);
    expect(p.navigationPoints).toHaveLength(1);
    topology(p);
  });

  it("folds commentary on completion and projects separate step tracks when manually opened", () => {
    const nodes = loop("先检查文件");
    const runs = [run(nodes)];
    const closed = project(nodes, runs);
    const entry = closed.slots[1];
    expect(entry).toMatchObject({
      kind: "turn",
      title: "用时 8秒",
      expanded: false,
    });
    expect(closed.slots.map((s) => s.message.id)).toEqual(["u", "a", "f"]);
    expect(closed.rows.get("t")?.index).toBe(1);
    const open = project(nodes, runs, new Map([[entry.id, true]]));
    expect(open.slots.map((s) => s.kind)).toEqual([
      "message",
      "turn",
      "message",
      "process",
      "message",
    ]);
    expect(open.rows.get("a")?.index).toBe(2);
    expect(open.rows.get("t")?.index).toBe(3);
    topology(closed);
    topology(open);
  });

  it.each([
    ["Markdown", explanation.join("\n\n")],
    [
      "HTML",
      `<section>${explanation.map((p) => `<p>${p}</p>`).join("")}</section>`,
    ],
    [
      "VCP body with request",
      `${explanation.join("\n\n")}\n<<<[TOOL_REQUEST]>>>\ntool_name:「始」DailyNote「末」\n<<<[END_TOOL_REQUEST]>>>`,
    ],
    [
      "long unstructured prose",
      "Cargo serializes access to a shared build directory while a compiler owns its lock. Running a development server, background validation and editor checks together can therefore leave the later jobs waiting even when the machine still has available memory. Schedule validation after the current compilation has finished, or assign separate output directories when parallel builds are necessary. Separate directories consume additional disk space and may compile the same dependencies more than once, so choose this option according to the actual development workload.",
    ],
  ])(
    "keeps a substantial %s reply visible before a follow-up tool call",
    (_, body) => {
      const nodes = loop(body);
      const runs = [run(nodes)];
      const closed = project(nodes, runs);
      const entry = closed.slots.find((slot) => slot.kind !== "message")!;
      expect(
        closed.slots
          .filter((slot) => slot.kind === "message")
          .map((slot) => slot.message)
      ).toEqual([nodes[0], nodes[1], nodes[3]]);
      expect(entry.members).toEqual([nodes[2]]);
      expect(entry.expanded).toBe(false);
      expect(closed.rows.get("a")?.index).not.toBe(closed.rows.get("t")?.index);
      const open = project(nodes, runs, new Map([[entry.id, true]]));
      expect(
        open.slots
          .filter((slot) => slot.kind === "message")
          .map((slot) => slot.message)
      ).toEqual([nodes[0], nodes[1], nodes[3]]);
      topology(closed);
      topology(open);
    }
  );

  it.each([
    "<<<DailyNoteStart>>>\nContent: 一页\n<<<DailyNoteEnd>>>",
    "<<<[TOOL_REQUEST]>>>\ntool_name:「始」DailyNote「末」\ncommand:「始」create「末」\nContent:「始」一页「末」\n<<<[END_TOOL_REQUEST]>>>",
  ])("keeps a diary in the assistant text readable when its receipt folds: %s", text => {
    const nodes = loop(text);
    const p = project(nodes, [run(nodes)]);
    expect(p.slots[1]).toMatchObject({kind:"message",message:nodes[1]});
    expect(p.slots[2]).toMatchObject({kind:"process",expanded:false,members:[nodes[2]]});
    topology(p);
  });

  it("keeps a rich reply between tool batches visible even when the whole turn is manually closed", () => {
    const nodes = loop("先检查文件");
    const body = node("body", "assistant", "t", explanation.join("\n\n"));
    const request = node(
      "request",
      "assistant",
      "body",
      `<<<[TOOL_REQUEST]>>>
tool_name:「始」reader「末」
content:「始」${explanation.join("\n\n")}「末」
<<<[END_TOOL_REQUEST]>>>`
    );
    nodes.splice(3, 0, body, request);
    nodes[5].parentId = "request";
    const runs = [run(nodes)];
    const initial = project(nodes, runs);
    const entry = initial.slots.find((slot) => slot.kind === "turn")!;
    const closed = project(nodes, runs, new Map([[entry.id, false]]));
    expect(
      closed.slots
        .filter((slot) => slot.kind === "message")
        .map((slot) => slot.message.id)
    ).toEqual(["u", "body", "f"]);
    expect(entry.members.map((member) => member.id)).toEqual([
      "a",
      "t",
      "request",
    ]);
    const open = project(nodes, runs, new Map([[entry.id, true]]));
    expect(
      open.slots
        .filter((slot) => slot.kind === "message")
        .map((slot) => slot.message.id)
    ).toEqual(["u", "a", "body", "f"]);
    topology(closed);
    topology(open);
  });

  it.each([
    [
      "HTML styling",
      `<style>${".card { color: red; padding: 10px; }".repeat(30)}</style><p>我再查一下。</p>`,
    ],
    ["link target", `[我再查一下](https://example.com/${"path/".repeat(200)})`],
    [
      "inline reasoning",
      `<think>${explanation.join("\n\n")}</think>我再查一下。`,
    ],
    [
      "VCP arguments",
      `我再查一下。<<<[TOOL_REQUEST]>>>\ntool_name:「始」read「末」\ncontent:「始」${explanation.join("\n\n")}「末」\n<<<[END_TOOL_REQUEST]>>>`,
    ],
  ])("still folds short commentary with long %s", (_, body) => {
    const nodes = loop(body);
    const p = project(nodes, [run(nodes)]);
    expect(p.slots[1]).toMatchObject({
      kind: "turn",
      expanded: false,
      members: nodes.slice(1, 3),
    });
    topology(p);
  });

  it("rechecks edited or streamed bodies and preserves reasoning separately from the visible reply", () => {
    const nodes = loop("检查中");
    const runs = [run(nodes)];
    expect(project(nodes, runs).slots[1].kind).toBe("turn");
    nodes[1].content = legacyMessageParts(
      explanation.join("\n\n"),
      "reasoning"
    );
    for (const status of ["running", "completed"] as const) {
      const p = project(nodes, [{ ...runs[0], status }]);
      expect(p.slots[1]).toMatchObject({ kind: "message", message: nodes[1] });
      topology(p);
    }
    nodes[1].content = textMessageParts("检查完毕");
    expect(project(nodes, runs).slots[1].kind).toBe("turn");
  });

  it("keeps the tool batch heading from preview through execution and completed history", () => {
    const nodes = loop();
    const [, request, receipt, answer] = nodes;
    request.content = legacyMessageParts(
      "",
      "**Planning parallel calls**\n\nDetails"
    );
    answer.content = legacyMessageParts("answer", "**Final answer**");
    const pending = nodes.slice(0, 2);
    const calls = request.metadata!.toolCallsRequested;
    delete request.metadata!.toolCallsRequested;
    request.status = "generating";
    const preview = projectMessageProcesses(
      projectMessagePresentation(pending, true),
      [],
      new Map(),
      true,
      true,
      undefined,
      new Set([request.id])
    );
    expect(preview.slots[1].title).toBe("Planning parallel calls");
    request.metadata!.toolCallsRequested = calls;
    request.status = "complete";
    receipt.status = "generating";
    receipt.metadata!.toolCall!.status = "executing";
    const running = nodes.slice(0, 3);
    const runs = [run(running, { status: "running" })];
    const id = project(running, runs).slots[1].id;
    expect(
      project(running, runs, new Map([[id, false]])).slots[1]
    ).toMatchObject({
      title: "执行中 · Planning parallel calls",
      spinning: true,
    });
    receipt.status = "complete";
    receipt.metadata!.toolCall!.status = "success";
    expect(project(nodes, [run(nodes)]).slots[1].title).toBe(
      "Planning parallel calls · 用时 8秒"
    );
    expect(project(nodes).slots[1].title).toBe("Planning parallel calls");
    request.content = legacyMessageParts("", "Some **ordinary** reasoning");
    expect(project(nodes).slots[1].title).toBe("read");
  });

  it("uses the corresponding request when commentary separates tool receipts", () => {
    const nodes = loop("first");
    nodes[1].content = legacyMessageParts("first", "### 查找文件");
    const second = node("next", "assistant", "t");
    second.content = legacyMessageParts("second", "**读取配置**");
    second.metadata = nodes[1].metadata;
    nodes.splice(3, 0, second, {
      ...nodes[2],
      id: "result",
      parentId: second.id,
    });
    nodes[5].parentId = "result";
    expect(
      project(nodes)
        .slots.filter((s) => s.kind === "process")
        .map((s) => s.title)
    ).toEqual(["查找文件", "读取配置"]);
    expect(project(nodes, [run(nodes)]).slots[1].title).toBe("用时 8秒");
  });

  it("merges a silent turn into one disclosure and retains the final answer's reasoning", () => {
    const nodes = loop();
    nodes[3].content = legacyMessageParts("answer", "final reasoning");
    const p = project(nodes, [run(nodes)]);
    expect(p.slots[1]).toMatchObject({
      kind: "process",
      bounded: true,
      expanded: false,
    });
    expect(p.slots[2].message).toBe(nodes[3]);
    expect(getPresentationCharacterCount(new Map(), nodes[3])).toBe(6);
    topology(p);
  });

  it.each(["", "先检查文件"])(
    "keeps a completed turn expanded with auto collapse disabled and honors manual choices (commentary: %s)",
    (commentary) => {
      const nodes = loop(commentary);
      nodes.splice(2, 0, node("thinking", "assistant", "a"));
      nodes[3].parentId = "thinking";
      const runs = [run(nodes)];
      const open = project(nodes, runs, new Map(), true, false);
      const entry = open.slots.find((s) => s.id.startsWith("turn:"))!;
      expect(entry.expanded).toBe(true);
      expect(open.slots[open.slots.length - 1]?.message).toBe(
        nodes[nodes.length - 1]
      );
      if (commentary) {
        expect(open.slots.find((s) => s.kind === "process")).toMatchObject({
          expanded: false,
          members: nodes.slice(2, 4),
        });
      }
      const closed = project(
        nodes,
        runs,
        new Map([[entry.id, false]]),
        true,
        false
      );
      expect(closed.slots.find((s) => s.id === entry.id)?.expanded).toBe(false);
      expect(project(nodes, runs).slots[1].expanded).toBe(false);
      const live = project(
        nodes,
        [{ ...runs[0], status: "running" }],
        new Map(),
        true,
        false
      );
      expect(live.slots.find((s) => s.kind === "process")?.expanded).toBe(true);
      topology(open);
      topology(closed);
      topology(live);
    }
  );

  it("shows commentary and the folded batch until the reply finishes", () => {
    const nodes = loop("检查中");
    nodes.splice(2, 0, node("thinking", "assistant", "a"));
    nodes[3].parentId = "thinking";
    nodes[4].status = "generating";
    const current = run(nodes, { status: "running" });
    const live = project(nodes, [current]);
    expect(live.slots.map((s) => s.kind)).toEqual([
      "message",
      "message",
      "process",
      "message",
    ]);
    expect(live.slots.some((s) => s.spinning)).toBe(false);
    expect(live.slots.find((s) => s.kind === "process")).toMatchObject({
      active: false,
      expanded: false,
    });
    nodes[4].status = "complete";
    const done = project(nodes, [{ ...current, status: "completed" }]);
    expect(done.slots.map((s) => s.kind)).toEqual([
      "message",
      "turn",
      "message",
    ]);
    expect(done.slots[1].expanded).toBe(false);
    topology(live);
  });

  it("keeps progress on the current group across prose and the gap between requests", () => {
    const nodes = loop();
    const request = node("next", "assistant", "f");
    request.metadata!.toolCallsRequested = [
      { requestId: "run", toolName: "shell", args: {}, status: "executing" },
    ];
    const tool = node("result", "tool", "next");
    tool.status = "generating";
    tool.metadata!.toolCalls = [
      { requestId: "copy", toolName: "copy", status: "success" },
      { requestId: "run", toolName: "shell", status: "executing" },
    ];
    nodes.push(request, tool);
    const runs = [run(nodes, { status: "running" })];
    const open = project(nodes, runs);
    expect(open.slots.map((s) => s.kind)).toEqual([
      "message",
      "process",
      "message",
      "process",
    ]);
    const [, previous, prose, current] = open.slots;
    expect(prose.message).toBe(nodes[3]);
    expect(previous).toMatchObject({ active: false, expanded: false });
    expect(current).toMatchObject({ active: true, expanded: true });
    expect(open.slots.some((s) => s.spinning)).toBe(false);
    const closed = project(nodes, runs, new Map([[current.id, false]]));
    expect(closed.slots.filter((s) => s.spinning)).toMatchObject([
      { id: current.id, title: "执行中 · shell" },
    ]);
    tool.status = "complete";
    tool.metadata!.toolCalls[1].status = "success";
    const gap = project(nodes, runs);
    expect(gap.slots.filter((s) => s.spinning)).toMatchObject([
      { id: current.id, expanded: true },
    ]);
    expect(gap.slots.map((s) => s.id)).toEqual(open.slots.map((s) => s.id));
    topology(gap);
  });

  it("holds the latest receipt through request preparation, then folds it on prose", () => {
    for (const intro of ["", "先检查文件"]) {
      const nodes = loop(intro);
      const reply = nodes.pop()!;
      const view = (choices = new Map<string, boolean>(), auto = true) => {
        const p = project(
          nodes,
          [run(nodes, { status: "running" })],
          choices,
          true,
          auto
        );
        topology(p);
        expect(
          p.slots.some((s) => s.kind === "message" && s.message.role === "tool")
        ).toBe(false);
        return p.slots.find(
          (s) => s.kind === "process" && s.members.includes(nodes[2])
        )!;
      };
      const group = view();
      expect(group).toMatchObject({ expanded: true });
      reply.status = "waiting";
      reply.content = [];
      nodes.push(reply);
      expect(view()).toMatchObject({ id: group.id, expanded: true });
      expect(view(new Map([[group.id, false]])).expanded).toBe(false);
      reply.status = "generating";
      expect(view()).toMatchObject({ id: group.id, expanded: true });
      reply.content = textMessageParts("查到了");
      expect(view()).toMatchObject({
        id: group.id,
        expanded: false,
        active: false,
      });
      expect(view(new Map([[group.id, true]])).expanded).toBe(true);
      expect(view(new Map(), false).expanded).toBe(true);
    }
  });

  it.each(["", "先检查文件"])(
    "keeps the loop indicator and physical row across a receipt, wait and native preview (%s)",
    (intro) => {
      const nodes = loop(intro);
      const reply = nodes.pop()!;
      const previews = new Map<string, unknown>();
      const view = (status: ChatGenerationSnapshot["status"] = "running") => {
        const p = projectMessageProcesses(
          projectMessagePresentation(nodes, true),
          [run(nodes, { status })],
          new Map(),
          true,
          true,
          undefined,
          previews
        );
        topology(p);
        expect(p.groups[1].loopActive).toBe(status === "running");
        return p.slots;
      };
      nodes[2].status = "generating";
      const ids = view().map((s) => s.id);
      nodes[2].status = "complete";
      expect(view().map((s) => s.id)).toEqual(ids);
      reply.status = "waiting";
      reply.content = [];
      nodes.push(reply);
      for (const phase of ["preparing", "requesting"] as const) {
        reply.metadata!.waitingPhase = phase;
        if (phase === "requesting") previews.set(reply.id, {});
        const waiting = view();
        expect(waiting.map((s) => s.id)).toEqual(ids);
        expect(waiting.at(-1)).toMatchObject({ kind: "process", active: true });
        expect(waiting.at(-1)?.members).toContain(reply);
      }
      reply.status = "generating";
      expect(view().map((s) => s.id)).toEqual(ids);
      reply.content = textMessageParts("查到了");
      expect(view().at(-1)).toMatchObject({ kind: "message", message: reply });
      previews.clear();
      reply.status = "complete";
      view("completed");
    }
  );

  it.each(["", "先检查文件"])(
    "keeps a live child in the same tool group when the tree arrives before the run (%s)",
    (intro) => {
      const nodes = loop(intro);
      const reply = nodes.pop()!;
      const snapshot = run(nodes, { status: "running" });
      const before = project(nodes, [snapshot]).slots;
      const id = before[before.length - 1].id;
      reply.status = "waiting";
      reply.content = [];
      nodes.push(reply);
      const choices = new Map([[id, false]]);
      const pending = project(nodes, [snapshot], choices);
      expect(pending.slots.map((s) => s.id)).toEqual(before.map((s) => s.id));
      expect(pending.slots.at(-1)).toMatchObject({
        active: true,
        expanded: false,
      });
      expect(pending.groups[1].loopActive).toBe(true);
      reply.metadata!.agentId = "other";
      expect(project(nodes, [snapshot]).slots.at(-1)?.kind).toBe("message");
    }
  );

  it("ends the compact indicator on a terminal snapshot even before node cleanup", () => {
    const nodes = loop().slice(0, 3);
    nodes[2].status = "generating";
    for (const status of [
      "cancelled",
      "interrupted",
      "error",
      "completed",
    ] as const) {
      expect(
        project(nodes, [run(nodes, { status })]).groups[1].loopActive
      ).toBe(false);
    }
    expect(
      project(nodes, [], new Map(), false).groups.some((g) => g.loopActive)
    ).toBe(false);
  });

  it("recognizes a first native preview before the request is persisted, retaining diagnostics", () => {
    const nodes = loop().slice(0, 2);
    const request = nodes[1];
    request.status = "waiting";
    delete request.metadata!.toolCallsRequested;
    const previews = new Set<string>();
    const view = () =>
      projectMessageProcesses(
        projectMessagePresentation(nodes, true),
        [run(nodes, { status: "running" })],
        new Map(),
        true,
        true,
        undefined,
        previews
      ).slots[1];
    expect(view().kind).toBe("message");
    previews.add(request.id);
    expect(view()).toMatchObject({ kind: "process", active: true });
    request.metadata!.error = "failed";
    expect(view().kind).toBe("message");
  });

  it("keeps one disclosure across silent requests, receipts and the streaming reply", () => {
    const nodes = loop().slice(0, 3);
    const view = (choices = new Map<string, boolean>()) => {
      const p = project(nodes, [run(nodes, { status: "running" })], choices);
      topology(p);
      const entries = p.slots.filter((s) => s.kind !== "message");
      expect(entries).toHaveLength(1);
      return entries[0];
    };
    const { id } = view();
    for (const key of ["second", "last"]) {
      const a = node(key, "assistant", nodes[nodes.length - 1].id);
      a.metadata!.toolCallsRequested = [
        { requestId: key, toolName: key, status: "completed", args: {} },
      ];
      nodes.push(a);
      expect(view()).toMatchObject({ id, expanded: true });
      const t = node(key + "-result", "tool", key);
      t.status = "generating";
      t.metadata!.toolCall = {
        requestId: key,
        toolName: key,
        status: "executing",
      };
      nodes.push(t);
      const current = view();
      expect(current).toMatchObject({ id, expanded: true, active: true });
      expect(current.members).toEqual(nodes.slice(1));
      expect(view(new Map([[id, false]]))).toMatchObject({
        id,
        expanded: false,
        title: `执行中 · ${key}`,
      });
      t.status = "complete";
      t.metadata!.toolCall.status = "success";
      expect(view()).toMatchObject({ id, expanded: true, spinning: true });
    }
    const reply = node("reply", "assistant", "last-result", "开始输出");
    reply.status = "generating";
    nodes.push(reply);
    expect(view()).toMatchObject({ id, expanded: false, active: false });
    expect(view(new Map([[id, true]]))).toMatchObject({ id, expanded: true });
    reply.status = "complete";
    const done = project(nodes, [run(nodes)]);
    expect(done.slots.map((s) => s.id)).toEqual(["u", id, reply.id]);
  });

  it.each(["", "先查一下"])(
    "keeps the last receipt mounted while the next session revision loads (%s)",
    (intro) => {
      const nodes = loop(intro).slice(0, 3);
      const current = run(nodes, { status: "running" });
      const before = project(nodes, [current]).slots;
      const next = { ...current, nodeIds: [...current.nodeIds, "waiting"] };
      const pending = project(nodes, [next]).slots;
      expect(pending.map((s) => [s.id, s.expanded])).toEqual(
        before.map((s) => [s.id, s.expanded])
      );
      expect(pending[pending.length - 1]).toMatchObject({
        active: true,
        expanded: true,
      });
    }
  );

  it("keeps incomplete request openers in the same batch until prose is confirmed", () => {
    const nodes = loop();
    const tail = nodes[3];
    tail.status = "generating";
    const runs = [run(nodes, { status: "running" })];
    const request =
      "<<<[TOOL_REQUEST]>>>\ntool_name:「始」read「末」\n<<<[END_TOOL_REQUEST]>>>";
    const id = project(nodes.slice(0, 3), runs).slots[1].id;
    for (const prefix of [
      "<",
      "<<<[TOOL_",
      request,
      request + "\n<<<[TOOL_REQ",
    ]) {
      tail.content = textMessageParts(prefix);
      expect(project(nodes, runs).slots[1]).toMatchObject({
        id,
        expanded: true,
        members: nodes.slice(1),
      });
    }
    tail.content = textMessageParts("<正文>");
    expect(project(nodes, runs).slots[1].expanded).toBe(false);
    tail.status = "complete";
    tail.content = textMessageParts("<<<[TOOL_");
    expect(project(nodes, [run(nodes)]).slots[2].message).toBe(tail);
  });

  it("keeps a native detail open across a prose split while respecting manual collapse", () => {
    const nodes = loop();
    nodes[2].metadata!.toolCallFormat = "native";
    const declared = node("second", "tool", "f");
    declared.metadata!.toolCalls = [
      { requestId: "second", toolName: "list", status: "executing" },
    ];
    nodes[3].metadata!.toolCallsRequested = [
      { requestId: "second", toolName: "list", args: {}, status: "executing" },
    ];
    nodes.push(declared);
    const view = (choices = new Map<string, boolean>()) =>
      projectMessageProcesses(
        projectMessagePresentation(nodes, true),
        [run(nodes, { status: "running" })],
        choices,
        true,
        true,
        new Set(["a"])
      );
    const first = view().slots[1];
    expect(first).toMatchObject({ expanded: true, active: false });
    expect(view(new Map([[first.id, false]])).slots[1].expanded).toBe(false);
  });

  it("keeps a streaming VCP request inside until it closes, without hiding malformed history", () => {
    const nodes = loop();
    const tail = nodes[3];
    const request = `<<<[TOOL_REQUEST]>>>\ntool_name:「始」read「末」\npath:「始」${"x".repeat(500)}`;
    tail.status = "generating";
    tail.content = textMessageParts(request);
    const open = project(nodes, [run(nodes, { status: "running" })]);
    expect(
      open.slots.find((s) => s.kind === "process" && s.members.includes(tail))
        ?.expanded
    ).toBe(true);
    tail.status = "complete";
    expect(project(nodes, [run(nodes)]).slots.slice(-1)[0]?.kind).toBe(
      "message"
    );
    tail.content = textMessageParts(
      request + "「末」\n<<<[END_TOOL_REQUEST]>>>"
    );
    expect(project(nodes, [run(nodes)]).slots.slice(-1)[0]?.kind).toBe(
      "process"
    );
  });

  it("keeps owned singleton tools grouped across snapshot gaps and user interruptions", () => {
    const nodes = loop("先查一下");
    const gap = project(nodes, [run(nodes, { nodeIds: ["a", "f"] })]);
    expect(gap.slots.find((s) => s.message.id === "t")).toMatchObject({
      kind: "process",
      title: "read",
      expanded: false,
    });
    const user = node("more", "user", "t", "继续");
    nodes.splice(3, 0, user);
    nodes[4].parentId = user.id;
    nodes[4].status = "generating";
    const p = project(nodes, [run(nodes, { status: "running" })]);
    expect(p.slots.map((s) => s.kind)).toEqual([
      "message",
      "turn",
      "message",
      "message",
    ]);
    expect(p.slots[1]).toMatchObject({
      active: false,
      expanded: false,
      members: nodes.slice(1, 3),
    });
    expect(p.slots[2].message).toBe(user);
    expect(p.groups.filter((g) => g.loopActive).map((g) => g.id)).toEqual([
      "f",
    ]);
    topology(p);
  });

  it("distinguishes a queued call from execution in a merged disclosure", () => {
    const nodes = loop().slice(0, 3);
    const tool = nodes[2];
    tool.status = "generating";
    tool.metadata!.toolCall!.status = "pending";
    const runs = [run(nodes, { status: "running" })];
    const entry = project(nodes, runs).slots[1];
    const collapsed = () =>
      project(nodes, runs, new Map([[entry.id, false]])).slots[1];
    expect(collapsed()).toMatchObject({
      spinning: false,
      title: "排队中 · read",
    });
    tool.metadata!.toolCall!.status = "executing";
    expect(collapsed()).toMatchObject({
      spinning: true,
      title: "执行中 · read",
    });
    expect(project(nodes, runs).slots[1].spinning).toBe(false);
  });

  it("keeps stopped terminal nodes and their retry actions outside collapsed process", () => {
    for (const status of ["error", "cancelled", "interrupted"] as const) {
      const nodes = loop();
      const terminal = nodes[3];
      terminal.content = [];
      terminal.status = "error";
      terminal.metadata!.error = "stopped";
      const p = project(nodes, [run(nodes, { status })]);
      expect(p.slots[p.slots.length - 1]).toMatchObject({
        kind: "message",
        message: terminal,
      });
      expect(
        p.slots.filter((s) => s.kind !== "message").flatMap((s) => s.members)
      ).not.toContain(terminal);
      topology(p);
    }
  });

  it.each(["error", "denied", "cancelled"] as const)(
    "folds an intermediate %s tool call after continuation and preserves its status in the steps",
    (status) => {
      const nodes = loop();
      nodes[1].metadata!.toolCallsRequested![0].status = status;
      nodes[2].metadata!.toolCall!.status = status;
      for (const runStatus of ["running", "completed"] as const) {
        const runs = [run(nodes, { status: runStatus })];
        const p = project(nodes, runs);
        const entry = p.slots.find((s) => s.kind === "process")!;
        expect(entry.members).toEqual(nodes.slice(1, 3));
        expect(entry.members[1].metadata!.toolCall!.status).toBe(status);
        expect(p.slots[p.slots.length - 1]?.message).toBe(nodes[3]);
        topology(p);
      }
      // A failed final tool batch still needs an accessible result/retry card.
      const unfinished = nodes.slice(0, 3);
      const stopped = project(unfinished, [
        run(unfinished, { status: "error" }),
      ]);
      expect(stopped.slots[stopped.slots.length - 1]).toMatchObject({
        kind: "message",
        message: nodes[2],
      });
      const legacy = project(nodes);
      expect(
        legacy.slots.some((s) => s.kind === "message" && s.message === nodes[2])
      ).toBe(true);
    }
  );

  it("keeps pending approvals and message diagnostics visible while folding recovered tool failures", () => {
    const nodes = loop();
    nodes[2].metadata!.toolCall!.status = "awaiting_approval";
    const waiting = project(nodes, [run(nodes, { status: "waitingApproval" })]);
    expect(
      waiting.slots.some((s) => s.kind === "message" && s.message === nodes[2])
    ).toBe(true);
    nodes[2].metadata!.toolCall!.status = "error";
    nodes[2].metadata!.error = "message-level failure";
    const diagnostic = project(nodes, [run(nodes)]);
    expect(
      diagnostic.slots.some(
        (s) => s.kind === "message" && s.message === nodes[2]
      )
    ).toBe(true);
  });

  it("merges overlapping continuation and reparse records on the selected branch without counting idle gaps", () => {
    const nodes = loop("working");
    const first = run(nodes, {
      nodeIds: ["a", "t", "deleted-branch"],
      updatedAt: 3000,
    });
    const second = run(nodes, {
      id: "continued",
      nodeIds: ["t", "f"],
      acceptedAt: 100000,
      updatedAt: 104000,
    });
    const unrelated = run(nodes, { id: "other", nodeIds: ["other-branch"] });
    const p = project(nodes, [second, unrelated, first]);
    expect(p.slots[1]).toMatchObject({ kind: "turn", title: "用时 6秒" });
    expect(p.slots[p.slots.length - 1]?.message.id).toBe("f");
    expect(p.slots.filter((s) => s.kind === "turn")).toHaveLength(1);
    topology(p);
  });

  it("folds local file reads with the tool steps and preserves their media when expanded", () => {
    const nodes = loop();
    nodes[2].localMedia = [
      {
        id: "read-image",
        type: "image",
        name: "photo.png",
        path: "C:/media/photo.png",
        mimeType: "image/png",
        size: 3,
      },
    ];
    const runs = [run(nodes)];
    const closed = project(nodes, runs);
    expect(closed.slots.map((slot) => slot.kind)).toEqual([
      "message",
      "process",
      "message",
    ]);
    expect(closed.slots[1]).toMatchObject({
      expanded: false,
      members: nodes.slice(1, 3),
    });
    const open = project(nodes, runs, new Map([[closed.slots[1].id, true]]));
    expect(open.slots[1].members[1].localMedia).toEqual(nodes[2].localMedia);
    expect(open.slots[open.slots.length - 1].message).toBe(nodes[3]);
    // Imported sessions without generation records use the same step grouping.
    expect(project(nodes).slots[1].members).toEqual(nodes.slice(1, 3));
    topology(closed);
    topology(open);
  });

  it.each(["asset", "vcp"] as const)(
    "preserves user interjections, actor boundaries and complete %s media cards in source order",
    (source) => {
      const nodes = loop("working");
      const card = node("card", "tool", "a");
      card.metadata!.toolCall = {
        requestId: "read",
        toolName: "read",
        status: "success",
      };
      card.localMedia = [
        {
          type: "image",
          ...(source === "asset"
            ? { assetPath: "result.png", agentImageResult: "inspect" }
            : { vcpToolAttachment: true }),
        },
      ] as ChatMessageNode["localMedia"];
      nodes.splice(2, 0, card);
      nodes[3].parentId = "card";
      const runs = [run(nodes)];
      const closed = project(nodes, runs);
      expect(closed.slots.map((s) => s.message.id)).toEqual([
        "u",
        "a",
        "card",
        "f",
      ]);
      const open = project(nodes, runs, new Map([[closed.slots[1].id, true]]));
      expect(
        open.slots.filter((s) => s.kind === "message").map((s) => s.message.id)
      ).toEqual(["u", "a", "card", "f"]);
      const user = node("interjection", "user", "t", "new input");
      nodes.splice(4, 0, user);
      nodes[5].parentId = user.id;
      const split = project(nodes, [run(nodes)]);
      expect(
        split.slots.some((s) => s.kind === "message" && s.message === user)
      ).toBe(true);
      expect(split.slots[split.slots.length - 1]?.message.id).toBe("f");
      topology(open);
      topology(split);
    }
  );
});
