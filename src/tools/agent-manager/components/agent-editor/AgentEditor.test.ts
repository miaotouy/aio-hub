// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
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
vi.mock("./sections/PromptSection.vue", () => ({
  __esModule: true,
  default: {
    setup() {
      return { form: inject<any>("agent-edit-form") };
    },
    template:
      '<div><input v-model="form.name" aria-label="草稿" /><div data-setting-id="greetings" /></div>',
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
    props: { mode: "create", modelValue: { name: "draft" }, initialLocation },
    global: {
      stubs: {
        ElAutocomplete: autocomplete,
        ElForm: { template: "<form><slot /></form>" },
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
  await wrapper.get('[data-workspace-id="scene"]').trigger("click");
  await flushPromises();
  await wrapper.get('[data-workspace-id="character"]').trigger("click");
  await flushPromises();
  expect(
    wrapper
      .get('[data-section-id="character.prompts"]')
      .attributes("aria-current")
  ).toBe("page");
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
  expect(
    wrapper
      .get('[data-section-id="character.prompts"]')
      .attributes("aria-current")
  ).toBe("page");
  wrapper.unmount();
});
