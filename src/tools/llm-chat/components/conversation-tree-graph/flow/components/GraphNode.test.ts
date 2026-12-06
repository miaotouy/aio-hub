// Copyright 2026 miaotouy(Github@miaotouy)
import { mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import type { GraphNodeData } from "../composables/graphNodeTypes";
import type { ChatMessageNode } from "@/shared/chat/types/message";

vi.mock("@vue-flow/core", () => ({
  Handle: { template: "<span />" },
  Position: { Top: "top", Bottom: "bottom" },
}));
vi.mock("./GraphNodeContent.vue", () => ({ default: { template: "<div />" } }));
vi.mock("./GraphNodeGroupContent.vue", () => ({
  default: { name: "GraphNodeGroupContent", template: "<div />" },
}));
const GraphNode = (await import("./GraphNode.vue")).default;
let wrapper: ReturnType<typeof mount>;
afterEach(() => wrapper?.unmount());

function groupedData(): GraphNodeData {
  const base: GraphNodeData = {
    name: "Assistant",
    avatar: "",
    contentPreview: "",
    timestamp: "",
    role: "assistant",
    status: "complete",
    isEnabled: true,
    isActiveLeaf: false,
    subtitleInfo: null,
    colors: { background: "#fff", border: "#ccc" },
  };
  const head = { id: "head", role: "assistant" } as ChatMessageNode;
  const tool = { id: "tool", role: "tool" } as ChatMessageNode;
  return {
    ...base,
    selectedMemberId: "tool",
    group: {
      id: "head",
      headId: "head",
      tailId: "tool",
      actor: head,
      members: [head, tool],
      slots: [],
    },
    memberData: [
      { message: head, data: base },
      {
        message: tool,
        data: {
          ...base,
          role: "tool",
          modelId: "model-b",
          profileId: "profile-b",
        },
      },
    ],
  };
}

it("forwards group selection and process expansion to the graph", async () => {
  wrapper = mount(GraphNode, {
    props: {
      id: "head",
      data: groupedData(),
      isConnecting: false,
      isTarget: false,
      isTargetValid: false,
    },
  });
  const group = wrapper.getComponent({ name: "GraphNodeGroupContent" });
  group.vm.$emit("select-member", "tool");
  group.vm.$emit("toggle-process", "process:tool");
  expect(wrapper.emitted("select-member")).toEqual([["tool"]]);
  expect(wrapper.emitted("toggle-process")).toEqual([["process:tool"]]);
});
