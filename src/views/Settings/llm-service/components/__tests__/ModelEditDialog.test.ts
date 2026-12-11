import { flushPromises, shallowMount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import BaseDialog from "@/components/common/BaseDialog.vue";
import ModelEditDialog from "../ModelEditDialog.vue";
import type { LlmModelInfo } from "@/types/llm-profiles";

vi.mock("@/composables/useThemeAppearance", () => ({
  useThemeAppearance: () => ({ appearanceSettings: ref({}) }),
}));
vi.mock("@/composables/useModelMetadata", async () => {
  const { materializeModelMetadata } =
    await import("@aiohub/model-metadata-core");
  const { DEFAULT_METADATA_RULES, getMatchedModelProperties } =
    await import("@/config/model-metadata");
  return {
    useModelMetadata: () => ({
      materializeModel: (
        model: LlmModelInfo,
        options?: Parameters<typeof materializeModelMetadata>[2]
      ) =>
        materializeModelMetadata(
          model,
          getMatchedModelProperties(
            DEFAULT_METADATA_RULES,
            model.id,
            model.provider
          ),
          options
        ),
    }),
  };
});
vi.mock("@/config/preset-icons", () => ({
  PRESET_ICONS: [{ name: "OpenAI", path: "/icons/openai.svg" }],
}));
vi.mock("@/components/common/RichCodeEditor.vue", () => ({ default: {} }));
vi.mock(
  "@/tools/agent-manager/components/parameters/PostProcessingPanel.vue",
  () => ({ default: {} })
);
vi.mock(
  "@/views/Settings/model-metadata/components/MediaGenParamsEditor.vue",
  () => ({ default: {} })
);

const wrappers: ReturnType<typeof shallowMount>[] = [];
afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
  document.body.innerHTML = "";
});

function mountDialog(
  model: LlmModelInfo = { id: "test-model", name: "Test Model" }
) {
  const wrapper = shallowMount(ModelEditDialog, {
    props: {
      visible: true,
      isEditing: true,
      model,
    },
    global: {
      plugins: [ElementPlus],
      components: { BaseDialog },
      stubs: {
        BaseDialog: false,
        ElInput: false,
        ElButton: false,
        ElSwitch: false,
        ElCollapse: false,
        ElCollapseItem: false,
        IconPresetSelector: false,
        teleport: true,
      },
      renderStubDefaultSlot: true,
    },
  });
  wrappers.push(wrapper);
  return wrapper;
}

function buttonWithText(wrapper: ReturnType<typeof mountDialog>, text: string) {
  const button = wrapper
    .findAll("button")
    .find((button) => button.text() === text);
  expect(button, `Expected button: ${text}`).toBeDefined();
  return button!;
}

describe("ModelEditDialog icon presets", () => {
  it("keeps the model draft open on a failed save and closes after durable acceptance", async () => {
    const wrapper = mountDialog();
    await wrapper
      .get('input[placeholder="例如: GPT-4o"]')
      .setValue("保留的模型草稿");
    let accept!: () => void;
    const saveModel = vi
      .fn()
      .mockRejectedValueOnce(new Error("保存冲突"))
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            accept = resolve;
          })
      );
    await wrapper.setProps({ saveModel });
    await buttonWithText(wrapper, "确定").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    expect(
      wrapper.get<HTMLInputElement>('input[placeholder="例如: GPT-4o"]').element
        .value
    ).toBe("保留的模型草稿");
    await buttonWithText(wrapper, "确定").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    accept();
    await flushPromises();
    expect(wrapper.emitted("update:visible")).toEqual([[false]]);
  });
  it("opens the picker and saves the chosen icon through the model form", async () => {
    const wrapper = mountDialog();
    await buttonWithText(wrapper, "选择预设").trigger("click");

    await wrapper
      .get('.preset-item[title="/icons/openai.svg"]')
      .trigger("click");
    expect(wrapper.find(".icon-preset-selector").exists()).toBe(false);
    expect(
      wrapper.get<HTMLInputElement>(
        'input[placeholder="可选，自定义图标路径或选择预设"]'
      ).element.value
    ).toBe("/icons/openai.svg");

    await buttonWithText(wrapper, "确定").trigger("click");
    expect(wrapper.emitted("save")?.[0]?.[0]).toMatchObject({
      id: "test-model",
      icon: "/icons/openai.svg",
    });
  });

  it("closes the picker along with the model editor", async () => {
    const wrapper = mountDialog();
    await buttonWithText(wrapper, "选择预设").trigger("click");
    expect(wrapper.find(".icon-preset-selector").exists()).toBe(true);

    await wrapper.setProps({ visible: false });
    expect(wrapper.find(".icon-preset-selector").exists()).toBe(false);
  });
});

