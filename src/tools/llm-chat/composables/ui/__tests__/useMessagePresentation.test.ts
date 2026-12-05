// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { computed, defineComponent, h, ref } from "vue";
import { expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@/shared/chat/default-settings";
import { textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import {
  getPresentationCharacterCount,
  reportMessageCharacterCount,
  useMessagePresentation,
} from "../useMessagePresentation";

it("keeps historical row props stable across a text delta while updating process folding", () => {
  const messages = ref<ChatMessageNode[]>([
    {
      id: "u",
      role: "user",
      parentId: null,
      childrenIds: [],
      status: "complete",
      content: textMessageParts("question"),
    },
    {
      id: "a",
      role: "assistant",
      parentId: "u",
      childrenIds: [],
      status: "complete",
      content: [],
      metadata: {
        toolCallsRequested: [
          { requestId: "r", toolName: "read", status: "completed", args: {} },
        ],
      },
    },
    {
      id: "t",
      role: "tool",
      parentId: "a",
      childrenIds: [],
      status: "complete",
      content: textMessageParts("result"),
      metadata: {
        toolCall: { requestId: "r", toolName: "read", status: "success" },
      },
    },
    {
      id: "f",
      role: "assistant",
      parentId: "t",
      childrenIds: [],
      status: "complete",
      content: textMessageParts("answer"),
    },
  ]);
  let state!: ReturnType<typeof useMessagePresentation>;
  const wrapper = mount(
    defineComponent({
      setup() {
        state = useMessagePresentation(
          messages,
          ref({
            ...DEFAULT_SETTINGS.uiPreferences.bubbleLayout,
            continuous: true,
          }),
          undefined,
          { runs: () => [], choices: new Map(), enabled: () => true }
        );
        return () => null;
      },
    })
  );
  try {
    const first = state.presentation.value;
    expect(first.slots.map((s) => s.kind)).toEqual([
      "message",
      "process",
      "message",
    ]);
    messages.value[3].content = textMessageParts("answer continued 😀");
    const second = state.presentation.value;
    expect(second.slots[1]).toBe(first.slots[1]);
    expect(second.sourceRows).toBe(first.sourceRows);
    expect(second.groupById.get("a")).toBe(first.groupById.get("a"));
    expect(
      getPresentationCharacterCount(state.characterCounts, messages.value[3])
    ).toBe(18);
    messages.value[3].content = [];
    expect(state.presentation.value.slots.map((s) => s.kind)).toEqual([
      "message",
      "process",
    ]);
    expect(state.presentation.value.slots[1].members).toHaveLength(3);
    expect(
      getPresentationCharacterCount(state.characterCounts, messages.value[3])
    ).toBe(0);
  } finally {
    wrapper.unmount();
  }
});

it("keeps source text counts current after display recycling and reports attachment counts", async () => {
  const messages = ref<ChatMessageNode[]>([
    {
      id: "a",
      role: "assistant",
      parentId: null,
      childrenIds: [],
      status: "complete",
      content: textMessageParts("hello 😀"),
    },
  ]);
  const visible = ref(true);
  const reported = ref(7);
  let state!: ReturnType<typeof useMessagePresentation>;
  const Body = defineComponent({
    setup() {
      reportMessageCharacterCount(() => messages.value[0], reported);
      return () => null;
    },
  });
  const wrapper = mount(
    defineComponent({
      setup() {
        state = useMessagePresentation(
          messages,
          ref(DEFAULT_SETTINGS.uiPreferences.bubbleLayout)
        );
        const count = computed(() =>
          getPresentationCharacterCount(
            state.characterCounts,
            messages.value[0]
          )
        );
        return () =>
          h("div", [
            h("span", String(count.value)),
            visible.value ? h(Body) : null,
          ]);
      },
    })
  );
  try {
    expect(wrapper.get("span").text()).toBe("7");
    visible.value = false;
    await wrapper.vm.$nextTick();
    messages.value[0].content = textMessageParts("changed");
    await wrapper.vm.$nextTick();
    expect(wrapper.get("span").text()).toBe("7");
    messages.value[0].content = textMessageParts("new");
    await wrapper.vm.$nextTick();
    expect(wrapper.get("span").text()).toBe("3");
    messages.value[0].attachments = [{ id: "file" } as never];
    reported.value = 103;
    visible.value = true;
    await wrapper.vm.$nextTick();
    expect(wrapper.get("span").text()).toBe("103");
    messages.value[0].attachments = [];
    await wrapper.vm.$nextTick();
    expect(wrapper.get("span").text()).toBe("3");
  } finally {
    wrapper.unmount();
  }
});
