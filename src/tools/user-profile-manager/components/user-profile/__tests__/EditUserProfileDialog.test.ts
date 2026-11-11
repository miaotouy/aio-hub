// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import EditUserProfileDialog from "../EditUserProfileDialog.vue";
import {
  createDefaultUserProfileConfig,
  type UserProfile,
} from "../../../../../shared/user-profiles/types";
const profile = (repositoryRevision = 1): UserProfile => ({
  ...createDefaultUserProfileConfig(),
  id: "persona",
  name: "Persona",
  content: "saved",
  createdAt: "2026-11-07",
  repositoryRevision,
});
describe("profile editor acceptance boundary", () => {
  it("preserves an open draft and its revision across notifications, then takes a fresh snapshot when reopened", async () => {
    const wrapper = mount(EditUserProfileDialog, {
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
    const form = wrapper.findComponent({ name: "UserProfileForm" });
    form.vm.$emit("update:modelValue", {
      ...form.props("modelValue"),
      content: "unsaved draft",
    });
    await nextTick();
    await wrapper.setProps({
      profile: { ...profile(8), content: "external change" },
    });
    await wrapper.findAll("button")[1].trigger("click");
    expect(wrapper.emitted("save")?.[0][0]).toMatchObject({
      content: "unsaved draft",
      repositoryRevision: 1,
    });
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    expect(form.props("modelValue")).toMatchObject({
      content: "external change",
      repositoryRevision: 8,
    });
    wrapper.unmount();
  });
});
