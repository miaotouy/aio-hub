import { agentEditorNavigationKey } from "../../agent-editor/navigation";
import { flushPromises, mount } from "@vue/test-utils";
import { reactive, ref, type ComponentPublicInstance } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmParameters } from "@/shared/chat/llm";

// 保护跨页参数保留、旧配置启用状态与模型能力契约，避免只检查文案或组件实现。
const mocks = vi.hoisted(() => ({
  profiles: [] as any[],
  sidebarState: {} as Record<string, any>,
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    enabledProfiles: { value: mocks.profiles },
    getSupportedParameters: (provider: string) => ({
      temperature: true,
      maxTokens: true,
      maxCompletionTokens: true,
      seed: true,
      stop: true,
      topP: true,
      thinkingConfig: provider === "gemini",
      safetySettings: provider === "gemini",
    }),
  }),
}));
vi.mock("@/tools/vcp-connector/stores/vcpConnectorStore", () => ({
  useVcpStore: () => ({ config: { wsUrl: "" } }),
}));
vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => mocks.sidebarState,
}));
vi.mock("@/llm-apis/request-builder", () => ({
  getModelFamily: (id: string) =>
    id.toLowerCase().includes("gemini") ? "gemini" : "openai",
}));

vi.mock("../ContextStatsCard.vue", () => ({
  default: { template: "<div />" },
}));

vi.mock("@/components/common/RichCodeEditor.vue", () => ({
  default: { template: "<div />" },
}));

const ModelParametersEditor = (await import("../ModelParametersEditor.vue"))
  .default;
const ModelConfigSection = (
  await import("../../agent-editor/sections/ModelConfigSection.vue")
).default;
const ConfigSection = (
  await import("@/tools/llm-chat/components/common/ConfigSection.vue")
).default;
const ParameterItem = (await import("../ParameterItem.vue")).default;
const CompressionPanel = (await import("../ContextCompressionConfigPanel.vue"))
  .default;
const wrappers: ReturnType<typeof mount>[] = [];
const stubs = {
  LlmModelSelector: true,
  ParameterItem: {
    name: "ParameterItem",
    props: ["config", "modelValue", "enabled", "overrides"],
    emits: ["update:modelValue", "update:enabled"],
    template: `<div><input :data-parameter="config.key" :value="modelValue" @input="$emit('update:modelValue', Number($event.target.value))" /></div>`,
  },
  ContextCompressionConfigPanel: {
    name: "ContextCompressionConfigPanel",
    props: ["modelValue", "inputBudget"],
    emits: ["update:modelValue"],
    template: "<div />",
  },
  PostProcessingPanel: true,
  SafetySettingsPanel: true,
  CustomParamsPanel: true,
  ContextStatsCard: true,
  "el-form-item": { template: "<div><slot /></div>" },
  "el-tag": { template: "<span><slot /></span>" },
  "el-switch": true,
  "el-radio-group": {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template: "<div><slot /></div>",
  },
  "el-radio-button": true,
  "el-slider": true,
  "el-select": true,
  "el-input-number": true,
  "el-option": true,
  "i-ep-arrow-down": true,
};

function form(parameters: LlmParameters) {
  return reactive({
    profileId: "profile",
    modelId: "budget-model",
    modelCombo: "profile:budget-model",
    parameters,
  });
}
function section(
  draft: ReturnType<typeof form>,
  page: "model.generation" | "model.context" = "model.generation"
) {
  const wrapper = mount(ModelConfigSection, {
    props: { page },
    global: {
      provide: {
        "agent-edit-form": draft,
        [agentEditorNavigationKey as symbol]: { navigateTo: vi.fn() },
      },
      stubs,
    },
  });
  wrappers.push(wrapper);
  return wrapper;
}

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
});
beforeEach(() => {
  mocks.profiles = [
    {
      id: "profile",
      type: "openai",
      models: [
        {
          id: "budget-model",
          capabilities: { thinking: true, thinkingConfigType: "budget" },
          tokenLimits: { output: 32768, contextLength: 128000 },
        },
        {
          id: "effort-model",
          capabilities: {
            thinking: true,
            thinkingConfigType: "effort",
            reasoningEffortOptions: ["low", "high"],
          },
        },
        {
          id: "gemini-model",
          capabilities: { thinking: true, thinkingConfigType: "budget" },
        },
      ],
    },
  ];
  mocks.sidebarState.basicParamsExpanded = ref(false);
  mocks.sidebarState.contextManagementExpanded = ref(false);
});

