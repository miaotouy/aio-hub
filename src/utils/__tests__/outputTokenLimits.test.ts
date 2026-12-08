import { computed, reactive, ref } from "vue";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getProfileById: vi.fn() }));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => mocks,
}));
vi.mock("@/components/common/LlmModelSelector.vue", () => ({ default: {} }));

import { getModelOutputTokenInputMax } from "../outputTokenLimits";
import {
  DEFAULT_MEDIA_GENERATOR_SETTINGS,
  mediaGeneratorSettingsConfig,
} from "@/tools/media-generator/config";

describe("output budget editors", () => {
  it("uses 128K for missing models and smaller materialized output metadata", () => {
    mocks.getProfileById.mockReturnValue({
      models: [{ id: "local:model", tokenLimits: { output: 8192 } }],
    });
    expect(getModelOutputTokenInputMax()).toBe(131072);
    expect(getModelOutputTokenInputMax("profile:missing")).toBe(131072);
    expect(getModelOutputTokenInputMax("profile:local:model")).toBe(8192);
  });

  it.each([
    ["optMaxTokens", "promptOptimization"],
    ["topicMaxTokens", "topicNaming"],
  ] as const)(
    "updates %s when the model or its metadata changes",
    (id, section) => {
      const output = ref(8192);
      mocks.getProfileById.mockImplementation(() => ({
        models: [
          { id: "small", tokenLimits: { output: output.value } },
          { id: "large", tokenLimits: { output: 524288 } },
        ],
      }));
      const settings = reactive(
        structuredClone(DEFAULT_MEDIA_GENERATOR_SETTINGS)
      );
      settings[section].modelCombo = "profile:small";
      const item = mediaGeneratorSettingsConfig
        .flatMap((group) => group.items)
        .find((entry) => entry.id === id)!;
      if (typeof item.props !== "function")
        throw new Error("Expected dynamic output budget props");
      const props = item.props;
      const max = computed(() => props(settings).max);
      expect(max.value).toBe(8192);
      output.value = 32768;
      expect(max.value).toBe(32768);
      settings[section].modelCombo = "profile:large";
      expect(max.value).toBe(131072);
    }
  );
});
