// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { reactive, ref } from "vue";
import ElementPlus, { ElInputNumber } from "element-plus";
import { expect, it, vi } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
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

it("persists approve-all from its control and restores the AI policy draft when disabled", async () => {
  const config = {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: true,
    decisionArbitration: {
      ...DEFAULT_DECISION_ARBITRATION_CONFIG,
      enabled: true,
    },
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
  try {
    await flushPromises();
    await wrapper
      .get('[role="switch"][aria-label="全部通过工具审批"]')
      .trigger("click");
    expect(JSON.parse(JSON.stringify(form)).toolCallConfig.approveAll).toBe(
      true
    );
    await wrapper
      .get('[role="switch"][aria-label="全部通过工具审批"]')
      .trigger("click");
    expect(form.toolCallConfig).toEqual({ ...config, approveAll: false });
    expect(wrapper.find(".threshold-header").exists()).toBe(true);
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
