// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { nextTick, reactive, ref } from "vue";
import ElementPlus, { ElSelect } from "element-plus";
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
  "preconfigures $toolId/$method while global tool use is off and saves both changes",
  async ({ toolId, method, query }) => {
    state.persist.mockClear();
    state.agent = reactive({
      id: "agent",
      toolCallConfig: {
        ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        enabled: false,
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
      const delivery = wrapper
        .findAll(".method-subitem")[0]
        .getComponent(ElSelect);
      const key = `${toolId}_${method}`;
      expect(delivery.props("modelValue")).toBe("off");
      delivery.vm.$emit("update:modelValue", "deferred");
      await nextTick();
      expect(state.agent.toolCallConfig.methodToggles[key]).toBe(true);
      expect(state.persist).toHaveBeenLastCalledWith(state.agent);
      expect(state.agent.toolCallConfig.methodDelivery[key]).toBe("deferred");
      expect(wrapper.get(".methods-count").text()).toBe("2/2");
      delivery.vm.$emit("update:modelValue", "off");
      await nextTick();
      expect(state.agent.toolCallConfig.methodToggles[key]).toBe(false);
      expect(state.persist).toHaveBeenCalledTimes(2);
      expect(delivery.props("modelValue")).toBe("off");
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

it("reveals bridge matches temporarily and persists method choices across filtering", async () => {
  const config = reactive({
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: false,
    toolToggles: { "vcp:notes": true, local: false },
  });
  state.agent = reactive({ id: "agent", toolCallConfig: config });
  state.tools = [
    {
      toolId: "local",
      toolName: "Local",
      methods: [{ name: "find_note", parameters: [] }],
    },
    {
      toolId: "vcp:notes",
      factoryId: "vcp-bridge",
      toolName: "Notes",
      methods: [{ name: "find_note", parameters: [] }],
    },
  ];
  const mountPanel = () =>
    mount(MiniToolCallingSettings, { global: { plugins: [ElementPlus] } });
  const panel = mountPanel();
  try {
    const search = panel.get(".tool-search input");
    await panel.findAll(".source")[1].trigger("click");
    expect(panel.findAll(".tool-main")).toHaveLength(1);
    await search.setValue("find_note");
    expect(panel.findAll(".tool-main")).toHaveLength(2);
    await panel.get('[aria-label="只看已开"]').trigger("click");
    await panel.get(".tool-main").trigger("click");
    await panel.get(".method-subitem .icon-toggle--power").trigger("click");
    expect(config.methodToggles).toMatchObject({
      "vcp:notes_find_note": false,
    });
    await search.setValue("");
    expect(panel.get(".source").attributes("aria-expanded")).toBe("false");
    await panel.get(".source").trigger("click");
    expect(
      panel
        .get(".method-subitem .icon-toggle--power")
        .attributes("aria-pressed")
    ).toBe("false");
  } finally {
    panel.unmount();
    localStorage.removeItem("llm-chat:collapsed-tool-sources");
  }
});
