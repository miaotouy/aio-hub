// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { createPresetPart } from "@aiohub/agent-preset-core";
import { textMessageParts } from "@/shared/chat/content";
import { reactive, ref } from "vue";
import ElementPlus from "element-plus";
import { expect, it, vi } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
vi.mock("@/tools/vcp-connector/stores/vcpConnectorStore", () => ({
  useVcpStore: () => ({ config: {} }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ profiles: ref([]) }),
}));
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
import DeliverySection from "./DeliverySection.vue";
import { agentEditorNavigationKey } from "../navigation";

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
  const wrapper = mount(DeliverySection, {
    global: {
      plugins: [ElementPlus],
      provide: {
        "agent-edit-form": form,
        [agentEditorNavigationKey as symbol]: {
          activeSection: ref("abilities.delivery"),
          navigateTo: vi.fn(),
        },
      },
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
it("allows JS orchestration and merged search to be preconfigured with text delivery", async () => {
  const form = reactive({
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      formatMode: "text",
    },
  });
  const wrapper = mount(DeliverySection, {
    global: {
      plugins: [ElementPlus],
      provide: {
        "agent-edit-form": form,
        [agentEditorNavigationKey as symbol]: {
          activeSection: ref("abilities.delivery"),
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
