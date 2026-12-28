// Copyright 2026 miaotouy(Github@miaotouy) · SPDX-License-Identifier: Apache-2.0
import { flushPromises, shallowMount, type VueWrapper } from "@vue/test-utils";
import { reactive, ref } from "vue";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatSessionIndex } from "@/shared/chat/session";
import MiniSessionList from "./MiniSessionList.vue";

const chatStore = reactive({
  sessions: [] as ChatSessionIndex[],
  currentSessionId: "current",
});
const isSearching = ref(false);
const sessionResults = ref<{ id: string; matches: unknown[] }[]>([]);
const scrollToIndex = vi.fn();

vi.mock("../../stores/llmChatStore", () => ({
  useLlmChatStore: () => chatStore,
}));
vi.mock("@/composables/useMeasuredVirtualizer", () => ({
  useMeasuredVirtualizer: () =>
    ref({
      getVirtualItems: () => [],
      getTotalSize: () => 1000,
      scrollToIndex,
    }),
}));
vi.mock("../../composables/chat/useLlmSearch", () => ({
  useLlmSearch: () => ({
    isSearching,
    sessionResults,
    matchMode: ref("exact"),
    search: () => {
      isSearching.value = true;
    },
    clearSearch: () => {
      isSearching.value = false;
      sessionResults.value = [];
    },
  }),
}));
vi.mock("../../composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ selectAgent: vi.fn() }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({}),
}));
vi.mock("../../composables/chat/useTopicNamer", () => ({
  useTopicNamer: () => ({ isGenerating: () => false }),
}));
vi.mock("../../composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({ settings: ref({}) }),
}));
vi.mock("../../stores/messageInputStore", () => ({
  useMessageInputStore: () => ({}),
}));

let view: VueWrapper | undefined;
const session = (id: string, lastUserMessageAt: string) =>
  ({
    id,
    name: `搜索 ${id}`,
    lastUserMessageAt,
    updatedAt: lastUserMessageAt,
  }) as ChatSessionIndex;

beforeEach(() => {
  scrollToIndex.mockClear();
  chatStore.currentSessionId = "current";
  chatStore.sessions = [
    { ...session("current", "2026-12-01"), updatedAt: "2026-12-04" },
    session("other", "2026-12-02"),
  ];
  isSearching.value = false;
  sessionResults.value = [];
});
afterEach(() => {
  view?.unmount();
  view = undefined;
});

function render() {
  view = shallowMount(MiniSessionList, {
    global: {
      stubs: {
        InputPanelHeader: false,
        ElInput: {
          props: ["modelValue"],
          emits: ["update:modelValue"],
          template:
            '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
        },
      },
    },
  });
  return view;
}

it("does not recenter through progressive search results, completion and index refreshes", async () => {
  const wrapper = render();
  await flushPromises();
  expect(scrollToIndex).toHaveBeenCalledExactlyOnceWith(1, { align: "center" });
  scrollToIndex.mockClear();
  await wrapper.get("input").setValue("搜索");
  sessionResults.value = [{ id: "current", matches: [] }];
  await flushPromises();
  sessionResults.value = [
    { id: "other", matches: [] },
    { id: "current", matches: [] },
  ];
  await flushPromises();
  isSearching.value = false;
  await flushPromises();
  await wrapper.get("input").setValue("");
  chatStore.sessions = [
    session("current", "2026-12-03"),
    session("other", "2026-12-02"),
  ];
  await flushPromises();

  expect(scrollToIndex).not.toHaveBeenCalled();
});

it("waits for the current session to load and locates a newly selected session", async () => {
  chatStore.sessions = [];
  render();
  await flushPromises();
  expect(scrollToIndex).not.toHaveBeenCalled();

  chatStore.sessions = [
    { ...session("current", "2026-12-01"), updatedAt: "2026-12-04" },
    session("other", "2026-12-02"),
  ];
  await flushPromises();
  expect(scrollToIndex).toHaveBeenLastCalledWith(1, { align: "center" });
  chatStore.currentSessionId = "other";
  await flushPromises();
  expect(scrollToIndex).toHaveBeenLastCalledWith(0, { align: "center" });
  expect(scrollToIndex).toHaveBeenCalledTimes(2);
});
