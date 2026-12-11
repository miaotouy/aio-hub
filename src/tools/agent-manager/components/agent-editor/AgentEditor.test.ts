// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { ElSegmented } from "element-plus";
import { inject, ref } from "vue";
import { beforeEach, expect, it, vi } from "vitest";
import AgentEditor from "./AgentEditor.vue";

vi.mock("@vueuse/core", async (original) => ({
  ...(await original<object>()),
  useElementSize: () => ({ width: ref(1100), height: ref(700) }),
}));
vi.mock("../../composables/useAgentModelContext", () => ({
  useAgentModelContext: () => ({
    currentModel: ref(null),
    currentProviderType: ref(null),
  }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ getSupportedParameters: () => ({}) }),
}));
vi.mock("@/tools/llm-chat/stores/userProfileStore", () => ({
  useUserProfileStore: () => ({ getEffectiveProfile: () => null }),
}));
vi.mock("@/presentation/tools", () => ({
  toolPresentationRegistry: { getAgentConfigSections: () => [] },
}));
vi.mock("./sections/BasicInfoSection.vue", () => ({
  __esModule: true,
  default: { template: '<div data-setting-id="name" />' },
}));
vi.mock("./sections/UserProfileSection.vue", () => ({
  __esModule: true,
  default: { template: "<div />" },
}));
vi.mock("../assets/AgentAssetsDialog.vue", () => ({
  __esModule: true,
  default: { template: "<div />" },
}));
vi.mock(
  "@/tools/user-profile-manager/components/user-profile/EditUserProfileDialog.vue",
  () => ({
    __esModule: true,
    default: { template: "<div />" },
  })
);
vi.mock(
  "@/tools/st-worldbook-manager/components/WorldbookManagerDialog.vue",
  () => ({
    __esModule: true,
    default: { template: "<div />" },
  })
);
vi.mock("@/tools/tool-calling/components/ApprovalSettingsDialog.vue", () => ({
  __esModule: true,
  default: { template: "<div />" },
}));
vi.mock("./sections/SessionVariableSection.vue", () => ({
  __esModule: true,
  default: { template: "<div />" },
}));
vi.mock("../assets/AgentPresetEditor.vue", () => ({
  __esModule: true,
  default: { template: "<div />" },
}));
vi.mock("../assets/AgentGreetingEditor.vue", () => ({
  __esModule: true,
  default: {
    setup() {
      return { form: inject<any>("agent-edit-form") };
    },
    template: '<input v-model="form.name" aria-label="草稿" />',
  },
}));
const scroll = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  HTMLElement.prototype.scrollIntoView = scroll;
});
const autocomplete = {
  props: ["fetchSuggestions"],
  emits: ["select"],
  template: "<div />",
};
function mountEditor(initialLocation?: {
  sectionId: "character.prompts";
  settingId: string;
}) {
  return mount(AgentEditor, {
    attachTo: document.body,
    props: { mode: "create", modelValue: { name: "draft" }, initialLocation },
    global: {
      components: { ElSegmented },
      stubs: {
        ElAutocomplete: autocomplete,
        ElForm: { template: "<form><slot /></form>" },
        ElFormItem: { template: "<div><slot /></div>" },
        ElInputNumber: true,
        ElSelect: true,
        ElOption: true,
        EditUserProfileDialog: true,
        WorldbookManagerDialog: true,
      },
    },
  });
}
it("waits for an initial async destination, highlights it, and preserves edits and workspace position", async () => {
  const wrapper = mountEditor({
    sectionId: "character.prompts",
    settingId: "greetings",
  });
  await flushPromises();
  await vi.waitFor(() =>
    expect(wrapper.find('[data-setting-id="greetings"]').exists()).toBe(true)
  );
  await flushPromises();
  expect(wrapper.get('[data-setting-id="greetings"]').classes()).toContain(
    "setting-highlight"
  );
  expect(scroll).toHaveBeenCalled();
  await wrapper
    .get<HTMLInputElement>('input[aria-label="草稿"]')
    .setValue("edited");
  const [presetsTab, greetingsTab] = wrapper.findAll(
    '[role="radiogroup"] input[type="radio"]'
  );
  await presetsTab.setValue(true);
  expect(wrapper.get('[data-setting-id="greetings"]').isVisible()).toBe(false);
  expect(wrapper.get('[data-setting-id="presetMessages"]').isVisible()).toBe(
    true
  );
  await greetingsTab.setValue(true);
  await wrapper.get('[data-workspace-id="scene"]').trigger("click");
  await flushPromises();
  await wrapper.get('[data-workspace-id="character"]').trigger("click");
  await flushPromises();
  expect(
    wrapper
      .get('[data-section-id="character.prompts"]')
      .attributes("aria-current")
  ).toBe("page");
  expect(wrapper.get('[data-setting-id="greetings"]').isVisible()).toBe(true);
  expect(
    wrapper.get<HTMLInputElement>('input[aria-label="草稿"]').element.value
  ).toBe("edited");
  wrapper.unmount();
});
it("searches greetings with its full path and navigates from the selected result", async () => {
  const wrapper = mountEditor();
  const search = wrapper.findComponent(autocomplete);
  let results: any[] = [];
  search.props("fetchSuggestions")("开局", (items: any[]) => {
    results = items;
  });
  expect(results[0]).toMatchObject({
    sectionId: "character.prompts",
    id: "greetings",
    value: "角色 / 提示词与开场 / 开局消息",
  });
  search.vm.$emit("select", results[0]);
  await flushPromises();
  await vi.waitFor(() =>
    expect(wrapper.find('[data-setting-id="greetings"]').classes()).toContain(
      "setting-highlight"
    )
  );
  expect(wrapper.get('[data-setting-id="greetings"]').isVisible()).toBe(true);
  expect(wrapper.get('[data-setting-id="presetMessages"]').isVisible()).toBe(
    false
  );
  expect(
    wrapper
      .get('[data-section-id="character.prompts"]')
      .attributes("aria-current")
  ).toBe("page");
  search.props("fetchSuggestions")("预设显示数量", (items: any[]) => {
    results = items;
  });
  expect(results[0]).toMatchObject({ id: "displayPresetCount" });
  search.vm.$emit("select", results[0]);
  await flushPromises();
  const count = wrapper.get('[data-setting-id="displayPresetCount"]');
  expect(count.classes()).toContain("setting-highlight");
  expect(count.isVisible()).toBe(true);
  wrapper.unmount();
});
