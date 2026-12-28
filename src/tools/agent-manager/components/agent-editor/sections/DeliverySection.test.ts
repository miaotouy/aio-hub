// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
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

it("configures orchestration, merged search, and branch history independently", async () => {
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
    const historySwitch = wrapper.get(
      '[role="switch"][aria-label="当前分支原文回读"]'
    );
    expect(historySwitch.attributes("aria-checked")).toBe("false");
    await historySwitch.trigger("click");
    expect(form.toolCallConfig).toMatchObject({
      formatMode: "text",
      nativeOrchestration: true,
      semanticSearch: true,
      branchHistory: true,
    });
    await historySwitch.trigger("click");
    expect(form.toolCallConfig.branchHistory).toBe(false);
  } finally {
    wrapper.unmount();
  }
});
