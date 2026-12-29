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
    await gear.trigger("click");
    expect(panel.emitted("open-advanced")).toEqual([
      [{ sectionId: "abilities.tools" }],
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
      ["原文回读", "abilities.delivery", "delivery.branchHistory"],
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

it("finds role settings by label or hint, toggles only cross-library scope and closes on role change", async () => {
  const { currentAgentId } = useLlmChatUiState();
  const key = "agent-assets";
  state.agent = reactive({
    id: "agent",
    name: "咕咕",
    toolCallConfig: { toolSettings: { [key]: { other: 3 } }, enabled: false },
  });
  state.otherAgent = reactive({ id: "other", name: "另一个角色" });
  state.tools = [
    {
      toolId: key,
      toolName: "资产库",
      settingsFields: [
        {
          name: "allLibraries",
          type: "boolean",
          label: "允许管理其他素材库",
          description: "包括公共图库",
        },
      ],
      methods: [],
    },
    { toolId: "empty", toolName: "无配置", methods: [] },
  ];
  state.persist.mockClear();
  const panel = mount(MiniToolCallingSettings, {
    attachTo: document.body,
    global: { plugins: [ElementPlus] },
  });
  try {
    expect(panel.find('[aria-label="无配置设置"]').exists()).toBe(false);
    const input = panel.get(".tool-search input");
    for (const word of ["公共图库", "其他素材库"]) {
      await input.setValue(word);
      expect(panel.findAll(".tool-main")).toHaveLength(1);
    }
    await panel.get('[aria-label="资产库设置"]').trigger("click");
    const toggle = () =>
      document.querySelector<HTMLInputElement>(
        '[data-tool-setting="allLibraries"] input'
      );
    await vi.waitFor(() => expect(toggle()?.checked).toBe(false));
    expect(state.persist).not.toHaveBeenCalled();
    toggle()!.closest<HTMLElement>(".el-switch")!.click();
    await nextTick();
    expect(state.persist).toHaveBeenCalledExactlyOnceWith(state.agent);
    expect(state.agent.toolCallConfig).toEqual({
      enabled: false,
      toolSettings: { [key]: { other: 3, allLibraries: true } },
    });
    expect(toggle()?.checked).toBe(true);
    currentAgentId.value = "other";
    await nextTick();
    expect(toggle()).toBeNull();
    expect(state.otherAgent.toolCallConfig).toBeUndefined();
  } finally {
    panel.unmount();
    currentAgentId.value = "agent";
    state.otherAgent = null;
  }
});

it("keeps complex settings local until Save and discards edits on Cancel", async () => {
  state.agent = reactive({
    id: "agent",
    name: "试用",
    toolCallConfig: { toolSettings: { fixture: { note: "old", keep: 1 } } },
  });
  state.tools = [
    {
      toolId: "fixture",
      toolName: "表单",
      methods: [],
      settingsFields: [{ name: "note", type: "string", label: "备注" }],
    },
  ];
  state.persist.mockClear();
  const panel = mount(MiniToolCallingSettings, {
    attachTo: document.body,
    global: { plugins: [ElementPlus] },
  });
  try {
    for (const action of ["取消", "保存"]) {
      await panel.get('[aria-label="表单设置"]').trigger("click");
      const dialog = document.querySelector<HTMLElement>(
        '[role=dialog][aria-label^="表单设置"]'
      )!;
      const input = dialog.querySelector("input")!;
      expect(input.value).toBe("old");
      input.value = "new";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await nextTick();
      expect(state.persist).not.toHaveBeenCalled();
      expect(state.agent.toolCallConfig.toolSettings.fixture.note).toBe("old");
      Array.from(dialog.querySelectorAll("button"))
        .find((b) => b.textContent?.trim() === action)!
        .click();
      await nextTick();
    }
    expect(state.persist).toHaveBeenCalledExactlyOnceWith(state.agent);
    expect(state.agent.toolCallConfig.toolSettings.fixture).toEqual({
      note: "new",
      keep: 1,
    });
  } finally {
    panel.unmount();
  }
});

it("keeps the media selector in the popover and never exposes model bindings", async () => {
  state.agent = reactive({ id: "agent", name: "试用鸮" });
  state.tools = [
    {
      toolId: MEDIA_AGENT_TOOL_ID,
      toolName: "媒体生成",
      methods: [],
      settingsFields: [
        { name: "image", type: "json", label: "模型绑定" },
        { name: "autoReturnImages", type: "boolean", label: "自动发图" },
      ],
    },
  ];
  state.persist.mockClear();
  const panel = mount(MiniToolCallingSettings, {
    attachTo: document.body,
    global: { plugins: [ElementPlus] },
  });
  try {
    await panel.get('[aria-label="媒体生成设置"]').trigger("click");
    const bubble = () => document.querySelector<HTMLElement>(".quick-content");
    await vi.waitFor(() =>
      expect(bubble()?.innerText ?? bubble()?.textContent).toContain("自动发图")
    );
    expect(bubble()?.textContent).not.toContain("模型绑定");
    bubble()!.querySelector<HTMLElement>(".el-select__wrapper")!.click();
    const off = () =>
      Array.from(
        bubble()!.querySelectorAll<HTMLElement>(".el-select-dropdown__item")
      ).find((el) => el.textContent?.trim() === "关闭");
    await vi.waitFor(() => expect(off()).toBeTruthy());
    off()!.click();
    await flushPromises();
    expect(
      state.agent.toolCallConfig.toolSettings[MEDIA_AGENT_TOOL_ID]
    ).toEqual({ autoReturnImages: false });
    expect(bubble()).toBeTruthy();
    expect(state.persist).toHaveBeenCalledOnce();
  } finally {
    panel.unmount();
  }
});
