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
  default: { template: "<div />" },
}));
vi.mock("./GraphNodeMenubar.vue", () => ({
  default: {
    name: "GraphNodeMenubar",
    props: ["messageId", "role", "modelId", "profileId", "scopeLabel"],
    template: "<div />",
    emits: ["regenerate", "view-detail", "screenshot"],
  },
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

it("uses the selected member for toolbar metadata and all forwarded message actions", async () => {
  wrapper = mount(GraphNode, {
    props: {
      id: "head",
      data: groupedData(),
      isConnecting: false,
      isTarget: false,
      isTargetValid: false,
    },
  });
  await wrapper.get(".node-wrapper").trigger("mouseenter");
  const menu = wrapper.getComponent({ name: "GraphNodeMenubar" });
  expect(menu.props()).toMatchObject({
    messageId: "tool",
    role: "tool",
    modelId: "model-b",
    profileId: "profile-b",
  });
  const options = { modelId: "chosen", profileId: "channel" };
  menu.vm.$emit("regenerate", options);
  menu.vm.$emit("screenshot");
  expect(wrapper.emitted("regenerate")).toEqual([["tool", options]]);
  expect(wrapper.emitted("screenshot")).toEqual([["tool"]]);
  // Async model selection retains the target captured before another segment was selected.
  menu.vm.$emit("regenerate", options, "head");
  expect(wrapper.emitted("regenerate")![1]).toEqual(["head", options]);
});

it("opens the selected member's details in readonly mode", async () => {
  wrapper = mount(GraphNode, {
    props: {
      id: "head",
      data: groupedData(),
      readonly: true,
      isConnecting: false,
      isTarget: false,
      isTargetValid: false,
    },
  });
  await wrapper.get(".node-wrapper").trigger("mouseenter");
  await wrapper.get(".readonly-details").trigger("click");
  expect(wrapper.emitted("view-detail")![0][0]).toBe("tool");
  expect(wrapper.findComponent({ name: "GraphNodeMenubar" }).exists()).toBe(
    false
  );
});
