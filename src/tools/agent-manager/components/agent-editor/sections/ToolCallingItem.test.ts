// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { mount, flushPromises } from "@vue/test-utils";
import { reactive, ref } from "vue";
import ElementPlus, { ElOption, ElSelect } from "element-plus";
import type { ToolDisplayPreferences } from "@/shared/chat/tool-display";
import ToolDisplaySelect from "../components/ToolDisplaySelect.vue";
import { expect, it, vi } from "vitest";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import { createNativeToolPlan } from "@/backend/chat/execution/native-tools";
vi.mock("@/stores/tools", () => ({ useToolsStore: () => ({ tools: [] }) }));
vi.mock("@/presentation/tools", () => ({
  toolPresentationRegistry: { get: () => undefined },
}));
vi.mock("@/services/tool-catalog", () => ({
  toolCatalog: { get: () => undefined },
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ profiles: ref([]) }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), info: vi.fn() },
}));
vi.mock(
  "@/tools/tool-calling/components/process/ProcessPermissionsButton.vue",
  () => ({ default: { template: "<div />" } })
);
import ToolCallingItem from "./ToolCallingItem.vue";
import NativeToolDeclarations from "@/tools/tool-calling/components/NativeToolDeclarations.vue";
import MethodDeliverySelect from "@/tools/tool-calling/components/MethodDeliverySelect.vue";
import { SKILL_AGENT_TOOL_ID } from "@/shared/runtime/skills";
import { agentEditorNavigationKey } from "../navigation";

const navigateTo = vi.fn();
const navigation = {
  [agentEditorNavigationKey as symbol]: {
    activeSection: ref("abilities.tools"),
    navigateTo,
  },
};

it("edits mixed-tool display overrides independently of method bindings", async () => {
  const tool = {
    toolId: "recall-basic",
    toolName: "思绪",
    methods: ["search", "upsertEntry"].map((name) => ({
      name,
      description: name,
      agentCallable: true,
      returnType: "object",
      parameters: [],
    })),
  };
  const execution = structuredClone(DEFAULT_TOOL_CALL_CONFIG);
  const form = reactive({
    toolCallConfig: structuredClone(execution),
    toolDisplay: { failure: "summary" } as ToolDisplayPreferences,
  });
  const wrapper = mount(ToolCallingItem, {
    props: { tool, deliveryMode: "text", expanded: true },
    global: {
      plugins: [ElementPlus],
      provide: { ...navigation, "agent-edit-form": form },
    },
  });
  try {
    const [toolRow, ordinary, record] =
      wrapper.findAllComponents(ToolDisplaySelect);
    for (const row of [toolRow, record]) {
      expect(
        row.findAllComponents(ElOption).map((o) => o.props("value"))
      ).toContain("writing");
    }
    expect(
      ordinary.findAllComponents(ElOption).map((o) => o.props("value"))
    ).not.toContain("writing");
    toolRow.getComponent(ElSelect).vm.$emit("update:modelValue", "writing");
    await flushPromises();
    expect(ordinary.props("inheritLabel")).toBe("跟随智能体");
    ordinary.getComponent(ElSelect).vm.$emit("update:modelValue", "expanded");
    record.getComponent(ElSelect).vm.$emit("update:modelValue", "collapsed");
    expect(form.toolDisplay.tools).toEqual({
      "recall-basic": {
        mode: "writing",
        methods: { search: "expanded", upsertEntry: "collapsed" },
      },
    });
    for (const row of [toolRow, record, ordinary]) {
      row.getComponent(ElSelect).vm.$emit("update:modelValue", "inherit");
    }
    expect(form.toolDisplay).toEqual({ failure: "summary" });
    expect(form.toolCallConfig).toEqual(execution);
  } finally {
    wrapper.unmount();
  }
});

