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
  compact = true
) {
  return projectMessageProcesses(
    projectMessagePresentation(nodes, compact),
    runs,
    choices,
    compact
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

  it("keeps failed calls, stopped terminal nodes and their retry actions outside collapsed process", () => {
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
    const nodes = loop();
    nodes[2].metadata!.toolCall!.status = "error";
    expect(
      project(nodes, [run(nodes)]).slots.some(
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

  it("preserves user interjections, actor boundaries and complete deliverable cards in source order", () => {
    const nodes = loop("working");
    const card = node("card", "tool", "a");
    card.metadata!.toolCall = {
      requestId: "read",
      toolName: "read",
      status: "success",
    };
    card.localMedia = [
      { type: "image", assetPath: "result.png", agentImageResult: "inspect" },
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
  });
});
