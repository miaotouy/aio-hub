// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { createPinia } from "pinia";
import { flushPromises, mount, shallowMount } from "@vue/test-utils";
import { nextTick } from "vue";
import UserProfileManager from "../UserProfileManager.vue";
import CreateUserProfileDialog from "../components/user-profile/CreateUserProfileDialog.vue";
import EditUserProfileDialog from "../components/user-profile/EditUserProfileDialog.vue";
import UserProfileForm from "../components/user-profile/UserProfileForm.vue";
import {
  createDefaultUserProfileConfig,
  type UserProfile,
} from "../../../shared/user-profiles/types";
import type { UserProfileWriteCommand } from "@/shared/runtime/user-profiles";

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

it.each([
  { action: "保存", entryId: "portrait-entry", revision: 2 },
  { action: "取消", entryId: undefined, revision: 1 },
])(
  "opens the accepted profile after $action in the asset editor",
  async ({ action, entryId, revision }) => {
    let accepted: UserProfile | undefined;
    client.list.mockImplementation(async () => ({
      profiles: accepted ? [accepted] : [],
      issues: [],
      settingsRevision: 1,
      globalProfileId: null,
    }));
    client.save.mockImplementation(async (command: UserProfileWriteCommand) => {
      expect(command.expectedRevision).toBe(
        accepted?.repositoryRevision ?? null
      );
      const revision = (accepted?.repositoryRevision ?? 0) + 1;
      accepted = { ...command.profile, repositoryRevision: revision };
      return { revision };
    });
    const wrapper = mount(UserProfileManager, {
      global: {
        plugins: [createPinia()],
        stubs: {
          ProfileEditor: { template: "<div><slot /></div>" },
          ProfileSidebar: { name: "ProfileSidebar", template: "<div />" },
          UserProfileForm: {
            name: "UserProfileForm",
            props: ["modelValue", "profileId"],
            emits: ["update:modelValue", "save-and-add"],
            template: "<div />",
          },
          BaseDialog: {
            props: ["modelValue"],
            template:
              '<div v-if="modelValue"><slot name="content"/><slot name="footer"/></div>',
          },
          ElButton: { template: "<button><slot /></button>" },
        },
      },
    });
    try {
      await flushPromises();
      wrapper.getComponent({ name: "ProfileSidebar" }).vm.$emit("add");
      await nextTick();
      const createDialog = wrapper.getComponent(CreateUserProfileDialog);
      const form = createDialog.getComponent(UserProfileForm);
      form.vm.$emit("update:modelValue", {
        ...form.props("modelValue"),
        name: "New profile",
      });
      form.vm.$emit("save-and-add");
      await flushPromises();

      const editDialog = createDialog.getComponent(EditUserProfileDialog);
      const assetForm = editDialog.getComponent(UserProfileForm);
      assetForm.vm.$emit("update:modelValue", {
        ...assetForm.props("modelValue"),
        portraitEntryId: "portrait-entry",
        portraitAsset: "portrait.png",
      });
      await editDialog
        .findAll("button")
        .find((button) => button.text() === action)!
        .trigger("click");
      await flushPromises();

      expect(createDialog.props("visible")).toBe(false);
      const centerDraft = wrapper
        .getComponent(UserProfileForm)
        .props("modelValue");
      expect(centerDraft).toMatchObject({
        name: "New profile",
        repositoryRevision: revision,
      });
      expect(centerDraft.portraitEntryId).toBe(entryId);
    } finally {
      wrapper.unmount();
    }
  }
);
