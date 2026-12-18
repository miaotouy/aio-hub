// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { it, expect, vi } from "vitest";
import { ref } from "vue";
import MessageHeader from "../MessageHeader.vue";

vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: () => null }),
}));
vi.mock("../../../stores/userProfileStore", () => ({
  useUserProfileStore: () => ({ getEffectiveProfile: () => null }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({}),
}));
vi.mock("@/composables/useModelMetadata", () => ({
  useModelMetadata: () => ({}),
}));
vi.mock("@/tools/agent-manager/utils/agentAssetUtils", () => ({
  useResolvedAgentAvatar: () => ref(""),
}));
vi.mock("@/tools/user-profile-manager/utils/profileAssetUtils", () => ({
  useResolvedProfileAvatar: () => ref(""),
}));
vi.mock("../../../composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({
    settings: ref({ uiPreferences: { showTimestamp: true } }),
  }),
}));

it.each([
  { role: "user", inlineStatus: true },
  { role: "assistant", inlineStatus: false },
] as const)("refreshes the $role message time while idle", async (props) => {
  const timestamp = "2026-12-18T00:00:00Z";
  vi.useFakeTimers();
  vi.setSystemTime(new Date(timestamp));
  const wrapper = mount(MessageHeader, {
    props: {
      inlineStatus: props.inlineStatus,
      hideAvatar: true,
      message: {
        id: "message",
        parentId: null,
        childrenIds: [],
        content: [],
        role: props.role,
        status: "complete",
        timestamp,
      },
    },
    global: { stubs: { Avatar: true, DynamicIcon: true } },
  });

  try {
    expect(wrapper.get(".message-time").text()).toBe("刚刚");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(wrapper.get(".message-time").text()).toBe("1 分钟前");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(wrapper.get(".message-time").text()).toBe("2 分钟前");
  } finally {
    wrapper.unmount();
    vi.useRealTimers();
  }
});
