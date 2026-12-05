import { textMessageParts } from "../../../../shared/chat/content";
import { describe, expect, it } from "vitest";
import type { ChatMessageNode } from "../../../../shared/chat/types/message";
import {
  foldMessageNavigation,
  projectMessagePresentation,
} from "../messagePresentation";
function node(
  id: string,
  role: ChatMessageNode["role"],
  parentId: string | null,
  metadata?: ChatMessageNode["metadata"]
): ChatMessageNode {
  return {
    id,
    role,
    parentId,
    metadata,
    childrenIds: [],
    content: textMessageParts(id),
    status: "complete",
  };
}
function conversation() {
  return [
    node("u", "user", null),
    node("a", "assistant", "u", {
      agentId: "agent",
      toolCallsRequested: [
        { requestId: "call", toolName: "read", args: {}, status: "completed" },
      ],
    }),
    node("t", "tool", "a", {
      toolCall: { requestId: "call", toolName: "read", status: "success" },
    }),
    node("b", "assistant", "t", { agentId: "agent" }),
    node("u2", "user", "b"),
  ];
}
describe("message presentation", () => {
  it("uses readable HTML and Markdown summaries, updates edits and falls back to attachments", () => {
    const message = node("reply", "assistant", null);
    const label = () =>
      projectMessagePresentation([message], false).navigationPoints[0].label;
    message.content = textMessageParts(
      `<div style="${"padding:12px;".repeat(40)}"><h2>卡片标题</h2><p>正文 &amp; 说明</p><script>hidden()</script></div>`
    );
    expect(label()).toBe("卡片标题 正文 & 说明");
    message.content = textMessageParts("**更新**：`<div>示例</div>`");
    expect(label()).toBe("更新：<div>示例</div>");
    message.content = textMessageParts("<style>.x{}</style>");
    message.attachments = [
      { name: "参考.pdf" },
    ] as ChatMessageNode["attachments"];
    expect(label()).toBe("参考.pdf");
  });
  it("groups legacy VCP segments using the request actor while preserving explicit identity boundaries", () => {
    const messages = conversation().slice(1, 4);
    for (const message of messages) {
      message.metadata!.vcpResponse = {
        requestId: "vcp-request",
        kind: message.role === "tool" ? "tool" : "assistant",
      };
    }
    Object.assign(messages[0].metadata!, {
      agentName: "Agent",
      agentDisplayName: "Display agent",
      origin: { kind: "agent", channel: "main_chat", taskId: "task" },
    });
    expect(
      projectMessagePresentation(messages, true).groups[0].members
    ).toEqual(messages);
    expect(messages[2].metadata?.origin).toBeUndefined();
    const preceding = node("preceding", "assistant", null, {
      ...messages[0].metadata,
      vcpResponse: { requestId: "preceding-request", kind: "assistant" },
    });
    messages[0].parentId = preceding.id;
    expect(
      projectMessagePresentation([preceding, ...messages], true).groups
    ).toHaveLength(1);
    messages[2].metadata!.vcpResponse!.requestId = "other-request";
    expect(projectMessagePresentation(messages, true).groups).toHaveLength(2);
    messages[2].metadata!.vcpResponse!.requestId = "vcp-request";
    messages[2].metadata!.origin = {
      kind: "agent",
      channel: "background_task",
      taskId: "other-task",
    };
    expect(projectMessagePresentation(messages, true).groups).toHaveLength(2);
  });

  it("clips a question preview at the configured number of Unicode characters", () => {
    const question = node("u", "user", null);
    const prefix = "问".repeat(19) + "🔍";
    question.content = textMessageParts(prefix + "结果");
    const preview = (length: number) =>
      projectMessagePresentation([question], true, true, length)
        .navigationPoints[0].label;
    expect(preview(20)).toBe(prefix + "…");
    expect(preview(22)).toBe(prefix + "结果");
  });

  it("shares assistant identity across owned tool loops, preserving all source nodes and question ranges", () => {
    const messages = conversation();
    const p = projectMessagePresentation(messages, true);
    expect(p.groups.map((g) => g.members.map((m) => m.id))).toEqual([
      ["u"],
      ["a", "t", "b"],
      ["u2"],
    ]);
    expect(
      p.navigationPoints.map((n) => [n.anchorNodeId, n.endNodeId])
    ).toEqual([
      ["u", "b"],
      ["u2", "u2"],
    ]);
    expect(p.navigationByNodeId.get("t")).toBe(0);
    expect(p.groups[1].members[1]).toBe(messages[2]);
    const centered = projectMessagePresentation(messages, true, false);
    expect(
      centered.groups.map((group) => group.members.map((m) => m.id))
    ).toEqual(messages.map((m) => [m.id]));
    expect(centered.navigationPoints).toEqual(p.navigationPoints);
    const normal = projectMessagePresentation(messages, false);
    expect(normal.groups).toHaveLength(messages.length);
    expect(normal.navigationPoints.map((n) => n.id)).toEqual([
      "u",
      "a",
      "b",
      "u2",
    ]);
  });
  it("splits on actor/model changes and unowned tools while keeping one question navigation range", () => {
    const messages = conversation();
    messages[3].metadata = { agentId: "other", modelId: "new" };
    expect(
      projectMessagePresentation(messages, true).groups.map(
        (g) => g.members.length
      )
    ).toEqual([1, 2, 1, 1]);
    messages[2].metadata!.toolCall!.requestId = "unrelated";
    expect(
      projectMessagePresentation(messages, true).groups.map(
        (g) => g.members.length
      )
    ).toEqual([1, 1, 1, 1, 1]);
    expect(
      projectMessagePresentation(messages, true).navigationPoints
    ).toHaveLength(2);
  });
  it("keeps knowledge-reference tools and injected user-role messages separate from human questions", () => {
    const messages = conversation();
    messages[2].metadata!.knowledgeReferenceUserMessageId = "u";
    messages.splice(
      4,
      0,
      node("event", "user", "b", {
        origin: { kind: "agent", channel: "background_task", taskId: "job" },
      })
    );
    const p = projectMessagePresentation(messages, true);
    expect(p.groups.find((g) => g.id === "t")!.members).toHaveLength(1);
    expect(p.navigationPoints.map((n) => n.id)).toEqual(["u", "u2"]);
  });
  it("reprojects clipped screenshots and updates the former tail when a reply is appended", () => {
    const messages = conversation().slice(0, 3);
    const before = projectMessagePresentation(messages, true);
    messages.push(node("b", "assistant", "t", { agentId: "agent" }));
    const after = projectMessagePresentation(messages, true);
    expect(after.rows.get("t")!.last).toBe(false);
    expect(after.rows.get("t")!.layoutKey).not.toBe(
      before.rows.get("t")!.layoutKey
    );
    const clipped = projectMessagePresentation(messages.slice(3), true);
    expect(clipped.rows.get("b")!.first).toBe(true);
    expect(clipped.groups[0].actor.id).toBe("b");
  });
  it("merges consecutive human messages into one question point only when visibly grouped", () => {
    const messages = [
      node("u", "user", null),
      node("u2", "user", "u"),
      node("a", "assistant", "u2"),
    ];
    const p = projectMessagePresentation(messages, true);
    expect(p.groups[0].members).toHaveLength(2);
    expect(p.navigationPoints.map((n) => n.anchorNodeId)).toEqual(["u"]);
    expect(p.navigationByNodeId.get("u2")).toBe(0);
  });

  it("restores successive compression layers in order, including history behind a hidden summary", () => {
    const messages = [
      node("u", "user", null),
      node("a", "assistant", "u"),
      node("old", "system", "a", {
        isCompressionNode: true,
        compressedNodeIds: ["u", "a"],
        originalMessageCount: 2,
      }),
      node("u2", "user", "old"),
      node("a2", "assistant", "u2"),
      node("new", "system", "a2", {
        isCompressionNode: true,
        compressedNodeIds: ["old", "u2", "a2"],
        originalMessageCount: 3,
      }),
      node("u3", "user", "new"),
    ];
    for (const compact of [true, false]) {
      const p = projectMessagePresentation(messages, compact);
      const fold = (...crossed: string[]) =>
        foldMessageNavigation(p.navigationPoints, new Set(crossed));
      const ids = (...crossed: string[]) =>
        fold(...crossed).points.map((point) => point.id);
      expect(ids()).toEqual(["new", "u3"]);
      expect(ids("old")).toEqual(["new", "u3"]);
      expect(ids("new")).toEqual(
        compact ? ["old", "u2", "new", "u3"] : ["old", "u2", "a2", "new", "u3"]
      );
      expect(ids("old", "new")).toEqual(
        p.navigationPoints.map((point) => point.id)
      );
      expect(fold().indices[p.navigationByNodeId.get("a")!]).toBe(0);
      expect(fold("new").indices[p.navigationByNodeId.get("a")!]).toBe(0);
    }
    messages[2].isEnabled = false;
    const p = projectMessagePresentation(messages, true);
    expect(
      foldMessageNavigation(p.navigationPoints, new Set(["new"])).points.map(
        (point) => point.id
      )
    ).toEqual(["u", "old", "u2", "new", "u3"]);
    expect(
      foldMessageNavigation(p.navigationPoints, new Set()).points.map(
        (point) => point.id
      )
    ).toEqual(["u", "new", "u3"]);
    expect(
      p.navigationPoints.find((point) => point.id === "old")?.compression
        ?.enabled
    ).toBe(false);
  });

  it("folds by the anchor ID and retains question ownership across a summary in the middle of an answer", () => {
    const messages = [
      node("u", "user", null),
      node("a", "assistant", "u"),
      node("summary", "system", "a", {
        isCompressionNode: true,
        compressedNodeIds: ["u", "a"],
        originalMessageCount: 17,
      }),
      node("tail", "assistant", "summary"),
    ];
    const p = projectMessagePresentation(messages, true);
    expect(p.navigationByNodeId.get("tail")).toBe(
      p.navigationByNodeId.get("u")
    );
    const folded = foldMessageNavigation(p.navigationPoints, new Set());
    expect(folded.points.map((point) => point.id)).toEqual(["summary"]);
    expect(folded.indices[p.navigationByNodeId.get("tail")!]).toBe(0);
    expect(folded.points[0].label).toBe("上下文压缩 · 17 条消息");
    messages[2].metadata!.compressedNodeIds = ["a"];
    for (const compact of [true, false]) {
      const presentation = projectMessagePresentation(messages, compact);
      expect(
        foldMessageNavigation(
          presentation.navigationPoints,
          new Set()
        ).points.map((point) => point.id)
      ).toEqual(compact ? ["u", "summary"] : ["u", "summary", "tail"]);
      expect(
        foldMessageNavigation(
          presentation.navigationPoints,
          new Set(["summary"])
        ).points
      ).toEqual(presentation.navigationPoints);
    }
  });
});

it("the shared identity follows active members, and its cached geometry changes when activity settles", () => {
  const messages = conversation();
  messages[3].status = "generating";
  const live = projectMessagePresentation(messages, true);
  expect(live.groups[1].actor.id).toBe("a");
  expect(live.groups[1].activityNode?.id).toBe("b");
  messages[3].status = "complete";
  const settled = projectMessagePresentation(messages, true);
  expect(settled.groups[1].activityNode).toBeUndefined();
  expect(settled.rows.get("a")!.layoutKey).not.toBe(
    live.rows.get("a")!.layoutKey
  );
});
