// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { createPresetPart } from "@aiohub/agent-preset-core";
import { textMessageParts } from "@/shared/chat/content";
import { reactive, ref } from "vue";
import ElementPlus, { ElInputNumber } from "element-plus";
import { expect, it, vi } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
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
