// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { ref } from "vue";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import MessageStatistics from "../MessageStatistics.vue";

const preferences = vi.hoisted(() => ({
  showCharCount: true,
  showTokenCount: true,
  showPerformanceMetrics: true,
}));
vi.mock("../../../composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({ settings: ref({ uiPreferences: preferences }) }),
}));

let wrapper: ReturnType<typeof mount> | undefined;
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

function render(metadata: ChatMessageNode["metadata"], role = "assistant") {
  const message = {
    id: "stats",
    role,
    status: "complete",
    metadata,
  } as ChatMessageNode;
  const view = mount(MessageStatistics, {
    props: { message, charCount: 2991 },
    attachTo: document.body,
    global: { plugins: [ElementPlus] },
  });
  wrapper = view;
  return { view, message };
}

it("keeps cache reads and writes beside input and exposes exact usage behind compact counts", async () => {
  const { view } = render({
    contentTokens: 8118,
    usage: {
      promptTokens: 71692,
      completionTokens: 9000,
      totalTokens: 80692,
      promptTokensDetails: {
        cachedTokens: 16764,
        cacheWriteTokens: 12000,
        cacheWrite5mTokens: 10000,
        cacheWrite1hTokens: 2000,
      },
    },
  });
  expect(
    view
      .findAll('[data-meta-type="token"]')
      .map((item) => item.attributes("data-stat"))
  ).toEqual(["input", "cache-read", "cache-write", "output"]);
  expect(view.get('[data-stat="input"]').text()).toBe("71.7k");
  expect(view.get('[data-stat="input"]').attributes("aria-label")).toContain(
    "71,692 tokens；Token 总计：79,810"
  );
  expect(view.get('[data-stat="output"]').text()).toBe("8,118");
  const creation = view.get('[data-stat="cache-write"]');
  expect(creation.attributes("aria-label")).toContain("12,000 tokens");
  expect(creation.attributes("aria-label")).toContain(
    "5 分钟：10,000 tokens；1 小时：2,000 tokens"
  );
  expect(creation.attributes("tabindex")).toBe("0");
  (creation.element as HTMLElement).focus();
  await vi.waitFor(() => {
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      "5 分钟：10,000 tokens"
    );
  });
});

it.each([
  { cachedTokens: undefined, cacheWriteTokens: undefined, visible: [] },
  { cachedTokens: 0, cacheWriteTokens: 0, visible: [] },
  { cachedTokens: 128, cacheWriteTokens: 0, visible: ["cache-read"] },
  { cachedTokens: 0, cacheWriteTokens: 64, visible: ["cache-write"] },
])(
  "shows only positive cache usage: $cachedTokens read, $cacheWriteTokens written",
  ({ cachedTokens, cacheWriteTokens, visible }) => {
    const { view } = render({
      usage: {
        promptTokens: 256,
        completionTokens: 2,
        totalTokens: 258,
        promptTokensDetails: { cachedTokens, cacheWriteTokens },
      },
    });
    expect(
      view
        .findAll('[data-meta-type="token"]')
        .map((item) => item.attributes("data-stat"))
    ).toEqual(["input", ...visible, "output"]);
  }
);

it("updates live counts, hides unreported output and clears the incomplete indicator on finalization", async () => {
  const { view, message } = render({
    usageIncomplete: true,
    usage: {
      promptTokens: 100,
      completionTokens: 0,
      totalTokens: 100,
      providerUsageStatus: "partial",
      reportedUsageFields: { prompt_tokens: 100 },
    },
  });
  expect(view.get('[data-stat="input"]').text()).toBe("100");
  expect(view.find('[data-stat="output"]').exists()).toBe(false);
  expect(view.find('[data-stat="usage-status"]').exists()).toBe(true);
  await view.setProps({
    message: {
      ...message,
      metadata: {
        usageIncomplete: false,
        usage: { promptTokens: 100, completionTokens: 15, totalTokens: 115 },
      },
    },
  });
  expect(view.get('[data-stat="output"]').text()).toBe("15");
  expect(view.find('[data-stat="usage-status"]').exists()).toBe(false);
});

it("shows available request metrics during generation and preserves local message counts", async () => {
  const { view, message: userMessage } = render({ contentTokens: 262 }, "user");
  expect(view.get('[data-stat="content"]').text()).toBe("262");
  expect(view.findAll('[data-meta-type="performance"]')).toHaveLength(0);
  const message = {
    ...userMessage,
    role: "assistant" as const,
    status: "generating" as const,
    metadata: {
      requestStartTime: 0,
      firstTokenTime: 14440,
      requestEndTime: 56900,
      tokensPerSecond: 191.02,
    },
  };
  await view.setProps({ message });
  expect(view.get('[data-stat="speed"]').text()).toBe("191.02 t/s");
  expect(view.get('[data-stat="latency"]').text()).toBe("14.44s");
  expect(view.get('[data-stat="duration"]').text()).toBe("56.9s");
  await view.setProps({
    message: {
      ...message,
      metadata: { requestStartTime: 0, firstTokenTime: 14440 },
    },
  });
  expect(view.get('[data-stat="latency"]').text()).toBe("14.44s");
  expect(view.find('[data-stat="speed"]').exists()).toBe(false);
  expect(view.find('[data-stat="duration"]').exists()).toBe(false);
});
