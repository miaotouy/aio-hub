import { textMessageParts } from "../../../../../shared/chat/content";
import { describe, expect, it } from "vitest";
import type { MessageRole } from "../../../../../shared/chat/types/common";
import type { ChatSessionDetail } from "../../../../../shared/chat/session";
import { useNodeManager } from "../useNodeManager";

describe("useNodeManager", () => {
  it("returns the target branch in root order while skipping disabled ancestors", () => {
    const manager = useNodeManager();
    const root = manager.createNode({
      role: "system",
      content: textMessageParts("root"),
      parentId: null,
    });
    const a = manager.createNode({
      role: "user",
      content: textMessageParts("a"),
      parentId: root.id,
    });
    const disabled = manager.createNode({
      role: "assistant",
      content: textMessageParts("disabled"),
      parentId: a.id,
    });
    disabled.isEnabled = false;
    const target = manager.createNode({
      role: "user",
      content: textMessageParts("target"),
      parentId: disabled.id,
    });
    const other = manager.createNode({
      role: "user",
      content: textMessageParts("other"),
      parentId: a.id,
    });
    const session = {
      id: "path",
      rootNodeId: root.id,
      activeLeafId: other.id,
      nodes: Object.fromEntries(
        [root, a, disabled, target, other].map((n) => [n.id, n])
      ),
    } as ChatSessionDetail;
    expect(manager.getNodePath(session, target.id).map((n) => n.id)).toEqual([
      root.id,
      a.id,
      target.id,
    ]);
  });

  // 高级编辑保存完整数据时保留原分支，并保护新节点的身份和树关系。
  it("saves edited node data to a sibling without changing the source or copying tree links", () => {
    const manager = useNodeManager();
    const root = manager.createNode({
      role: "system",
      content: textMessageParts("root"),
      parentId: null,
    });
    const source = manager.createNode({
      role: "assistant",
      content: textMessageParts("original"),
      parentId: root.id,
      metadata: { modelId: "old" },
    });
    source.virtualAttachments = [
      {
        id: "source-material",
        kind: "text",
        title: "source title",
        text: "original material",
      },
    ];
    const child = manager.createNode({
      role: "user",
      content: textMessageParts("follow up"),
      parentId: source.id,
    });
    const session = {
      id: "session",
      rootNodeId: root.id,
      activeLeafId: child.id,
      nodes: {},
    } as ChatSessionDetail;
    [root, source, child].forEach((node) =>
      manager.addNodeToSession(session, node)
    );
    const before = structuredClone([source, child]);
    const edited = {
      ...structuredClone(source),
      id: "injected",
      parentId: child.id,
      childrenIds: [root.id],
      content: [
        ...textMessageParts("edited"),
        { id: "thought", type: "reasoning" as const, text: "kept reasoning" },
      ],
      name: "new name",
      virtualAttachments: [
        {
          ...source.virtualAttachments[0],
          title: "edited title",
          text: "edited material",
        },
      ],
      status: "generating" as const,
      metadata: {
        modelId: "edited-model",
        isQueued: true,
        reasoningActive: true,
      },
    };
    const branch = manager.createBranchFromEdit(
      session,
      source.id,
      edited.content,
      undefined,
      edited
    )!;
    expect(branch.id).not.toBe(source.id);
    expect(branch.id).not.toBe("injected");
    expect(branch).toMatchObject({
      parentId: root.id,
      childrenIds: [],
      content: [
        ...textMessageParts("edited"),
        { id: "thought", type: "reasoning" as const, text: "kept reasoning" },
      ],
      name: "new name",
      status: "complete",
      metadata: {
        modelId: "edited-model",
        reasoningActive: false,
      },
    });
    expect(branch.virtualAttachments?.[0]).toMatchObject({
      title: "edited title",
      text: "edited material",
    });
    expect(branch.virtualAttachments?.[0].id).not.toBe("source-material");
    edited.virtualAttachments[0].text = "later edit";
    expect(branch.virtualAttachments?.[0].text).toBe("edited material");
    expect(branch.metadata?.isQueued).toBeUndefined();
    expect(root.childrenIds).toEqual([source.id, branch.id]);
    expect([source, child]).toEqual(before);
    edited.metadata.modelId = "later edit";
    expect(branch.metadata?.modelId).toBe("edited-model");
  });

  it.each<MessageRole>(["user", "tool", "assistant", "system"])(
    "regenerates an assistant under its actual %s parent and preserves the old branch",
    (parentRole) => {
      const manager = useNodeManager();
      const root = manager.createNode({
        role: "system",
        content: textMessageParts("system prompt"),
        parentId: null,
      });
      const user = manager.createNode({
        role: "user",
        content: textMessageParts("look it up"),
        parentId: root.id,
      });
      const toolCall = manager.createNode({
        role: "assistant",
        content: textMessageParts("calling the tool"),
        parentId: user.id,
      });
      const parent = manager.createNode({
        role: parentRole,
        content: textMessageParts("result to reuse"),
        parentId: toolCall.id,
      });
      const failedAssistant = manager.createNode({
        role: "assistant",
        content: textMessageParts("partial response"),
        parentId: parent.id,
        status: "error",
        metadata: { error: "interrupted" },
      });
      const descendant = manager.createNode({
        role: "user",
        content: textMessageParts("follow-up on the original branch"),
        parentId: failedAssistant.id,
      });
      const session = {
        id: "session-1",
        rootNodeId: root.id,
        activeLeafId: descendant.id,
        nodes: {},
      } as ChatSessionDetail;
      for (const node of [
        root,
        user,
        toolCall,
        parent,
        failedAssistant,
        descendant,
      ]) {
        manager.addNodeToSession(session, node);
      }
      const originalBranch = structuredClone([failedAssistant, descendant]);

      const result = manager.createRegenerateBranch(
        session,
        failedAssistant.id
      );

      expect(result).not.toBeNull();
      const regenerated = result!.assistantNode;
      expect(result!.userNode).toBe(parent);
      expect(regenerated).toMatchObject({
        role: "assistant",
        parentId: parent.id,
        content: textMessageParts(""),
        status: "waiting",
        childrenIds: [],
      });
      expect(session.nodes[regenerated.id]).toBe(regenerated);
      expect(parent.childrenIds).toEqual([failedAssistant.id, regenerated.id]);
      expect(
        manager.getNodePath(session, regenerated.id).map((node) => node.id)
      ).toEqual([root.id, user.id, toolCall.id, parent.id, regenerated.id]);
      expect([failedAssistant, descendant]).toEqual(originalBranch);
      expect(Object.keys(session.nodes)).toHaveLength(7);
    }
  );

  it.each(["user", "tool"] as const)(
    "creates a reply below the selected %s node and reuses its context",
    (role) => {
      const manager = useNodeManager();
      const root = manager.createNode({
        role: "system",
        content: textMessageParts("system prompt"),
        parentId: null,
      });
      const user = manager.createNode({
        role: "user",
        content: textMessageParts("look it up"),
        parentId: root.id,
      });
      const toolCall = manager.createNode({
        role: "assistant",
        content: textMessageParts("calling the tool"),
        parentId: user.id,
      });
      const target = manager.createNode({
        role,
        content: textMessageParts("result to reuse"),
        parentId: toolCall.id,
      });
      const oldReply = manager.createNode({
        role: "assistant",
        content: textMessageParts("partial response"),
        parentId: target.id,
        status: "error",
      });
      const session = {
        id: "session-1",
        rootNodeId: root.id,
        activeLeafId: target.id,
        nodes: {},
      } as ChatSessionDetail;
      for (const node of [root, user, toolCall, target, oldReply]) {
        manager.addNodeToSession(session, node);
      }
      const originalReply = structuredClone(oldReply);

      const result = manager.createRegenerateBranch(session, target.id);

      expect(result).not.toBeNull();
      expect(result!.userNode).toBe(target);
      expect(result!.assistantNode).toMatchObject({
        role: "assistant",
        content: textMessageParts(""),
        parentId: target.id,
        status: "waiting",
      });
      expect(target.childrenIds).toEqual([
        oldReply.id,
        result!.assistantNode.id,
      ]);
      expect(manager.getNodePath(session, result!.userNode.id)).toEqual([
        root,
        user,
        toolCall,
        target,
      ]);
      expect(oldReply).toEqual(originalReply);
      expect(Object.keys(session.nodes)).toHaveLength(6);
    }
  );

  it("does not copy queue markers when creating a continuation branch", () => {
    const manager = useNodeManager();
    const root = manager.createNode({
      role: "system",
      content: textMessageParts(""),
      parentId: null,
    });
    const user = manager.createNode({
      role: "user",
      content: textMessageParts("continue"),
      parentId: root.id,
    });
    const queuedAssistant = manager.createNode({
      role: "assistant",
      content: textMessageParts("already generated"),
      parentId: user.id,
      status: "waiting",
      metadata: {
        isQueued: true,
        agentId: "agent-1",
      },
    });

    const session = {
      id: "session-1",
      rootNodeId: root.id,
      activeLeafId: queuedAssistant.id,
      nodes: {},
    } as ChatSessionDetail;
    manager.addNodeToSession(session, root);
    manager.addNodeToSession(session, user);
    manager.addNodeToSession(session, queuedAssistant);

    const result = manager.createContinuationBranch(
      session,
      queuedAssistant.id
    );

    expect(result).not.toBeNull();
    expect(result?.assistantNode.metadata).toMatchObject({
      agentId: "agent-1",
      isContinuation: true,
    });
    expect(result?.assistantNode.metadata?.isQueued).toBeUndefined();
  });
});