describe("shared agent parameter editing", () => {
  it.each([65536, "123456"])(
    "stores preset or typed context limit %s as a numeric budget",
    async (value) => {
      const wrapper = mount(ModelParametersEditor, {
        props: {
          modelValue: {
            contextManagement: {
              enabled: true,
              maxContextTokens: 524288,
              retainedCharacters: undefined,
            },
          },
          groups: ["contextManagement", "contextCompression"],
          presentation: "settings",
        },
        global: { stubs },
      });
      wrappers.push(wrapper);
      wrapper
        .getComponent<ComponentPublicInstance>(
          '[aria-label="自定义上下文 Token 上限"]'
        )
        .vm.$emit("update:modelValue", value);
      await flushPromises();
      const updated = wrapper.emitted(
        "update:modelValue"
      )![0][0] as LlmParameters;
      expect(updated.contextManagement?.maxContextTokens).toBe(Number(value));
      expect(wrapper.getComponent(CompressionPanel).props("inputBudget")).toBe(
        Number(value)
      );
    }
  );

  it("follows model settings and preserves a custom ceiling when models change", async () => {
    const wrapper = mount(ModelParametersEditor, {
      props: {
        modelValue: {
          contextManagement: {
            enabled: false,
            maxContextTokens: 0,
            retainedCharacters: undefined,
          },
        },
        tokenLimits: { contextLength: 128000 },
        groups: ["contextManagement", "contextCompression"],
        presentation: "settings",
      },
      global: { stubs },
    });
    wrappers.push(wrapper);
    const budget = () =>
      wrapper.getComponent(CompressionPanel).props("inputBudget");
    expect(budget()).toBe(128000);
    const mode = wrapper.getComponent<ComponentPublicInstance>(
      '[aria-label="上下文上限方式"]'
    );
    mode.vm.$emit("update:modelValue", "custom");
    await flushPromises();
    const updates = () => {
      const emitted = wrapper.emitted("update:modelValue")!;
      return emitted[emitted.length - 1][0] as LlmParameters;
    };
    expect(updates().contextManagement).toEqual({
      enabled: false,
      maxContextTokens: 128000,
    });
    await wrapper.setProps({ tokenLimits: { contextLength: 64000 } });
    expect(budget()).toBe(64000);
    expect(updates().contextManagement?.maxContextTokens).toBe(128000);
    await wrapper.setProps({ tokenLimits: { contextLength: 256000 } });
    expect(budget()).toBe(128000);
    mode.vm.$emit("update:modelValue", "model");
    await flushPromises();
    expect(updates().contextManagement?.maxContextTokens).toBe(0);
    expect(budget()).toBe(256000);
    await wrapper.setProps({ tokenLimits: undefined });
    expect(budget()).toBe(32000);
  });

  it("retains values, enabled keys and hidden configuration across both pages", async () => {
    const draft = form({
      temperature: 0.4,
      maxTokens: 8192,
      enabledParameters: ["temperature", "maxTokens"],
      custom: { enabled: true, params: { nested: { value: 7 } } },
      contextPostProcessing: {
        rules: [{ type: "post:merge-system-to-head", enabled: true }],
      },
    });
    const wrapper = section(draft);
    await wrapper.get("[data-parameter=temperature]").setValue("0.9");
    await wrapper.setProps({ page: "model.context" });
    const compression = wrapper.getComponent(CompressionPanel);
    compression.vm.$emit("update:modelValue", {
      ...compression.props("modelValue"),
      enabled: true,
      summaryPrompt: "custom summary",
      summaryModel: { profileId: "profile", modelId: "effort-model" },
    });
    await flushPromises();
    await wrapper.setProps({ page: "model.generation" });
    expect(draft.parameters).toMatchObject({
      temperature: 0.9,
      enabledParameters: ["temperature", "maxTokens"],
      custom: { params: { nested: { value: 7 } } },
      contextCompression: {
        enabled: true,
        summaryPrompt: "custom summary",
        summaryModel: { modelId: "effort-model" },
      },
      contextPostProcessing: {
        rules: [{ type: "post:merge-system-to-head", enabled: true }],
      },
    });
  });

  it("infers enabled keys for legacy parameters and applies budget linkage only to the draft", async () => {
    const original = {
      temperature: 0.4,
      maxTokens: 8192,
      thinkingEnabled: true,
      thinkingBudget: 4096,
    };
    const draft = form(JSON.parse(JSON.stringify(original)));
    const wrapper = section(draft);
    expect(
      wrapper
        .findAllComponents(ParameterItem)
        .find((item) => item.props("config").key === "temperature")!
        .props("enabled")
    ).toBe(true);
    await wrapper.get("[data-parameter=thinkingBudget]").setValue("8192");
    await flushPromises();
    expect(draft.parameters.maxTokens).toBe(12288);
    expect(draft.parameters.enabledParameters).toContain("temperature");
    expect(original.maxTokens).toBe(8192);
    draft.modelId = "effort-model";
    await flushPromises();
    const controls = wrapper
      .findAllComponents(ParameterItem)
      .map((item) => item.props("config").key);
    expect(controls).toContain("reasoningEffort");
    expect(controls).not.toContain("thinkingBudget");
    expect(draft.parameters.thinkingBudget).toBe(8192);
  });

  it("keeps a reduced output limit while shrinking the thinking budget", async () => {
    const draft = form({
      maxTokens: 12288,
      thinkingEnabled: true,
      thinkingBudget: 8192,
    });
    const wrapper = section(draft);

    await wrapper.get("[data-parameter=maxTokens]").setValue("8192");
    await flushPromises();

    expect(draft.parameters.maxTokens).toBe(8192);
    expect(draft.parameters.thinkingBudget).toBe(7168);
  });

  it("distinguishes an explicit off from model defaults in a single sidebar edit", async () => {
    const sidebar = mount(ModelParametersEditor, {
      props: {
        modelValue: { enabledParameters: ["seed"], seed: 17 },
        capabilities: { thinking: true, thinkingConfigType: "switch" },
      },
      global: { stubs: { ...stubs, ParameterItem: false } },
    });
    wrappers.push(sidebar);
    const mode = sidebar.getComponent<ComponentPublicInstance>(
      '[data-setting-id="parameters.thinkingEnabled"] [aria-label]'
    );
    mode.vm.$emit("update:modelValue", false);
    await flushPromises();
    expect(sidebar.emitted("update:modelValue")).toHaveLength(1);
    expect(sidebar.emitted("update:modelValue")?.[0][0]).toMatchObject({
      thinkingEnabled: false,
      enabledParameters: ["seed", "thinkingEnabled"],
    });
    mode.vm.$emit("update:modelValue", "default");
    expect(sidebar.emitted("update:modelValue")?.[1][0]).toMatchObject({
      enabledParameters: ["seed"],
    });
  });

  it("opens each full settings page without changing the sidebar fold choice", async () => {
    const sidebar = mount(ModelParametersEditor, {
      props: { modelValue: {} },
      global: { stubs },
    });
    wrappers.push(sidebar);
    const [generation, context] = sidebar.findAll(".section-action");
    await generation.trigger("click");
    await context.trigger("click");
    expect(sidebar.emitted("open-settings")).toEqual([
      [{ sectionId: "model.generation" }],
      [{ sectionId: "model.context" }],
    ]);
    expect(mocks.sidebarState.basicParamsExpanded.value).toBe(false);
    expect(mocks.sidebarState.contextManagementExpanded.value).toBe(false);
    await sidebar.get(".config-section-header").trigger("click");
    expect(mocks.sidebarState.basicParamsExpanded.value).toBe(true);
  });

  it("keeps settings expansion independent and reveals a collapsed parameter group", async () => {
    const wrapper = section(form({ temperature: 0.4, maxTokens: 8192 }));
    const editor = wrapper.getComponent(ModelParametersEditor);
    const basic = wrapper
      .findAllComponents(ConfigSection)
      .find(
        (item) => item.attributes("data-setting-id") === "parameters.basic"
      )!;
    expect(basic.props("expanded")).toBe(true);
    await basic.get(".config-section-header").trigger("click");
    expect(basic.props("expanded")).toBe(false);
    await editor.vm.revealSetting("parameters.temperature");
    expect(basic.props("expanded")).toBe(true);
    expect(mocks.sidebarState.basicParamsExpanded.value).toBe(false);
  });

  it("keeps advanced sampling in settings and preserves it when editing the sidebar thinking budget", async () => {
    const draft = form({
      temperature: 0.4,
      maxTokens: 8192,
      thinkingEnabled: true,
      seed: 17,
      stop: ["END"],
      maxCompletionTokens: 16384,
    });
    draft.modelId = "gemini-model";
    const settings = section(draft);
    const settingsEditor = settings.getComponent(ModelParametersEditor);
    expect(settingsEditor.props("providerType")).toBe("gemini");
    expect(settingsEditor.props("modelId")).toBe("gemini-model");
    const sidebar = mount(ModelParametersEditor, {
      props: {
        ...settingsEditor.props(),
        presentation: "sidebar",
      },
      global: { stubs },
    });
    wrappers.push(sidebar);
    const controls = (wrapper: ReturnType<typeof mount>) =>
      wrapper
        .findAllComponents(ParameterItem)
        .map((item) => item.props("config").key);
    expect(controls(settings)).toEqual(
      expect.arrayContaining([
        "seed",
        "stop",
        "includeThoughts",
        "thinkingBudget",
      ])
    );
    expect(new Set(controls(sidebar))).toEqual(
      new Set([
        "maxCompletionTokens",
        "temperature",
        "topP",
        "thinkingEnabled",
        "thinkingBudget",
      ])
    );
    await sidebar.get("[data-parameter=thinkingBudget]").setValue("16384");
    expect(sidebar.emitted("update:modelValue")?.at(-1)?.[0]).toMatchObject({
      seed: 17,
      stop: ["END"],
      enabledParameters: expect.arrayContaining(["seed", "stop"]),
      maxCompletionTokens: 20480,
      maxTokens: 8192,
    });
    expect(
      settings.find('[data-setting-id="parameters.safetySettings"]').exists()
    ).toBe(true);
  });
});

