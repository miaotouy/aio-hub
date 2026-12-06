// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { legacyMessageParts, textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import { projectMessagePresentation } from "../messagePresentation";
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

describe("message process projection", () => {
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
      "message",
      "message",
    ]);
    expect(open.rows.get("a")?.index).toBe(2);
    expect(open.rows.get("t")?.index).toBe(3);
    topology(closed);
    topology(open);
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
      expect(live.slots.find((s) => s.id === entry.id)?.expanded).toBe(true);
      topology(open);
      topology(closed);
      topology(live);
    }
  );

  it("keeps running commentary and the most recent silent batch expanded until the turn settles", () => {
    const nodes = loop("检查中");
    nodes.splice(2, 0, node("thinking", "assistant", "a"));
    nodes[3].parentId = "thinking";
    const current = run(nodes, { status: "running" });
    const live = project(nodes, [current]);
    expect(live.slots.find((s) => s.kind === "turn")?.expanded).toBe(true);
    expect(live.slots.find((s) => s.kind === "process")).toMatchObject({
      active: true,
      expanded: true,
    });
    expect(
      project(nodes, [{ ...current, status: "completed" }]).slots
    ).toHaveLength(3);
    topology(live);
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
      ).toEqual(["u", "a", "card", "t", "f"]);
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
