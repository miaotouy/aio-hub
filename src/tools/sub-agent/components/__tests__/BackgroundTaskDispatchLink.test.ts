// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { expect, it, vi } from "vitest";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import BackgroundTaskDispatchLink from "../BackgroundTaskDispatchLink.vue";

const mocks = vi.hoisted(() => ({
  toggleTaskPanel: vi.fn(),
  getSnapshot: vi.fn(),
  subscribe: vi.fn(),
}));
vi.mock("@/services/backend-sub-agents-client", () => ({
  subAgentTasks: { ...mocks, refresh: async () => {} },
}));
vi.mock("../../composables/useChatPanelActions", () => ({
  useChatPanelActions: () => ({
    toggleTaskPanel: mocks.toggleTaskPanel,
    isPanelActive: () => false,
  }),
}));
vi.mock("../../composables/confirmCancelTask", () => ({
  confirmCancelTask: vi.fn(),
}));
vi.mock("@/tools/llm-chat/stores/llmChatStore", () => ({
  useLlmChatStore: () => ({}),
}));
vi.mock("@/tools/llm-chat/composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({
    settings: {
      value: { uiPreferences: { showAvatar: false, bubbleLayout: {} } },
    },
  }),
}));
vi.mock("../BackgroundTaskAgentAvatar.vue", () => ({
  default: { template: "<span />" },
}));
vi.mock("@/utils/customMessage", () => ({ customMessage: {} }));
vi.mock("@/utils/logger", () => ({ createModuleLogger: () => ({}) }));

it("keeps two tasks for the same child distinct as progress turns into a result", async () => {
  const message: ChatMessageNode = {
    id: "tool",
    parentId: null,
    childrenIds: [],
    role: "tool",
    status: "complete",
    content: [],
    metadata: {
      toolCalls: ["a", "b"].map((taskId) => ({
        requestId: "same",
        toolName: "ask",
        status: "success",
        resultMetadata: { backgroundTask: { taskId, childSessionId: "child" } },
      })),
    },
  };
  let refresh!: () => void;
  mocks.subscribe.mockImplementation((listener) => {
    refresh = listener;
    return () => {};
  });
  let complete = false;
  mocks.getSnapshot.mockImplementation((taskId: string) => ({
    taskId,
    childSessionId: "child",
    parentSessionId: "parent",
    targetAgent: { kind: "agent", actorName: "助理" },
    requestPreview: `整理资料 ${taskId}`,
    state: complete ? "completed" : "running",
    lastOperationSummary: "准备中",
    currentOperation: { summary: `核对记录 ${taskId}` },
    result: complete ? { summary: `交付文档 ${taskId}` } : undefined,
    recentActivity: complete ? [{ summary: `交付文档 ${taskId}` }] : [],
  }));
  const wrapper = mount(BackgroundTaskDispatchLink, { props: { message } });
  try {
    await nextTick();
    expect(wrapper.text()).toContain("核对记录 a");
    complete = true;
    refresh();
    await nextTick();
    const rows = wrapper.findAll(".dispatch-link");
    expect(rows).toHaveLength(2);
    for (const [index, taskId] of ["a", "b"].entries()) {
      const row = rows[index];
      expect(row.text()).toContain(`整理资料 ${taskId}`);
      expect(row.text().split(`交付文档 ${taskId}`)).toHaveLength(2);
      await row.get("button").trigger("click");
      expect(mocks.toggleTaskPanel).toHaveBeenLastCalledWith({
        taskId,
        childSessionId: "child",
        sourceSessionId: "parent",
        mode: "sheet",
      });
    }
  } finally {
    wrapper.unmount();
  }
});