it("follows the thinking capability switch while retaining saved effort parameters", async () => {
  const parameters = { reasoningEffort: "high" };
  const capabilities = {
    thinking: false,
    thinkingConfigType: "effort" as const,
    reasoningEffortOptions: ["low", "high"],
  };
  const wrapper = mount(ModelParametersEditor, {
    props: { modelValue: parameters, capabilities },
    global: { stubs },
  });
  wrappers.push(wrapper);
  const effortControl = () =>
    wrapper
      .findAllComponents(ParameterItem)
      .find((item) => item.props("config").key === "reasoningEffort");
  expect(effortControl()).toBeUndefined();
  await wrapper.setProps({ capabilities: { ...capabilities, thinking: true } });
  expect(effortControl()?.props("modelValue")).toBe("high");
  expect(parameters.reasoningEffort).toBe("high");
});

it("caps both budget controls at 128K and follows smaller model output limits", async () => {
  const wrapper = mount(ModelParametersEditor, {
    props: {
      modelValue: { maxTokens: 262144, maxCompletionTokens: 262144 },
      providerType: "openai",
      modelId: "custom-model",
      tokenLimits: { output: 524288 },
      presentation: "settings",
    },
    global: { stubs },
  });
  wrappers.push(wrapper);
  const output = wrapper
    .findAllComponents(ParameterItem)
    .find((item) => item.props("config").key === "maxTokens")!;
  expect(output.props("modelValue")).toBe(131072);
  const completion = wrapper
    .findAllComponents(ParameterItem)
    .find((item) => item.props("config").key === "maxCompletionTokens")!;
  expect(completion.props("modelValue")).toBe(131072);
  expect(completion.props("overrides")?.max).toBe(131072);
  expect(output.props("config").suggestions).toContainEqual({
    label: "128K",
    value: 131072,
  });
  await wrapper.setProps({ tokenLimits: { output: 65536 } });
  await flushPromises();
  const updates = wrapper.emitted("update:modelValue") || [];
  expect(updates[updates.length - 1]?.[0]).toMatchObject({
    maxTokens: 65536,
    maxCompletionTokens: 65536,
  });
});