// Protect progressive disclosure and the save contract for hidden, pre-existing settings.
describe("ModelEditDialog advanced settings", () => {
  it.each([
    { label: "missing", reasoningEffortOptions: undefined },
    { label: "empty", reasoningEffortOptions: [] as string[] },
    { label: "outdated", reasoningEffortOptions: ["low", "high"] },
  ])(
    "applies and saves Gemini effort options from metadata when the initial list is $label",
    async ({ reasoningEffortOptions }) => {
      const wrapper = mountDialog({
        id: "gemini-4-hydrogen",
        name: "Gemini 4 hydrogen",
        group: "",
        capabilities: {
          toolUse: false,
          thinking: false,
          thinkingConfigType: "none",
          reasoningEffortOptions,
        },
        defaultThinking: { reasoningEffort: "high" },
        customParameters: { customFlag: true },
      });
      await buttonWithText(wrapper, "应用预设").trigger("click", {
        shiftKey: true,
      });
      expect(wrapper.emitted("save")).toBeUndefined();
      await buttonWithText(wrapper, "确定").trigger("click");
      expect(wrapper.emitted("save")?.[0]?.[0]).toMatchObject({
        group: "Gemini 4",
        capabilities: {
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "medium", "high", "xhigh"],
          toolUse: true,
          vision: true,
        },
        defaultThinking: { reasoningEffort: "high" },
        customParameters: { customFlag: true },
      });
    }
  );

  it.each(["manual", "followSource"] as const)(
    "fills missing metadata on a regular click for a %s model and keeps configured fields",
    async (mode) => {
      const wrapper = mountDialog({
        id: "gemini-4-hydrogen",
        name: "Gemini 4 hydrogen",
        group: "自定义分组",
        capabilities: { toolUse: false },
        tokenLimits: { output: 4096 },
        metadataBinding: {
          mode,
          managedPaths: ["group", "capabilities.toolUse", "tokenLimits.output"],
        },
      });

      await buttonWithText(wrapper, "应用预设").trigger("click");
      await buttonWithText(wrapper, "确定").trigger("click");

      expect(wrapper.emitted("save")?.[0]?.[0]).toMatchObject({
        group: "自定义分组",
        capabilities: { toolUse: false, vision: true },
        tokenLimits: { output: 4096 },
        metadataBinding: { mode },
      });
    }
  );

  const model: LlmModelInfo = {
    id: "gemini-embedding-2",
    name: "Gemini Embedding 2",
    capabilities: { embedding: true },
    modelIdentity: {
      canonicalId: "google/gemini-embedding-2",
      revision: "2026-01",
      source: "provider",
    },
    routing: {
      supportedEndpointTypes: ["openai", "gemini"],
      bindings: {
        embedding: {
          adapterId: "openai-embeddings",
          endpoint: "/v1/embeddings",
          source: "manual",
        },
      },
    },
  };

  it("starts collapsed and resets expanded sections when reopened or switching models", async () => {
    const wrapper = mountDialog(model);
    const headers = () =>
      wrapper.findAll(".model-advanced-collapse [role=button][aria-expanded]");
    expect(headers()).toHaveLength(2);
    expect(
      headers().map((header) => header.attributes("aria-expanded"))
    ).toEqual(["false", "false"]);

    await headers()[0].trigger("keydown", { key: "Enter" });
    expect(headers()[0].attributes("aria-expanded")).toBe("true");
    await headers()[1].trigger("click");
    expect(headers()[1].attributes("aria-expanded")).toBe("true");

    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    expect(
      headers().map((header) => header.attributes("aria-expanded"))
    ).toEqual(["false", "false"]);

    await headers()[1].trigger("click");
    await wrapper.setProps({
      model: { id: "other-model", name: "Other Model" },
    });
    expect(headers()).toHaveLength(1);
    expect(headers()[0].attributes("aria-expanded")).toBe("false");
  });

  it("preserves identity, version, and route settings when saving with sections collapsed", async () => {
    const wrapper = mountDialog(model);
    await buttonWithText(wrapper, "确定").trigger("click");
    expect(wrapper.emitted("save")?.[0]?.[0]).toMatchObject({
      id: model.id,
      modelIdentity: model.modelIdentity,
      routing: model.routing,
    });
  });
});