it("keeps drafts editable while tool calling and the individual tool are off", async () => {
  const tool = {
    toolId: "preview",
    toolName: "Preview tool",
    methods: [
      {
        name: "read",
        agentCallable: true,
        returnType: "string",
        parameters: [],
      },
    ],
  };
  const config = reactive({
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    mode: "manual" as const,
    defaultAutoApprove: true,
    toolToggles: { preview: true },
  });
  const wrapper = mount(ToolCallingItem, {
    props: { tool, deliveryMode: "text", expanded: true },
    global: {
      plugins: [ElementPlus],
      provide: { ...navigation, "agent-edit-form": { toolCallConfig: config } },
    },
  });
  try {
    await wrapper
      .get('[role="switch"][aria-label="Preview tool"]')
      .trigger("click");
    expect(config.toolToggles.preview).toBe(false);
    expect(wrapper.emitted("toggle-expand")).toBeUndefined();

    const toolApproval = wrapper.get('[aria-label="Preview tool放行配置"]');
    const methodApproval = wrapper.get('[aria-label="read放行配置"]');
    expect(toolApproval.attributes("aria-pressed")).toBe("false");
    expect(methodApproval.attributes("aria-pressed")).toBe("false");
    await toolApproval.trigger("click");
    await methodApproval.trigger("click");
    wrapper
      .getComponent(MethodDeliverySelect)
      .getComponent(ElSelect)
      .vm.$emit("update:modelValue", "deferred");

    await flushPromises();
    expect(config.enabled).toBe(false);
    expect(config.autoApproveTools).toEqual({ preview: true });
    expect(config.autoApproveMethods).toEqual({ preview_read: true });
    expect(config.methodToggles).toEqual({ preview_read: true });
    expect(config.methodDelivery).toEqual({ preview_read: "deferred" });
    expect(toolApproval.attributes("aria-pressed")).toBe("true");
    expect(methodApproval.attributes("aria-pressed")).toBe("true");
  } finally {
    wrapper.unmount();
  }
});

it("previews only enabled methods with the production declaration format and exposes instruction editing in the normal view", async () => {
  const tool = {
    toolId: "preview",
    toolName: "Preview tool",
    toolDescription: "Module instructions",
    methods: ["read", "write"].map((name) => ({
      name,
      displayName: name,
      description: `${name} instructions`,
      agentCallable: true,
      returnType: "string",
      parameters: [{ name: "path", type: "string", required: true }],
    })),
  };
  const form = reactive({
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      defaultToolEnabled: false,
      toolToggles: { preview: true },
      methodToggles: { preview_write: false },
    },
  });
  const wrapper = mount(ToolCallingItem, {
    props: { tool, deliveryMode: "native", expanded: true },
    global: {
      plugins: [ElementPlus],
      provide: { ...navigation, "agent-edit-form": form },
    },
  });
  try {
    await vi.waitFor(() =>
      expect(
        wrapper.findComponent(NativeToolDeclarations).props("declarations")
      ).toHaveLength(1)
    );
    expect(
      wrapper.findComponent(NativeToolDeclarations).props("declarations")
    ).toEqual(
      createNativeToolPlan("openai-chat-completions", [
        { ...tool, methods: [tool.methods[0]] },
      ]).declarations
    );
    await wrapper.get('[aria-label="编辑read说明"]').trigger("click");
    const fields = wrapper.findAll(".method-override-form textarea");
    await fields[0].setValue("Updated read instructions");
    await fields[1].setValue('read({"path":"demo.txt"})');
    await wrapper
      .get(".method-override-form .form-actions .el-button--primary")
      .trigger("click");
    await flushPromises();
    expect(form.toolCallConfig.overrides?.["preview:read"]).toMatchObject({
      enabled: true,
      description: "Updated read instructions",
      example: 'read({"path":"demo.txt"})',
    });
    await vi.waitFor(() =>
      expect(
        wrapper.findComponent(NativeToolDeclarations).props("declarations")[0]
          .function.description
      ).toContain("Updated read instructions")
    );
    expect(
      wrapper.findComponent(NativeToolDeclarations).props("declarations")[0]
        .function.description
    ).toContain('read({"path":"demo.txt"})');
    const actions = wrapper.findAll(".method-batch button");
    await actions[1].trigger("click");
    expect(form.toolCallConfig.methodToggles).toEqual({
      preview_write: false,
      preview_read: false,
    });
    expect(form.toolCallConfig.toolToggles.preview).toBe(true);
    expect(form.toolCallConfig.autoApproveMethods).toEqual({});
    wrapper
      .findAllComponents(ElSelect)
      .find((select) => select.classes("method-delivery"))!
      .vm.$emit("update:modelValue", "always");
    await flushPromises();
    expect(form.toolCallConfig.methodToggles).toEqual({
      preview_write: false,
      preview_read: true,
    });
    expect(form.toolCallConfig.methodDelivery).toEqual({
      preview_read: "always",
    });
    await actions[0].trigger("click");
    await vi.waitFor(() =>
      expect(
        wrapper.findComponent(NativeToolDeclarations).props("declarations")
      ).toHaveLength(2)
    );
    form.toolCallConfig.toolToggles.preview = false;
    await vi.waitFor(() =>
      expect(
        wrapper.findComponent(NativeToolDeclarations).props("declarations")
      ).toHaveLength(0)
    );
  } finally {
    wrapper.unmount();
  }
});

