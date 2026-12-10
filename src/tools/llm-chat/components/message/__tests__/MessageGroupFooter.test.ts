// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { ref } from "vue";
import { expect, it, vi } from "vitest";
import { textMessageParts } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import MessageGroupFooter from "../MessageGroupFooter.vue";
import MessageStatistics from "../MessageStatistics.vue";

vi.mock("../../../composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({
    settings: ref({
      uiPreferences: {
        showCharCount: true,
        showTokenCount: true,
        showPerformanceMetrics: true,
      },
    }),
  }),
}));

function fixture() {
  const members: ChatMessageNode[] = ["assistant", "tool", "assistant"].map(
    (role, index) => ({
      id: String(index),
      parentId: index ? String(index - 1) : null,
      childrenIds: index < 2 ? [String(index + 1)] : [],
      role: role as ChatMessageNode["role"],
      status: "complete",
      content: textMessageParts("example"),
      metadata: { contentTokens: index + 1 },
    })
  );
  return {
    group: { id: "group", actor: members[0], members },
    characterCounts: new Map([
      ["0", 4],
      ["1", 100],
      ["2", 6],
    ]),
  };
}

it("discloses the non-tool character total and per-segment statistics on demand", async () => {
  const view = mount(MessageGroupFooter, {
    props: fixture(),
    global: { plugins: [ElementPlus] },
  });
  try {
    const button = view.get("button");
    expect(button.text()).toBe("3/3");
    expect(button.attributes("aria-expanded")).toBe("false");
    expect(view.findAllComponents(MessageStatistics)).toHaveLength(1);
    expect(view.get('[data-stat="content"]').text()).toBe("3");
    await button.trigger("click");
    expect(button.attributes("aria-expanded")).toBe("true");
    expect(view.get(".details").attributes("id")).toBe(
      button.attributes("aria-controls")
    );
    expect(view.get('.summary [data-meta-type="char"]').text()).toContain("10");
    expect(view.findAllComponents(MessageStatistics)).toHaveLength(3);
    await button.trigger("click");
    expect(button.attributes("aria-expanded")).toBe("false");
    expect(view.findAllComponents(MessageStatistics)).toHaveLength(1);
  } finally {
    view.unmount();
  }
});

it("avoids duplicating selected-tail statistics and keeps screenshot statistics compact", async () => {
  const view = mount(MessageGroupFooter, {
    props: { ...fixture(), tailSelected: true },
    global: { plugins: [ElementPlus] },
  });
  try {
    expect(view.get("button").text()).toBe("3/3");
    expect(view.findAllComponents(MessageStatistics)).toHaveLength(0);
    await view.setProps({ screenshotMode: true });
    expect(view.get("button").attributes("aria-expanded")).toBe("false");
    expect(view.find(".details").exists()).toBe(false);
    expect(view.findAllComponents(MessageStatistics)).toHaveLength(1);
    await view.get("button").trigger("click");
    expect(view.findAllComponents(MessageStatistics)).toHaveLength(3);
    await view.get("button").trigger("click");
    expect(view.find(".details").exists()).toBe(false);
  } finally {
    view.unmount();
  }
});

it("retains the last assistant usage while the next loop has only performance data", async () => {
  const props = fixture();
  props.group.members[0].metadata = {
    usage: { promptTokens: 12000, completionTokens: 100, totalTokens: 12100 },
  };
  props.group.members[2].metadata = { tokensPerSecond: 218.26 };
  const view = mount(MessageGroupFooter, {
    props,
    global: { plugins: [ElementPlus] },
  });
  try {
    expect(view.get('[data-stat="input"]').text()).toBe("12k");
    expect(view.get('[data-stat="output"]').text()).toBe("100");
    expect(view.get('[data-stat="speed"]').text()).toBe("218.26 t/s");
    const tool = {
      ...props.group.members[1],
      id: "last-tool",
      metadata: {
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      },
    };
    await view.setProps({
      group: { ...props.group, members: [...props.group.members, tool] },
    });
    expect(view.get('[data-stat="input"]').text()).toBe("12k");
  } finally {
    view.unmount();
  }
});
