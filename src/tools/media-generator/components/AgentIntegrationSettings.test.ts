// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import ElementPlus, { ElOption, ElSelect } from "element-plus";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import AgentIntegrationSettings from "./AgentIntegrationSettings.vue";

vi.mock("@/composables/useSettingsNavigator", () => ({
  useSettingsNavigator: () => ({ navigateToChannels: vi.fn() }),
}));
vi.mock("@/composables/useModelMetadata", () => ({
  useModelMetadata: () => ({ getModelIcon: () => "" }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    enabledProfiles: {
      value: [
        {
          id: "first",
          name: "First",
          type: "openai",
          models: [
            { id: "a", name: "A", capabilities: { musicGeneration: true } },
            { id: "b", name: "B", capabilities: { musicGeneration: true } },
            {
              id: "image",
              name: "Image",
              capabilities: { imageGeneration: true },
            },
          ],
        },
        {
          id: "second",
          name: "Second",
          type: "openai",
          models: [
            { id: "a", name: "A", capabilities: { musicGeneration: true } },
          ],
        },
      ],
    },
  }),
}));
vi.mock("@/composables/useBackendToolSettings", async () => {
  const { ref } = await import("vue");
  return {
    useBackendToolSettings: () => ({
      config: ref({ settings: { music: ["first:a", "first:b"] } }),
      ready: ref(true),
      error: ref(""),
      hasPendingSave: ref(false),
      saving: ref(false),
      loading: ref(false),
      initialize: vi.fn(),
      save: vi.fn().mockResolvedValue(true),
    }),
  };
});
vi.mock("@/services/tool-catalog", () => ({
  toolCatalog: { refresh: vi.fn().mockResolvedValue(undefined) },
}));

let wrapper: VueWrapper | undefined;
afterEach(() => wrapper?.unmount());
function openSettings() {
  wrapper = mount(AgentIntegrationSettings, {
    props: {
      legacyConfig: {
        visibilityMode: "blacklist",
        blacklistModelIds: [],
        whitelistModelIds: [],
        fastModelIds: [],
        profilePriority: [],
        modelParamNotes: {},
      },
    },
    global: { plugins: [ElementPlus], stubs: { DynamicIcon: true } },
  });
  return wrapper.findAll(".binding-list")[3]!;
}
function options(selector: VueWrapper) {
  return selector
    .findAllComponents(ElOption)
    .map((item) => item.props("value"));
}

describe("Agent media model choices", () => {
  it("offers unbound channel/model pairs and retains each row's current choice", () => {
    const music = openSettings();
    const selectors = music.findAllComponents(LlmModelSelector);
    expect(options(selectors[0]!)).toEqual(["first:a", "second:a"]);
    expect(options(selectors[1]!)).toEqual(["first:b", "second:a"]);
    expect(options(selectors[2]!)).toEqual(["second:a"]);
  });

  it("updates available choices after adding and removing a binding", async () => {
    const music = openSettings();
    const add = music.findAllComponents(LlmModelSelector).at(-1)!;
    add.findComponent(ElSelect).vm.$emit("update:modelValue", "second:a");
    await flushPromises();
    expect(options(add)).toEqual([]);
    expect(add.findComponent(ElSelect).props("disabled")).toBe(true);
    expect(add.find(".el-link").exists()).toBe(false);

    await music
      .findAll(".model-field")[0]!
      .get("button:last-child")
      .trigger("click");
    await flushPromises();
    expect(options(add)).toEqual(["first:a"]);
    expect(add.findComponent(ElSelect).props("disabled")).toBe(false);
  });
});
