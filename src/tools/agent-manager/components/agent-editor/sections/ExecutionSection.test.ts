// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { reactive, ref } from "vue";
import ElementPlus, {
  ElCollapse,
  ElInputNumber,
  ElMessageBox,
  ElSelect,
  ElSlider,
} from "element-plus";
import { expect, it, vi } from "vitest";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  type ToolCallConfig,
} from "@/shared/agents/types";
import ToolApprovalModeSelect from "@/tools/tool-calling/components/ToolApprovalModeSelect.vue";
import { DEFAULT_DECISION_ARBITRATION_CONFIG } from "@/services/decision-arbiter/types";
vi.mock("@/tools/tool-calling/composables/useToolCalling", () => ({
  useToolCalling: () => ({ getDiscoveredMethods: () => [] }),
}));
vi.mock("@/services/tool-catalog", () => ({
  toolCatalog: {
    error: { value: "" },
    isReady: () => true,
    refresh: async () => {},
  },
}));
vi.mock("@/services/decision-arbiter/channelConfig", () => ({
  getDecisionChannelSettings: () => ({ engine: "jev" }),
  useDecisionChannelSettings: () => ref({ engine: "jev" }),
}));
vi.mock("@/presentation/tools", () => ({
  toolPresentationRegistry: { get: () => undefined },
}));
vi.mock("@/tools/llm-chat/components/common/ToolCallingHelpDialog.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/tools/tool-calling/components/ApprovalModelSettings.vue", () => ({
  default: { template: "<div />" },
}));
import ExecutionSection from "./ExecutionSection.vue";
import { agentEditorNavigationKey } from "../navigation";

it("keeps the inactive AI draft editable while cycling approval modes", async () => {
  const config: ToolCallConfig = {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    mode: "manual",
  };
  const form = reactive({
    toolCallConfig: { ...config, approveAll: false },
    presetMessages: [],
  });
  const wrapper = mount(ExecutionSection, {
    global: {
      plugins: [ElementPlus],
      provide: {
        "agent-edit-form": form,
        [agentEditorNavigationKey as symbol]: {
          activeSection: ref("abilities.tools"),
          navigateTo: vi.fn(),
        },
      },
      stubs: { ToolCallingItem: true, DecisionPlayground: true },
    },
  });
  const confirm = vi
    .spyOn(ElMessageBox, "confirm")
    .mockResolvedValue(
      "confirm" as Awaited<ReturnType<typeof ElMessageBox.confirm>>
    );
  try {
    wrapper.getComponent(ElCollapse).vm.$emit("update:modelValue", ["policy"]);
    const slider = wrapper.findAllComponents(ElSlider)[0];
    slider.vm.$emit("update:modelValue", 25);
    expect(form.toolCallConfig.decisionArbitration).toMatchObject({
      enabled: false,
      autoRiskThreshold: 0.25,
    });

    const choice = wrapper
      .getComponent(ToolApprovalModeSelect)
      .getComponent(ElSelect);
    choice.vm.$emit("change", "auto");
    expect(form.toolCallConfig).toMatchObject({
      mode: "auto",
      approveAll: false,
    });
    choice.vm.$emit("change", "skip");
    await flushPromises();
    expect(form.toolCallConfig.approveAll).toBe(true);
    slider.vm.$emit("update:modelValue", 31);
    choice.vm.$emit("change", "manual");
    expect(form.toolCallConfig).toMatchObject({
      mode: "manual",
      approveAll: false,
      decisionArbitration: { enabled: false, autoRiskThreshold: 0.31 },
    });
  } finally {
    confirm.mockRestore();
    wrapper.unmount();
  }
});

it("allows JS orchestration and merged search to be preconfigured with text delivery", async () => {
  const form = reactive({
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      formatMode: "text",
    },
  });
  const wrapper = mount(ExecutionSection, {
    global: {
      plugins: [ElementPlus],
      provide: {
        "agent-edit-form": form,
        [agentEditorNavigationKey as symbol]: {
          activeSection: ref("abilities.execution"),
          navigateTo: vi.fn(),
        },
      },
    },
  });
  try {
    await wrapper
      .get('[role="switch"][aria-label="工具编排"]')
      .trigger("click");
    await wrapper
      .get('[role="switch"][aria-label="合并搜索"]')
      .trigger("click");
    expect(form.toolCallConfig).toMatchObject({
      formatMode: "text",
      nativeOrchestration: true,
      semanticSearch: true,
    });
  } finally {
    wrapper.unmount();
  }
});

it("restores all risk thresholds while preserving the agent's mode and external approval choice", async () => {
  const form = reactive({
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      decisionArbitration: {
        ...DEFAULT_DECISION_ARBITRATION_CONFIG,
        enabled: true,
        mode: "aggressive" as const,
        autoApproveExternalSources: true,
        autoRiskThreshold: 0.12,
        denyRiskThreshold: 0.91,
        intentThreshold: 0.82,
        confidenceThreshold: 0.93,
        forceApprovalRiskThreshold: 0.08,
      },
    },
    presetMessages: [],
  });
  const wrapper = mount(ExecutionSection, {
    global: {
      plugins: [ElementPlus],
      provide: {
        "agent-edit-form": form,
        [agentEditorNavigationKey as symbol]: {
          activeSection: ref("abilities.tools"),
          navigateTo: vi.fn(),
        },
      },
      stubs: { ToolCallingItem: true, DecisionPlayground: true },
    },
  });
  try {
    await flushPromises();
    await wrapper.get(".threshold-header button").trigger("click");
    expect(form.toolCallConfig.decisionArbitration).toEqual({
      ...DEFAULT_DECISION_ARBITRATION_CONFIG,
      enabled: true,
      mode: "aggressive",
      autoApproveExternalSources: true,
    });
  } finally {
    wrapper.unmount();
  }
});

it.each([DEFAULT_TOOL_CALL_CONFIG.maxIterations, 50])(
  "preserves %i iterations when opening the real numeric control and serializing the draft",
  async (maxIterations) => {
    const form = reactive({
      toolCallConfig: {
        ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        enabled: true,
        maxIterations,
      },
      presetMessages: [],
    });
    const wrapper = mount(ExecutionSection, {
      global: {
        plugins: [ElementPlus],
        provide: {
          "agent-edit-form": form,
          [agentEditorNavigationKey as symbol]: {
            activeSection: ref("abilities.tools"),
            navigateTo: vi.fn(),
          },
        },
        stubs: { ToolCallingItem: true },
      },
    });
    try {
      await flushPromises();
      const field = wrapper
        .findAllComponents(ElInputNumber)
        .find((component) => component.props("modelValue") === maxIterations);
      expect(field?.find("input").element.value).toBe(String(maxIterations));
      expect(
        JSON.parse(JSON.stringify(form)).toolCallConfig.maxIterations
      ).toBe(maxIterations);
    } finally {
      wrapper.unmount();
    }
  }
);
