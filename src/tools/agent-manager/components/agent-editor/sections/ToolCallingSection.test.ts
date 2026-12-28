// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import { reactive, ref } from "vue";
import ElementPlus, { ElInput } from "element-plus";
import { expect, it, vi } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import { agentEditorNavigationKey } from "../navigation";
import ToolCallingSection from "./ToolCallingSection.vue";

const width = ref(850);
vi.mock("@vueuse/core", async (original) => ({
  ...(await original<object>()),
  useElementSize: () => ({ width }),
}));
const tools = ref(
  [
    { toolId: "note", toolName: "Notes" },
    { toolId: "bridge", toolName: "Bridge", factoryId: "vcp-bridge" },
  ].map((tool) => ({
    ...tool,
    methods: [
      {
        name: "read",
        agentCallable: true,
        returnType: "string",
        parameters: [],
      },
    ],
  }))
);
vi.mock("../../../stores/agentStore", () => ({
  useAgentStore: () => ({ agents: [] }),
}));
vi.mock("@/stores/tools", () => ({
  useToolsStore: () => ({ tools: [] }),
}));
vi.mock("@/tools/vcp-connector/stores/vcpConnectorStore", () => ({
  useVcpStore: () => ({ config: {} }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    profiles: ref([
      {
        id: "local",
        type: "openai",
        models: [{ id: "chat", capabilities: { toolUse: true } }],
      },
    ]),
  }),
}));
vi.mock("@/tools/tool-calling/composables/useToolCalling", () => ({
  useToolCalling: () => ({ getDiscoveredMethods: () => tools.value }),
}));
vi.mock("@/services/tool-catalog", () => ({
  toolCatalog: {
    error: ref(""),
    get: () => undefined,
    isReady: () => true,
    refresh: async () => {},
  },
}));
vi.mock("@/presentation/tools", () => ({
  toolPresentationRegistry: { get: () => undefined },
}));
vi.mock("@/tools/llm-chat/components/common/ToolCallingHelpDialog.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock(
  "@/tools/tool-calling/components/process/ProcessPermissionsButton.vue",
  () => ({
    default: { template: "<div />" },
  })
);
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), info: vi.fn() },
}));

function openTools(targetToolId?: string) {
  const form = reactive({
    profileId: "local",
    modelId: "chat",
    toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
  });
  const navigateTo = vi.fn();
  const wrapper = mount(ToolCallingSection, {
    attachTo: document.body,
    props: { targetToolId },
    global: {
      plugins: [ElementPlus],
      provide: {
        "agent-edit-form": form,
        [agentEditorNavigationKey as symbol]: {
          activeSection: ref("abilities.tools"),
          navigateTo,
        },
      },
    },
  });
  return { wrapper, form, navigateTo };
}

it("finds the branch history feature by its function and opens the role switch", async () => {
  const { wrapper, form, navigateTo } = openTools();
  try {
    form.toolCallConfig.enabled = true;
    form.toolCallConfig.branchHistory = true;
    const search = wrapper.getComponent(ElInput).get("input");
    await search.setValue("read");
    expect(wrapper.find('[data-tool-id="note"]').exists()).toBe(true);
    const filter = wrapper
      .get('[aria-label="按来源筛选工具"]')
      .findAll("button")
      .find((button) => button.text().startsWith("功能联动"));
    await filter!.trigger("click");
    expect(wrapper.find('[data-tool-id="note"]').exists()).toBe(false);
    await search.setValue("read_session");
    const action = wrapper.get(".tool-features button");
    await action.trigger("click");
    expect(navigateTo).toHaveBeenCalledWith({
      sectionId: "abilities.delivery",
      settingId: "delivery.branchHistory",
    });
    expect(form.toolCallConfig.toolToggles).toEqual({});
    form.toolCallConfig.branchHistory = false;
    await flushPromises();
    expect(wrapper.find(".tool-features").exists()).toBe(false);
  } finally {
    wrapper.unmount();
  }
});

it("locates initial and changed tool targets even when the current filters would hide them", async () => {
  const catalog = tools.value;
  tools.value = catalog.filter((tool) => tool.toolId !== "bridge");
  const { wrapper } = openTools("bridge");
  try {
    tools.value = catalog;
    await flushPromises();
    const bridge = wrapper.get('[data-tool-id="bridge"]');
    expect(bridge.attributes("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(bridge.element);

    const search = wrapper.getComponent(ElInput).get("input");
    await search.setValue("Bridge");
    const sourceButtons = wrapper.get(".source-options").findAll("button");
    await sourceButtons
      .find((button) => button.text().startsWith("VCP"))!
      .trigger("click");

    await wrapper.setProps({ targetToolId: "note" });
    await flushPromises();
    const notes = wrapper.get('[data-tool-id="note"]');
    expect(notes.attributes("aria-pressed")).toBe("true");
    expect(bridge.attributes("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(notes.element);
    expect(search.element.value).toBe("");
  } finally {
    wrapper.unmount();
    tools.value = catalog;
  }
});

it("keeps override edits through switching tools, filtering and moving the details inline", async () => {
  const { wrapper, form } = openTools();
  const notes = wrapper.get('[data-tool-id="note"]');
  const bridge = wrapper.get('[data-tool-id="bridge"]');
  const details = wrapper.get(".tool-detail");
  const list = wrapper.get(".tools-list");
  const search = wrapper.getComponent(ElInput).get("input");
  const readEditor = '[aria-label="编辑read说明"]';
  try {
    await notes.trigger("click");
    expect(details.find(readEditor).exists()).toBe(true);
    expect(list.find(readEditor).exists()).toBe(false);

    await details.get(readEditor).trigger("click");
    await details.get(".method-override-form textarea").setValue("My notes");
    await wrapper.get('[role="switch"][aria-label="Bridge"]').trigger("click");
    expect(notes.attributes("aria-pressed")).toBe("true");
    expect(form.toolCallConfig.toolToggles.bridge).toBe(true);
    await bridge.trigger("click");
    expect(bridge.attributes("aria-pressed")).toBe("true");

    await search.setValue("Bridge");
    await search.setValue("");
    await wrapper.get('[data-tool-id="note"]').trigger("click");

    width.value = 540;
    await flushPromises();
    expect(details.find(readEditor).exists()).toBe(false);
    expect(list.find(readEditor).exists()).toBe(true);
    const editor = list.get<HTMLTextAreaElement>(
      ".method-override-form textarea"
    );
    expect(editor.element.value).toBe("My notes");
    await list
      .get(".method-override-form .el-button--primary")
      .trigger("click");
    expect(form.toolCallConfig.overrides?.["note:read"]?.description).toBe(
      "My notes"
    );
  } finally {
    wrapper.unmount();
    width.value = 850;
  }
});
