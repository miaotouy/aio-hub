// Copyright 2026 miaotouy(Github@miaotouy)
import { mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatSessionDetail } from "@/shared/chat/session";

const flow = vi.hoisted(() => ({
  nodes: {} as Record<string, any>,
  viewport: {} as any,
}));
vi.mock("@vue-flow/core", async () => {
  const { ref } = await import("vue");
  flow.viewport = ref({ x: 10, y: 20, zoom: 1 });
  return {
    useVueFlow: () => ({
      findNode: (id: string) => flow.nodes[id],
      viewport: flow.viewport,
    }),
  };
});
vi.mock("./GraphNodeMenubar.vue", () => ({
  default: {
    name: "GraphNodeMenubar",
    props: [
      "messageId",
      "role",
      "modelId",
      "profileId",
      "scopeLabel",
      "isEnabled",
    ],
    emits: [
      "regenerate",
      "view-detail",
      "screenshot",
      "interaction-active-change",
    ],
    template: '<div class="graph-node-menubar"><button>操作</button></div>',
  },
}));
const GraphNodeToolbar = (await import("./GraphNodeToolbar.vue")).default;
const { reactive } = await import("vue");
let wrapper: VueWrapper;
let graph: HTMLElement;
let nodeA: HTMLElement;
let nodeB: HTMLElement;
const session = { id: "session-a", nodes: {} } as ChatSessionDetail;

beforeEach(() => {
  vi.useFakeTimers();
  const data = { role: "assistant", isEnabled: true, isActiveLeaf: false };
  const members = [
    { id: "head", role: "assistant" },
    { id: "tool", role: "tool", isEnabled: false },
  ];
  flow.nodes = reactive({
    head: {
      id: "head",
      computedPosition: { x: 100, y: 200 },
      dimensions: { width: 300, height: 120 },
      data: {
        ...data,
        selectedMemberId: "tool",
        group: { members },
        memberData: [
          { message: members[0], data },
          {
            message: members[1],
            data: {
              ...data,
              role: "tool",
              modelId: "model-b",
              profileId: "profile-b",
            },
          },
        ],
      },
    },
    other: {
      id: "other",
      data,
      computedPosition: { x: 300, y: 400 },
      dimensions: { width: 200, height: 100 },
    },
  });
  flow.viewport.value = { x: 10, y: 20, zoom: 1 };
  graph = document.createElement("div");
  graph.innerHTML =
    '<div class="vue-flow__node-custom" data-id="head" tabindex="0"></div><div class="vue-flow__node-custom" data-id="other" tabindex="0"></div>';
  document.body.append(graph);
  [nodeA, nodeB] = Array.from(graph.children) as HTMLElement[];
});
afterEach(() => {
  wrapper?.unmount();
  graph.remove();
  vi.useRealTimers();
});
function setup(readonly = false) {
  wrapper = mount(GraphNodeToolbar, {
    props: { graphRoot: graph, session, readonly },
    attachTo: graph,
  });
}
async function point(element: HTMLElement) {
  element.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
  await nextTick();
}
function menu() {
  return wrapper.getComponent({ name: "GraphNodeMenubar" });
}

it("reuses one toolbar across nodes and resolves grouped message actions", async () => {
  setup();
  await point(nodeA);
  const instance = menu().vm;
  expect(menu().props()).toMatchObject({
    messageId: "tool",
    role: "tool",
    modelId: "model-b",
    profileId: "profile-b",
    scopeLabel: "分段 2/2",
    isEnabled: false,
  });
  menu().vm.$emit("screenshot");
  expect(wrapper.emitted("screenshot")).toEqual([["tool"]]);
  await point(nodeB);
  expect(menu().vm).toBe(instance);
  expect(menu().props("messageId")).toBe("other");
  nodeB.dispatchEvent(
    new MouseEvent("pointerout", { bubbles: true, relatedTarget: graph })
  );
  await vi.advanceTimersByTimeAsync(160);
  expect(wrapper.get('[role="toolbar"]').isVisible()).toBe(false);
  await point(nodeA);
  expect(menu().vm).toBe(instance);
});

it("keeps the toolbar usable across the pointer gap and while keyboard focused", async () => {
  setup();
  await point(nodeA);
  nodeA.dispatchEvent(
    new MouseEvent("pointerout", { bubbles: true, relatedTarget: graph })
  );
  await vi.advanceTimersByTimeAsync(80);
  await point(wrapper.get("button").element as HTMLElement);
  await vi.advanceTimersByTimeAsync(160);
  expect(wrapper.get('[role="toolbar"]').isVisible()).toBe(true);
  (wrapper.get("button").element as HTMLElement).focus();
  await point(nodeB);
  expect(menu().props("messageId")).toBe("tool");
  (wrapper.get("button").element as HTMLElement).blur();
  nodeA.focus();
  await nextTick();
  expect(menu().props("messageId")).toBe("tool");
});

it("locks the message through popups, including group selection changes", async () => {
  setup();
  await point(nodeA);
  menu().vm.$emit("interaction-active-change", true);
  flow.nodes.head.data.selectedMemberId = "head";
  await point(nodeB);
  await vi.advanceTimersByTimeAsync(160);
  expect(menu().props("messageId")).toBe("tool");
  const options = { modelId: "chosen", profileId: "channel" };
  menu().vm.$emit("regenerate", options, "tool");
  expect(wrapper.emitted("regenerate")).toEqual([["tool", options]]);
  menu().vm.$emit("interaction-active-change", false);
  await nextTick();
  expect(menu().props("messageId")).toBe("other");
});

it("tracks node movement, dimensions and zoom without recreating the menu", async () => {
  setup();
  await point(nodeA);
  const instance = menu().vm;
  expect(wrapper.get('[role="toolbar"]').attributes("style")).toContain(
    "left: 260px"
  );
  expect(wrapper.get('[role="toolbar"]').attributes("style")).toContain(
    "top: 348px"
  );
  flow.nodes.head.computedPosition.x = 200;
  flow.nodes.head.dimensions.height = 200;
  flow.viewport.value = { x: 0, y: 0, zoom: 0.5 };
  await nextTick();
  expect(wrapper.get('[role="toolbar"]').attributes("style")).toContain(
    "left: 175px"
  );
  expect(wrapper.get('[role="toolbar"]').attributes("style")).toContain(
    "top: 204px"
  );
  expect(menu().vm).toBe(instance);
});

it("opens readonly details for the selected member and resets on a session switch", async () => {
  setup(true);
  nodeA.focus();
  await nextTick();
  await wrapper.get("button").trigger("click");
  expect(wrapper.emitted("view-detail")![0][0]).toBe("tool");
  await wrapper.setProps({ session: { ...session, id: "session-b" } });
  expect(wrapper.find('[role="toolbar"]').exists()).toBe(false);
});