it("hides unsupported sampling while retaining the saved value for a later model", async () => {
  const wrapper = mount(ModelParametersEditor, {
    props: {
      modelValue: { temperature: 0.3, maxTokens: 65536 },
      providerType: "openai",
      modelId: "custom-model",
      supportedFeatures: { parameters: ["max_tokens"] },
      presentation: "settings",
    },
    global: { stubs },
  });
  wrappers.push(wrapper);
  expect(wrapper.find("[data-parameter=temperature]").exists()).toBe(false);
  await wrapper.setProps({
    supportedFeatures: { parameters: ["temperature", "max_tokens"] },
  });
  expect(
    wrapper.get<HTMLInputElement>("[data-parameter=temperature]").element.value
  ).toBe("0.3");
});

// Protect the shared Agent/session parameter contract, including independent time-window selection.
describe("cache optimization settings", () => {
  it("reveals the cache configuration from settings search", async () => {
    const settings = section(form({}), "model.context");
    const cache = settings.get(
      '[data-setting-id="parameters.contextCacheOptimization"] .config-section-header'
    );
    await cache.trigger("click");
    expect(cache.attributes("aria-expanded")).toBe("false");
    await settings
      .getComponent(ModelParametersEditor)
      .vm.revealSetting("parameters.contextCacheOptimization");
    expect(cache.attributes("aria-expanded")).toBe("true");
  });

  it("persists independent time windows and the opt-in flag across parameter pages", async () => {
    const draft = form({ temperature: 0.4 });
    const wrapper = section(draft, "model.context");
    const window = wrapper.getComponent<ComponentPublicInstance>(
      '[aria-label="预设时间宏窗口"]'
    );
    window.vm.$emit("update:modelValue", 30);
    await flushPromises();
    expect(draft.parameters.contextCacheOptimization).toEqual({
      timeWindowMinutes: 30,
    });
    const toggle = wrapper.getComponent<ComponentPublicInstance>(
      '[aria-label="自动上下文动静分离"]'
    );
    toggle.vm.$emit("update:modelValue", true);
    await flushPromises();
    await wrapper.setProps({ page: "model.generation" });
    await wrapper.setProps({ page: "model.context" });
    expect(draft.parameters.contextCacheOptimization).toEqual({
      enabled: true,
      timeWindowMinutes: 30,
    });
    expect(draft.parameters.temperature).toBe(0.4);
  });
});
