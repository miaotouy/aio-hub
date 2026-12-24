import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";
import { h } from "vue";
import MessageGroupBackgrounds from "../MessageGroupBackgrounds.vue";
import type { BubbleLayoutConfig } from "@/shared/chat/types/settings";
import type { MessagePresentationGroup } from "../../../utils/messagePresentation";

it("keeps the outer hover frame highlighted across embedded messages and their gaps", async () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  const wrapper = mount(MessageGroupBackgrounds, {
    props: {
      layout: { continuous: true, mode: "card" } as BubbleLayoutConfig,
      showAvatar: false,
      interactive: true,
      groups: [
        {
          id: "group",
          actor: { id: "first", role: "assistant" },
          members: [{ id: "first" }, { id: "second" }],
          slotIds: ["process"],
        },
      ] as MessagePresentationGroup[],
    },
    slots: {
      default: () =>
        h("div", { class: "chat-message-rows" }, [
          h(
            "div",
            { class: "message-slot grouped-segment", "data-group-id": "group" },
            [
              h("div", { class: "message-body" }, [
                h("div", { class: "process-steps" }, [
                  h("div", { class: "process-step grouped-segment" }, [
                    h("div", { class: "message-body" }, "Thinking"),
                  ]),
                  h("div", { class: "process-step grouped-segment" }, [
                    h("div", { class: "message-body" }, "Tool"),
                  ]),
                ]),
              ]),
            ]
          ),
        ]),
    },
  });
  try {
    for (const target of [
      ...wrapper.findAll(".process-step .message-body"),
      wrapper.get(".process-steps"),
    ]) {
      await target.trigger("pointerover");
      expect(wrapper.get(".group-frame").classes()).toContain("highlighted");
    }
    await wrapper.get(".message-stack").trigger("pointerleave");
    expect(wrapper.get(".group-frame").classes()).not.toContain("highlighted");
  } finally {
    wrapper.unmount();
    vi.unstubAllGlobals();
  }
});
