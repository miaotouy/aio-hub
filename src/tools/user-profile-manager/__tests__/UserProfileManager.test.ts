// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { createPinia } from "pinia";
import { flushPromises, shallowMount } from "@vue/test-utils";
import { nextTick } from "vue";
import UserProfileManager from "../UserProfileManager.vue";
import { createDefaultUserProfileConfig } from "../../../shared/user-profiles/types";

const client = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn() }));
vi.mock("@/services/backend-user-profiles-client", () => ({
  backendUserProfilesClient: client,
}));

it("keeps the edited content and accepted revision when switching profiles and toggling the same profile", async () => {
  const profiles = ["first", "second"].map((id) => ({
    ...createDefaultUserProfileConfig(),
    id,
    name: id,
    createdAt: "2026-12-01",
    repositoryRevision: 1,
  }));
  client.list.mockResolvedValue({
    profiles,
    issues: [],
    settingsRevision: 1,
    globalProfileId: null,
  });
  client.save
    .mockResolvedValueOnce({ revision: 2 })
    .mockResolvedValueOnce({ revision: 3 });
  const wrapper = shallowMount(UserProfileManager, {
    global: {
      plugins: [createPinia()],
      stubs: {
        ProfileEditor: { template: "<div><slot /></div>" },
        ProfileSidebar: { name: "ProfileSidebar", template: "<div />" },
        UserProfileForm: {
          name: "UserProfileForm",
          props: ["modelValue"],
          template: "<div />",
        },
      },
    },
  });
  try {
    await flushPromises();
    const sidebar = wrapper.getComponent({ name: "ProfileSidebar" });
    const form = wrapper.getComponent({ name: "UserProfileForm" });
    form.vm.$emit("update:modelValue", {
      ...form.props("modelValue"),
      content: "new draft",
    });
    await nextTick();
    sidebar.vm.$emit("select", "second");
    await flushPromises();
    sidebar.vm.$emit("select", "first");
    await nextTick();
    expect(form.props("modelValue")).toMatchObject({
      content: "new draft",
      repositoryRevision: 2,
    });
    sidebar.vm.$emit("toggle", profiles[0]);
    await flushPromises();
    expect(client.save.mock.calls[1][0]).toMatchObject({
      expectedRevision: 2,
      profile: { id: "first", content: "new draft", enabled: false },
    });
  } finally {
    wrapper.unmount();
  }
});
