// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { reactive, ref } from "vue";
import ElementPlus from "element-plus";
import { expect, it, vi } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import { MEDIA_AGENT_TOOL_ID } from "@/shared/runtime/media-generation";

const state = vi.hoisted(() => ({
  agent: null as any,
  tools: [] as any[],
  persist: vi.fn(),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({
    getAgentById: () => state.agent,
    persistAgent: state.persist,
  }),
}));
vi.mock("@/services/tool-catalog", () => ({
  toolCatalog: { error: ref(), refresh: vi.fn(async () => {}) },
}));
vi.mock("@/stores/tools", () => ({ useToolsStore: () => ({ tools: [] }) }));
vi.mock("@/tools/tool-calling/composables/useToolCalling", () => ({
  useToolCalling: () => ({ getDiscoveredMethods: () => state.tools }),
}));
vi.mock("../../composables/useIsVcpChannel", () => ({
  useIsVcpChannel: () => ({ isVcpChannel: ref(false) }),
}));
vi.mock("../../composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: ref("agent") }),
}));
vi.mock("../common/ToolCallingHelpDialog.vue", () => ({
  default: { template: "<div />" },
}));
import MiniToolCallingSettings from "./MiniToolCallingSettings.vue";

it.each([
  {
    toolId: MEDIA_AGENT_TOOL_ID,
    method: "generate",
    query: "list_models",
  },
  { toolId: "process", method: "run_js", query: "list_processes" },
  { toolId: "aio-file-operator", method: "inspect_media", query: "read_file" },
])(
  "explicitly enables $toolId/$method on the first click and persists both transitions",
  async ({ toolId, method, query }) => {
    state.persist.mockClear();
    state.agent = reactive({
      id: "agent",
      toolCallConfig: {
        ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        enabled: true,
        defaultToolEnabled: true,
        defaultAutoApprove: true,
      },
    });
    state.tools = [
      {
        toolId,
        toolName: toolId,
        methods: [method, query].map((name) => ({ name, parameters: [] })),
      },
    ];
    const wrapper = mount(MiniToolCallingSettings, {
      global: { plugins: [ElementPlus] },
    });
    try {
      expect(wrapper.get(".methods-count").text()).toBe("1/2");
      await wrapper.get(".tool-main").trigger("click");
      const power = wrapper
        .findAll(".method-subitem")[0]
        .get(".icon-toggle--power");
      const key = `${toolId}_${method}`;
      expect(power.classes()).not.toContain("active");
      await power.trigger("click");
      expect(state.agent.toolCallConfig.methodToggles[key]).toBe(true);
      expect(state.persist).toHaveBeenLastCalledWith(state.agent);
      expect(power.classes()).toContain("active");
      expect(wrapper.get(".methods-count").text()).toBe("2/2");
      await power.trigger("click");
      expect(state.agent.toolCallConfig.methodToggles[key]).toBe(false);
      expect(state.persist).toHaveBeenCalledTimes(2);
      expect(power.classes()).not.toContain("active");
      expect(wrapper.get(".methods-count").text()).toBe("1/2");

      if (toolId === MEDIA_AGENT_TOOL_ID) {
        const approval = wrapper.get(".tool-switches .icon-toggle--auto");
        expect(approval.classes()).not.toContain("active");
        await approval.trigger("click");
        expect(state.agent.toolCallConfig.autoApproveTools[toolId]).toBe(true);
        expect(approval.classes()).toContain("active");
      }
    } finally {
      wrapper.unmount();
    }
  }
);
