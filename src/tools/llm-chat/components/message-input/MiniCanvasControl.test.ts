// Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { ref } from "vue";
import { expect, it, vi } from "vitest";
import MiniCanvasControl from "./MiniCanvasControl.vue";

const selected = ref<string | null>("first");
const agents = new Map(
  ["first", "second"].map((id) => [
    id,
    {
      id,
      toolCallConfig: { toolSettings: { "web-canvas": { canvasId: id } } },
    },
  ])
);
const createCanvas = vi.fn();
vi.mock("../../composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: selected }),
}));
vi.mock("@/tools/web-canvas/stores/canvasStore", () => ({
  useCanvasStore: () => ({
    canvasList: [],
    loadCanvasList: async () => {},
    createCanvas,
  }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({
    getAgentById: (id: string) => agents.get(id),
    persistAgent: vi.fn(),
  }),
}));
vi.mock("@/stores/tools", () => ({ useToolsStore: () => ({}) }));

it("binds a newly created canvas to the requesting agent after the user switches agents", async () => {
  let finish!: (value: { id: string }) => void;
  createCanvas.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const view = mount(MiniCanvasControl, {
    global: {
      stubs: {
        ElButton: { template: "<button><slot/></button>" },
        ElSelect: true,
        ElOption: true,
      },
    },
  });
  try {
    await view
      .findAll("button")
      .find((b) => b.text() === "新建")!
      .trigger("click");
    selected.value = "second";
    finish({ id: "created" });
    await flushPromises();
    expect(
      agents.get("first")?.toolCallConfig.toolSettings["web-canvas"].canvasId
    ).toBe("created");
    expect(
      agents.get("second")?.toolCallConfig.toolSettings["web-canvas"].canvasId
    ).toBe("second");
  } finally {
    view.unmount();
  }
});
