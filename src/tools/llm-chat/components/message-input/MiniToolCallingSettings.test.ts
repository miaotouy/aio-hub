// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick, reactive, ref } from "vue";
import ElementPlus, { ElMessageBox, ElSelect, ElSwitch } from "element-plus";
import { expect, it, vi } from "vitest";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  type ToolCallConfig,
} from "@/shared/agents/types";
import { MEDIA_AGENT_TOOL_ID } from "@/shared/runtime/media-generation";
import { useLlmChatUiState } from "../../composables/ui/useLlmChatUiState";

const state = vi.hoisted(() => ({
  agent: null as any,
  otherAgent: null as any,
  tools: [] as any[],
  persist: vi.fn(),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({
    getAgentById: (id: string) =>
      [state.agent, state.otherAgent].find((agent) => agent?.id === id),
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
vi.mock("../../composables/ui/useLlmChatUiState", () => {
  const currentAgentId = ref<string | null>("agent");
  return { useLlmChatUiState: () => ({ currentAgentId }) };
});
vi.mock("../common/ToolCallingHelpDialog.vue", () => ({
  default: { template: "<div />" },
}));
import MiniToolCallingSettings from "./MiniToolCallingSettings.vue";

it("preconfigures JS orchestration on the selected role even with tool calling off", async () => {
  const firstAgent = reactive({
    id: "agent",
    toolCallConfig: undefined as ToolCallConfig | undefined,
  });
  const otherAgent = reactive({
    id: "other",
    toolCallConfig: undefined as ToolCallConfig | undefined,
  });
  state.agent = firstAgent;
  state.otherAgent = otherAgent;
  state.tools = [];
  state.persist.mockClear();
  const { currentAgentId } = useLlmChatUiState();
  const panel = mount(MiniToolCallingSettings, {
    global: { plugins: [ElementPlus] },
  });
  const orchestration = () =>
    panel
      .findAllComponents(ElSwitch)
      .find((toggle) => toggle.props("ariaLabel") === "JS 编排")!;

  try {
    expect(orchestration().props("modelValue")).toBe(false);
    orchestration().vm.$emit("update:modelValue", true);
    await nextTick();
    expect(firstAgent.toolCallConfig).toMatchObject({
      enabled: false,
      nativeOrchestration: true,
    });
    expect(state.persist).toHaveBeenLastCalledWith(firstAgent);

    currentAgentId.value = "other";
    await nextTick();
    expect(orchestration().props("modelValue")).toBe(false);
    expect(otherAgent.toolCallConfig).toBeUndefined();

    currentAgentId.value = null;
    await nextTick();
    expect(orchestration().props("disabled")).toBe(true);
    expect(
      panel.get('button[aria-label="工具高级设置"]').attributes("disabled")
    ).toBeDefined();
    orchestration().vm.$emit("update:modelValue", true);
    expect(state.persist).toHaveBeenCalledTimes(1);

    currentAgentId.value = "agent";
    await nextTick();
    expect(orchestration().props("modelValue")).toBe(true);
  } finally {
    panel.unmount();
    currentAgentId.value = "agent";
    state.otherAgent = null;
  }
});

it("keeps a pending skip-approval confirmation scoped to its original role", async () => {
  state.agent = reactive({ id: "agent" });
  state.otherAgent = reactive({ id: "other" });
  state.tools = [];
  state.persist.mockClear();
  const { currentAgentId } = useLlmChatUiState();
  type Confirmation = Awaited<ReturnType<typeof ElMessageBox.confirm>>;
  let resolveConfirmation!: (value: Confirmation) => void;
  const confirmation = new Promise<Confirmation>((resolve) => {
    resolveConfirmation = resolve;
  });
  const confirm = vi
    .spyOn(ElMessageBox, "confirm")
    .mockReturnValue(confirmation);
  const panel = mount(MiniToolCallingSettings, {
    global: { plugins: [ElementPlus] },
  });
  try {
    panel.getComponent(ElSelect).vm.$emit("change", "skip");
    expect(confirm).toHaveBeenCalledOnce();
    currentAgentId.value = "other";
    await nextTick();
    resolveConfirmation("confirm" as Confirmation);
    await flushPromises();
    expect(state.persist).not.toHaveBeenCalled();
    expect(panel.getComponent(ElSelect).props("modelValue")).toBe(
      DEFAULT_TOOL_CALL_CONFIG.mode
    );
  } finally {
    panel.unmount();
    confirm.mockRestore();
    currentAgentId.value = "agent";
    state.otherAgent = null;
  }
});

it("navigates from the toolbar and setting searches to the matching editor locations", async () => {
  state.agent = reactive({ id: "agent" });
  state.tools = [];
  const panel = mount(MiniToolCallingSettings, {
    global: { plugins: [ElementPlus] },
  });
  try {
    const gear = panel.get('button[aria-label="工具高级设置"]');
    for (const label of ["工具详情", "投递与编排", "审批与限制"]) {
      expect(panel.text()).not.toContain(label);
      await gear.trigger("click");
      await vi.waitFor(() =>
        expect(gear.attributes("aria-expanded")).toBe("true")
      );
      const menu = document.getElementById(gear.attributes("aria-controls")!)!;
      const item = Array.from(
        menu.querySelectorAll<HTMLElement>('[role="menuitem"]')
      ).find((entry) => entry.textContent?.trim() === label);
      item!.click();
      await vi.waitFor(() =>
        expect(gear.attributes("aria-expanded")).toBe("false")
      );
    }
    expect(panel.emitted("open-advanced")).toEqual([
      [{ sectionId: "abilities.tools" }],
      [{ sectionId: "abilities.delivery" }],
      [{ sectionId: "abilities.execution" }],
    ]);

    const search = panel.get(".tool-search input");
    for (const [query, sectionId, settingId] of [
      ...["JS编排", "JS 编排", "JS 工具编排", "QuickJS", "orchestrate"].map(
        (alias) => [
          alias,
          "abilities.delivery",
          "execution.nativeOrchestration",
        ]
      ),
      ["工具投递", "abilities.delivery", "toolDeliveryMode"],
      ["合并搜索", "abilities.delivery", "execution.semanticSearch"],
      ["角色转换", "abilities.delivery", "delivery.convertRole"],
      ["保底注入", "abilities.delivery", "delivery.injectToolPrompt"],
      ["AI 审批", "abilities.execution", "decisionArbitration"],
    ]) {
      await search.setValue(query);
      await panel.get(".shortcut").trigger("click");
      expect(panel.emitted("open-advanced")?.at(-1)).toEqual([
        { sectionId, settingId },
      ]);
    }
  } finally {
    panel.unmount();
  }
});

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
    const local = panel.get(".tool-main");
    expect(local.text()).not.toMatch(/关闭|已配/);
    expect(local.get(".methods-count").attributes("title")).toContain("已配置");
    expect(
      panel.get('[aria-label="启用Local"]').attributes("aria-pressed")
    ).toBe("false");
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
