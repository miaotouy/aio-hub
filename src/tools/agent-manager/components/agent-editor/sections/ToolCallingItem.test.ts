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

it("edits mixed-tool display overrides independently of method bindings", async () => {
  const tool = {
    toolId: "recall-basic",
    toolName: "思绪",
    methods: ["search", "upsertEntry"].map((name) => ({
      name,
      description: name,
      agentCallable: true,
      parameters: [],
    })),
  };
  const execution = structuredClone(DEFAULT_TOOL_CALL_CONFIG);
  const form = reactive({
    toolCallConfig: structuredClone(execution),
    toolDisplay: { failure: "summary" } as ToolDisplayPreferences,
  });
  const wrapper = mount(ToolCallingItem, {
    props: { tool, deliveryMode: "text", expanded: true, advanced: false },
    global: { plugins: [ElementPlus], provide: { "agent-edit-form": form } },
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
    props: { tool, deliveryMode: "native", expanded: true, advanced: false },
    global: { plugins: [ElementPlus], provide: { "agent-edit-form": form } },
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
    await wrapper.get('[role="switch"][aria-label="read"]').trigger("click");
    expect(form.toolCallConfig.methodToggles).toEqual({
      preview_write: false,
      preview_read: true,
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
