// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { createPresetPart } from "@aiohub/agent-preset-core";
import { textMessageParts } from "@/shared/chat/content";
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
import ToolCallingSection from "./ToolCallingSection.vue";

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
  const wrapper = mount(ToolCallingSection, {
    global: {
      plugins: [ElementPlus],
      provide: { "agent-edit-form": form, "active-tab": ref("tools") },
      stubs: { ToolCallingItem: true, DecisionPlayground: true },
    },
  });
  try {
    await wrapper.get("#tab-approval").trigger("click");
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
  const wrapper = mount(ToolCallingSection, {
    global: {
      plugins: [ElementPlus],
      provide: { "agent-edit-form": form, "active-tab": ref("tools") },
      stubs: { ToolCallingItem: true, DecisionPlayground: true },
    },
  });
  try {
    await wrapper.get("#tab-approval").trigger("click");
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
    const wrapper = mount(ToolCallingSection, {
      global: {
        plugins: [ElementPlus],
        provide: { "agent-edit-form": form, "active-tab": ref("tools") },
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

it("checks tool definitions in active preset text and selected composition options", async () => {
  const part = createPresetPart("{{tools::web-canvas}}");
  const form = reactive({
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
    },
    presetGroups: [{ id: "g", enabled: true }],
    presetMessages: [
      {
        id: "body",
        groupId: "g",
        isEnabled: true,
        content: textMessageParts("[角色描述]\n{{tools}}\n{{tool_usage}}"),
      },
      {
        id: "choices",
        isEnabled: true,
        content: [],
        presetComposition: {
          version: 1,
          separator: "\n",
          parts: [{ ...part, enabled: false }],
        },
      },
    ],
  });
  const wrapper = mount(ToolCallingSection, {
    global: {
      plugins: [ElementPlus],
      provide: { "agent-edit-form": form, "active-tab": ref("tools") },
      stubs: { ToolCallingItem: true },
    },
  });
  const missing = async () => {
    await flushPromises();
    return wrapper.find(".macro-warning-alert").exists();
  };
  try {
    expect(await missing()).toBe(false);
    form.presetGroups[0].enabled = false;
    expect(await missing()).toBe(true);
    form.presetMessages[1].presetComposition!.parts[0].enabled = true;
    expect(await missing()).toBe(false);
    form.presetMessages[1].isEnabled = false;
    expect(await missing()).toBe(true);
    form.presetGroups[0].enabled = true;
    form.presetMessages[0].content = textMessageParts(
      "{{tool_usage}} {{toolshed}}"
    );
    expect(await missing()).toBe(true);
  } finally {
    wrapper.unmount();
  }
});
