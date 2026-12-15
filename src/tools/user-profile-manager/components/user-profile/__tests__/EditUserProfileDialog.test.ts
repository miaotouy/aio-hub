// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { nextTick } from "vue";
import EditUserProfileDialog from "../EditUserProfileDialog.vue";
import {
  createDefaultUserProfileConfig,
  type UserProfile,
} from "../../../../../shared/user-profiles/types";
const store = vi.hoisted(() => ({
  saveProfileDraft: vi.fn(),
  refreshProfileFromFile: vi.fn(),
}));
const client = vi.hoisted(() => ({ get: vi.fn(), previewFile: vi.fn() }));
vi.mock("@/services/backend-user-profiles-client", () => ({
  backendUserProfilesClient: client,
}));
vi.mock("../../../stores/userProfileStore", () => ({
  useUserProfileStore: () => store,
}));
const profile = (repositoryRevision = 1): UserProfile => ({
  ...createDefaultUserProfileConfig(),
  id: "persona",
  name: "Persona",
  content: "saved",
  createdAt: "2026-11-07",
  repositoryRevision,
});
function openEditor() {
  return mount(EditUserProfileDialog, {
    props: { visible: true, profile: profile() },
    global: {
      stubs: {
        BaseDialog: {
          template: '<div><slot name="content"/><slot name="footer"/></div>',
        },
        UserProfileForm: {
          name: "UserProfileForm",
          props: ["modelValue"],
          emits: ["update:modelValue"],
          template: "<div />",
        },
        ElButton: { template: "<button><slot /></button>" },
      },
    },
  });
}
describe("profile editor acceptance boundary", () => {
  it("preserves an open draft and its revision across notifications, then takes a fresh snapshot when reopened", async () => {
    const wrapper = openEditor();
    const form = wrapper.findComponent({ name: "UserProfileForm" });
    form.vm.$emit("update:modelValue", {
      ...form.props("modelValue"),
      content: "unsaved draft",
    });
    await nextTick();
    await wrapper.setProps({
      profile: { ...profile(8), content: "external change" },
    });
    let finish!: () => void;
    store.saveProfileDraft.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      })
    );
    await wrapper.findAll("button")[1].trigger("click");
    await flushPromises();
    expect(store.saveProfileDraft.mock.calls[0][0]).toMatchObject({
      content: "unsaved draft",
      repositoryRevision: 1,
    });
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    finish();
    await flushPromises();
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    expect(
      wrapper.getComponent({ name: "UserProfileForm" }).props("modelValue")
    ).toMatchObject({
      content: "external change",
      repositoryRevision: 8,
    });
    wrapper.unmount();
  });
  it("merges independent edits and preserves the later usage time", async () => {
    const wrapper = openEditor();
    const form = wrapper.getComponent({ name: "UserProfileForm" });
    form.vm.$emit("update:modelValue", {
      ...form.props("modelValue"),
      content: "my new text",
    });
    store.saveProfileDraft
      .mockRejectedValueOnce({ code: "USER_PROFILE_REVISION_CONFLICT" })
      .mockResolvedValueOnce(undefined);
    client.get.mockResolvedValueOnce({
      ...profile(4),
      icon: "🌙",
      lastUsedAt: "2026-12-15",
    });
    await wrapper.findAll("button")[1].trigger("click");
    await flushPromises();
    expect(store.saveProfileDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: "my new text",
        icon: "🌙",
        lastUsedAt: "2026-12-15",
        repositoryRevision: 4,
      })
    );
    expect(wrapper.emitted("update:visible")).toEqual([[false]]);
    wrapper.unmount();
  });
  it("holds a conflicting file for review and keeps only the user's divergent fields", async () => {
    const wrapper = openEditor();
    const form = wrapper.getComponent({ name: "UserProfileForm" });
    form.vm.$emit("update:modelValue", {
      ...form.props("modelValue"),
      content: "mine",
    });
    const latest = { ...profile(), content: "theirs", icon: "🌙" };
    store.saveProfileDraft
      .mockRejectedValueOnce({ code: "USER_PROFILE_EXTERNAL_CHANGED" })
      .mockResolvedValueOnce(undefined);
    client.previewFile.mockResolvedValueOnce({
      document: latest,
      fileHash: "reviewed",
    });
    store.refreshProfileFromFile.mockResolvedValueOnce({
      ...latest,
      repositoryRevision: 2,
    });
    await wrapper.findAll("button")[1].trigger("click");
    await flushPromises();
    const bar = wrapper.getComponent({ name: "EditorConflictBar" });
    expect(bar.props("conflict").differences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "content",
          mine: "mine",
          latest: "theirs",
          conflict: true,
        }),
      ])
    );
    expect(store.refreshProfileFromFile).not.toHaveBeenCalled();
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    bar.vm.$emit("keep");
    await flushPromises();
    expect(store.refreshProfileFromFile).toHaveBeenCalledWith(
      latest,
      "reviewed"
    );
    expect(store.saveProfileDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: "mine",
        icon: "🌙",
        repositoryRevision: 2,
      })
    );
    expect(wrapper.emitted("update:visible")).toEqual([[false]]);
    wrapper.unmount();
  });
});
