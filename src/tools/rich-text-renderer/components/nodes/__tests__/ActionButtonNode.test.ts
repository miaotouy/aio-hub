// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { ref } from "vue";
import { beforeEach, expect, it, vi } from "vitest";
import ActionButtonNode from "../ActionButtonNode.vue";
import { messageActionContextKey } from "../../../composables/useMessageAction";

const chat = vi.hoisted(() => ({
  getInputState: vi.fn(() => ({
    content: "draft",
    hasAttachments: true,
    attachments: [{ id: "asset" }],
  })),
  addContentToInput: vi.fn(() => ({ success: true })),
  sendMessage: vi.fn(),
}));
beforeEach(() => {
  vi.clearAllMocks();
});
vi.mock("@/tools/llm-chat/services/llmChatService", () => ({
  llmChatService: chat,
}));

it("sends the greeting choice with the existing draft and attachments on its requested branch", async () => {
  const wrapper = mount(ActionButtonNode, {
    props: {
      nodeId: "button",
      label: "选择",
      content: "choice",
      action: "send",
    },
    global: {
      provide: {
        messageId: "greeting",
        agentInteractionConfig: ref({ sendButtonCreateBranch: true }),
      },
      stubs: { ElTooltip: { template: "<slot />" } },
    },
  });
  await wrapper.get("button").trigger("click");
  await vi.waitFor(() =>
    expect(chat.sendMessage).toHaveBeenCalledWith("draft\nchoice", {
      parentId: "greeting",
      attachments: [{ id: "asset" }],
    })
  );
  wrapper.unmount();
});

it("captures the originating session and message, and blocks a second send while the first is pending", async () => {
  let finish!: () => void;
  chat.sendMessage.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      })
  );
  const context = ref({
    sessionId: "source",
    messageId: "member",
    createBranch: true,
    readonly: false,
  });
  const wrapper = mount(ActionButtonNode, {
    props: {
      nodeId: "choice",
      label: "继续",
      content: "answer",
      action: "send",
    },
    global: {
      provide: { [messageActionContextKey as symbol]: context },
      stubs: { ElTooltip: { template: "<slot />" } },
    },
  });
  const button = wrapper.get("button");
  await button.trigger("click");
  await flushPromises();
  expect(chat.getInputState).toHaveBeenCalledWith("source");
  expect(chat.sendMessage).toHaveBeenCalledWith("draft\nanswer", {
    sessionId: "source",
    parentId: "member",
    attachments: [{ id: "asset" }],
  });
  expect(button.attributes("disabled")).toBeDefined();
  await button.trigger("click");
  expect(chat.sendMessage).toHaveBeenCalledTimes(1);
  await wrapper.setProps({ action: "input" });
  finish();
  await flushPromises();
  context.value.readonly = true;
  await wrapper.vm.$nextTick();
  expect(button.attributes("disabled")).toBeDefined();
  await wrapper.setProps({ action: "input" });
  expect(button.attributes("disabled")).toBeDefined();
  context.value.readonly = false;
  await wrapper.vm.$nextTick();
  await button.trigger("click");
  await flushPromises();
  expect(chat.addContentToInput).toHaveBeenCalledWith("answer", {
    sessionId: "source",
  });
  await wrapper.setProps({ action: "copy", context: { readonly: true } });
  expect(button.attributes("disabled")).toBeUndefined();
  wrapper.unmount();
});
