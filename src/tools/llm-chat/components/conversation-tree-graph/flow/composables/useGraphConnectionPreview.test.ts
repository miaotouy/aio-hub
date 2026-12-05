// Copyright 2026 miaotouy(Github@miaotouy)
import { ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSessionDetail } from "@/shared/chat/session";
import { useGraphConnectionPreview } from "./useGraphConnectionPreview";

const keys = vi.hoisted(() => ({ alt: false }));
vi.mock("@vueuse/core", () => ({
  useMagicKeys: () => ({
    shift: { value: false },
    ctrl: { value: false },
    alt: {
      get value() {
        return keys.alt;
      },
    },
  }),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: vi.fn() },
}));
vi.mock("../../../../composables/session/useNodeManager", () => ({
  useNodeManager: () => ({
    getAllDescendants: (_session: any, id: string) =>
      id === "a1" ? [{ id: "a2" }] : id === "b1" ? [{ id: "b2" }] : [],
  }),
}));
beforeEach(() => {
  keys.alt = false;
});

function setup() {
  const session = {
    rootNodeId: "root",
    nodes: Object.fromEntries(
      [
        ["root", null],
        ["a1", "root"],
        ["a2", "a1"],
        ["b1", "root"],
        ["b2", "b1"],
        ["single", "root"],
      ].map(([id, parentId]) => [id, { id, parentId }])
    ),
  } as unknown as ChatSessionDetail;
  const store = { moveNode: vi.fn(), graftBranch: vi.fn() };
  const graph = useGraphConnectionPreview(
    () => session,
    ref({ graphViewShortcuts: { graftSubtree: "alt" } }),
    store,
    { error: vi.fn() },
    (id) => ({
      headId: id,
      tailId: id === "a1" ? "a2" : id === "b1" ? "b2" : id,
      count: ["a1", "b1"].includes(id) ? 2 : 1,
    })
  );
  return { graph, store };
}

describe("group connection semantics", () => {
  it("uses the source tail consistently for preview and a single-message move", () => {
    const { graph, store } = setup();
    graph.handleConnectionStart({ nodeId: "a1", handleType: "source" });
    graph.handleNodeMouseEnter("single");
    expect(graph.connectionPreviewState.isTargetValid).toBe(true);
    graph.handleEdgeConnect({ source: "a1", target: "single" });
    expect(store.moveNode).toHaveBeenCalledWith("single", "a2");
  });

  it("blocks ordinary moves of multi-member groups and grafts their head from either drag direction", () => {
    const { graph, store } = setup();
    graph.handleConnectionStart({ nodeId: "a1" });
    graph.handleNodeMouseEnter("b1");
    expect(graph.connectionPreviewState.isTargetValid).toBe(false);
    graph.handleEdgeConnect({ source: "a1", target: "b1" });
    expect(store.moveNode).not.toHaveBeenCalled();
    keys.alt = true;
    graph.handleConnectionStart({ nodeId: "b1", handleType: "target" });
    graph.handleNodeMouseEnter("a1");
    expect(graph.connectionPreviewState.isTargetValid).toBe(true);
    graph.handleEdgeConnect({ source: "a1", target: "b1" });
    expect(store.graftBranch).toHaveBeenCalledWith("b1", "a2");
  });
});