it("keeps deferred methods in their loading group until the directory sends them directly", async () => {
  const deferredNames = [
    "get_working_directory",
    "create_directory",
    "get_media_path",
  ];
  const tool = {
    toolId: "aio-file-operator",
    toolName: "文件",
    methods: ["inspect", ...deferredNames].map((name) => ({
      name,
      ...(name === "inspect"
        ? {}
        : {
            nativeDirectory: {
              group: "workspace",
              delivery: "deferred" as const,
            },
          }),
      agentCallable: true,
      returnType: "object",
      parameters: [],
    })),
  };
  const form = reactive({
    parameters: { contextCompression: { enabled: false } },
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      toolToggles: { [tool.toolId]: true },
      methodToggles: {
        "aio-file-operator_get_media_path": true,
        "aio-file-operator_inspect": true,
      },
    },
  });
  const wrapper = mount(ToolCallingItem, {
    props: { tool, deliveryMode: "native", expanded: true },
    global: {
      plugins: [ElementPlus],
      provide: { ...navigation, "agent-edit-form": form },
    },
  });
  const previews = () => wrapper.findAllComponents(NativeToolDeclarations);
  const firstNames = () =>
    previews()[0]
      .props("declarations")
      .map(({ function: fn }) => fn.name);
  try {
    await vi.waitFor(() => expect(previews()).toHaveLength(2));
    expect(firstNames()).toHaveLength(2);
    expect(firstNames()).toContain("load_tools");
    expect(
      previews()[1]
        .props("sources")
        ?.map((source) => source.registeredMethodName)
    ).toEqual(deferredNames);

    form.toolCallConfig.methodToggles["aio-file-operator_inspect"] = false;
    await vi.waitFor(() => expect(firstNames()).toHaveLength(3));
    expect(firstNames()).not.toContain("load_tools");

    form.parameters.contextCompression.enabled = true;
    await vi.waitFor(() => expect(firstNames()).toEqual(["load_tools"]));
    expect(previews()).toHaveLength(2);

    form.toolCallConfig.methodToggles["aio-file-operator_inspect"] = true;
    form.toolCallConfig.maxIterations = 1;
    await vi.waitFor(() => expect(firstNames()).toHaveLength(4));
    expect(firstNames()).not.toContain("load_tools");
    expect(previews()).toHaveLength(1);
  } finally {
    wrapper.unmount();
  }
});

it("limits the preview to bound skill actions and the selected model's visual support", async () => {
  const method = (name: string) => ({
    name,
    agentCallable: true,
    returnType: "object",
    parameters: [],
  });
  const skills = {
    toolId: SKILL_AGENT_TOOL_ID,
    toolName: "技能",
    methods: [method("skill_get"), method("skill_update")],
  };
  const files = {
    toolId: "aio-file-operator",
    toolName: "文件",
    methods: [
      method("read_file"),
      { ...method("render_preview"), requiresVisualPreview: true },
    ],
  };
  const config = {
    ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
    enabled: true,
    toolToggles: { [skills.toolId]: true, [files.toolId]: true },
    skillAccess: { bindings: { notes: { enabled: true } }, allowUpdate: true },
  };
  const wrapper = mount(ToolCallingItem, {
    props: {
      tool: skills,
      catalog: [files, skills],
      deliveryMode: "native",
      expanded: true,
    },
    global: {
      plugins: [ElementPlus],
      provide: {
        ...navigation,
        "agent-edit-form": reactive({ toolCallConfig: config }),
      },
    },
  });
  const names = () =>
    wrapper
      .getComponent(NativeToolDeclarations)
      .props("sources")
      ?.map((item) => item.registeredMethodName);
  const notes = { name: "notes", description: "读写笔记", source: "builtin" };
  try {
    await wrapper
      .get('[aria-label="skill_get的技能审批设置"]')
      .trigger("click");
    expect(navigateTo).toHaveBeenCalledWith({
      sectionId: "abilities.skills",
      settingId: "skillAccess.read",
    });
    await wrapper
      .get('[aria-label="skill_update的技能审批设置"]')
      .trigger("click");
    expect(navigateTo).toHaveBeenLastCalledWith({
      sectionId: "abilities.skills",
      settingId: "skillAccess.update",
    });
    expect(config.autoApproveMethods).toEqual({});
    await wrapper.setProps({ boundSkills: [notes] });
    await vi.waitFor(() => expect(names()).toEqual(["skill_get"]));
    await wrapper.setProps({ boundSkills: [{ ...notes, source: "user" }] });
    await vi.waitFor(() =>
      expect(names()).toEqual(["skill_get", "skill_update"])
    );
    await wrapper.setProps({ tool: files });
    await vi.waitFor(() => expect(names()).toEqual(["read_file"]));
    await wrapper.setProps({ allowVisualPreview: true });
    await vi.waitFor(() =>
      expect(names()).toEqual(["read_file", "render_preview"])
    );
  } finally {
    wrapper.unmount();
  }
});
