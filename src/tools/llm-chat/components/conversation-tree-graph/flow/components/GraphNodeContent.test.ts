// Copyright 2026 miaotouy(Github@miaotouy)
import { mount } from "@vue/test-utils";
import { reactive, ref } from "vue";
import ElementPlus from "element-plus";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { textMessageParts } from "@/shared/chat/content";

const settings = ref({
  uiPreferences: {
    showAvatar: true,
    showTimestamp: false,
    showMessageStatus: true,
    showModelInfo: false,
    showTokenCount: true,
    showPerformanceMetrics: true,
  },
});
vi.mock("@/tools/llm-chat/composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({ settings }),
}));
vi.mock(
  "@/tools/llm-chat/composables/features/useTranscriptionManager",
  () => ({
    useTranscriptionManager: () => ({
      computeWillUseTranscription: () => false,
    }),
  })
);
vi.mock("@/components/common/Avatar.vue", () => ({
  default: { template: '<div data-testid="avatar" />' },
}));
vi.mock("@/components/common/DynamicIcon.vue", () => ({ default: {} }));
vi.mock("@/tools/llm-chat/components/AttachmentCard.vue", () => ({
  default: {},
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), error: vi.fn() },
}));
const GraphNodeContent = (await import("./GraphNodeContent.vue")).default;
let wrapper: ReturnType<typeof mount>;
afterEach(() => wrapper?.unmount());

// 状态和用量只改消息元数据时，也必须更新画布卡片，且遵守显示偏好。
it("updates status, diagnostics and shared statistics without replacing graph data", async () => {
  const message = reactive({
    id: "reply",
    parentId: null,
    childrenIds: [],
    role: "assistant",
    status: "queued",
    content: textMessageParts(""),
    metadata: {},
  }) as ChatMessageNode;
  const data = {
    name: "Assistant",
    avatar: "🤖",
    contentPreview: "",
    isActiveLeaf: false,
    isEnabled: true,
    colors: { background: "#fff", border: "#ddd" },
    timestamp: "2026-12-05T00:00:00Z",
    role: "assistant" as const,
    status: "queued" as const,
    subtitleInfo: null,
  };
  wrapper = mount(GraphNodeContent, {
    props: { data, message },
    global: { plugins: [ElementPlus] },
  });
  expect(wrapper.get('[role="status"]').text()).toBe("排队");

  message.status = "complete";
  message.metadata = {
    emptyResponseDiagnostic: "回复缺少正文",
    usage: {
      promptTokens: 20,
      completionTokens: 0,
      totalTokens: 20,
      promptTokensDetails: { cachedTokens: 0 },
    },
    requestStartTime: 100,
    firstTokenTime: 200,
    requestEndTime: 1100,
  };
  await wrapper.vm.$nextTick();
  expect(wrapper.get('[role="status"]').text()).toBe("异常回复");
  expect(wrapper.get(".error-text").text()).toContain("回复缺少正文");
  expect(
    wrapper.get('[data-stat="cache-read"]').attributes("aria-label")
  ).toContain("0 tokens");
  expect(
    wrapper.get('[data-stat="latency"]').attributes("aria-label")
  ).toContain("100ms");

  message.metadata.usage!.promptTokensDetails!.cachedTokens = 12;
  settings.value.uiPreferences.showAvatar = false;
  settings.value.uiPreferences.showMessageStatus = false;
  await wrapper.vm.$nextTick();
  expect(
    wrapper.get('[data-stat="cache-read"]').attributes("aria-label")
  ).toContain("12 tokens");
  expect(wrapper.find('[data-testid="avatar"]').exists()).toBe(false);
  expect(wrapper.find('[role="status"]').exists()).toBe(false);
});
