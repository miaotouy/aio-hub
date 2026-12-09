// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { ref } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { graphMessageActionsKey } from "../composables/graphMessageActions";
import GraphMessageActions from "./GraphMessageActions.vue";

const chat = vi.hoisted(() => ({
  getInputState: vi.fn(() => ({ content: "", hasAttachments: false })),
  sendMessage: vi.fn(),
}));
vi.mock("@/tools/llm-chat/services/llmChatService", () => ({
  llmChatService: chat,
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({
    getAgentById: (id: string) => ({
      interactionConfig: { sendButtonCreateBranch: id === "branch-agent" },
    }),
  }),
}));
vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: ref(null) }),
}));
const wrappers: ReturnType<typeof mount>[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  vi.clearAllMocks();
});

it("keeps each segment's message and agent binding when options switch between inline and floating presentations", async () => {
  const open = vi.fn();
  const context = ref({
    sessionId: "session",
    readonly: false,
    floating: false,
    open,
  });
  const wrapper = mount(GraphMessageActions, {
    props: {
      message: {
        id: "first",
        childrenIds: [],
        parentId: null,
        content: [],
        role: "assistant",
        status: "queued",
        metadata: { agentId: "branch-agent" },
      } as ChatMessageNode,
      actions: [{ action: "send", label: "相同", content: "first-choice" }],
    },
    global: {
      provide: { [graphMessageActionsKey as symbol]: context },
      stubs: { ElTooltip: { template: "<slot />" } },
    },
  });
  wrappers.push(wrapper);
  await wrapper.get("button.action-button").trigger("click");
  await flushPromises();
  expect(chat.sendMessage).toHaveBeenLastCalledWith("first-choice", {
    sessionId: "session",
    parentId: "first",
  });
  context.value.floating = true;
  await wrapper.vm.$nextTick();
  await wrapper.get("button.options-trigger").trigger("click");
  expect(open).toHaveBeenLastCalledWith("first", expect.any(Event));
  await wrapper.setProps({
    full: true,
    message: {
      id: "second",
      childrenIds: [],
      parentId: null,
      content: [],
      role: "assistant",
      status: "queued",
      metadata: { agentId: "current-agent" },
    } as ChatMessageNode,
    actions: [{ action: "send", label: "相同", content: "second-choice" }],
  });
  await wrapper.get("button.action-button").trigger("click");
  await flushPromises();
  expect(chat.sendMessage).toHaveBeenLastCalledWith("second-choice", {
    sessionId: "session",
  });
});
