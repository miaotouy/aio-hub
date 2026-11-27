// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { ref } from "vue";
import { expect, it, vi } from "vitest";
import ActionButtonNode from "../ActionButtonNode.vue";

const chat = vi.hoisted(() => ({
  getInputState: () => ({
    content: "draft",
    hasAttachments: true,
    attachments: [{ id: "asset" }],
  }),
  sendMessage: vi.fn(),
}));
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
