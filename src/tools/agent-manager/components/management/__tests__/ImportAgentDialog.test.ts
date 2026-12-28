// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import { beforeEach, expect, it, vi } from "vitest";
import ElementPlus, { ElSelect } from "element-plus";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import ToolApprovalModeSelect from "@/tools/tool-calling/components/ToolApprovalModeSelect.vue";
import ImportAgentDialog from "../ImportAgentDialog.vue";
const channel = (ids = ["model"]) => ({
  id: "channel",
  name: "Channel",
  type: "openai",
  models: ids.map((id) => ({ id, name: id })),
});
const profiles = ref([channel()]);
beforeEach(() => {
  profiles.value = [channel()];
});
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ enabledProfiles: profiles }),
}));
vi.mock("@/tools/user-profile-manager/stores/userProfileStore", () => ({
  useUserProfileStore: () => ({ loadProfiles: vi.fn(), enabledProfiles: [] }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ agents: [{ name: "Taken" }] }),
}));
vi.mock("@/components/common/BaseDialog.vue", () => ({
  default: {
    template: '<div><slot name="content"/><slot name="footer"/></div>',
  },
}));
vi.mock("@/composables/useSettingsNavigator", () => ({
  useSettingsNavigator: () => ({}),
}));
vi.mock("@/composables/useModelMetadata", () => ({
  useModelMetadata: () => ({ getModelIcon: () => "" }),
}));
vi.mock("@/components/common/DynamicIcon.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/components/common/Avatar.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("../AgentPresetPreview.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("../AgentImportResources.vue", () => ({
  default: { template: "<div />" },
}));
function openDialog(approveAll = [true, true]) {
  const agents = ["Left", "Right"].map((name, i) => ({
    id: name,
    name,
    modelId: "model",
    parameters: {},
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      approveAll: approveAll[i],
    },
  }));
  const w = mount(ImportAgentDialog, {
    attachTo: document.body,
    props: {
      visible: true,
      preflightResult: {
        agents,
        assets: {},
        unmatchedModels: [],
        nameConflicts: [],
      },
    },
    global: { plugins: [ElementPlus] },
  });
  return { w, agents };
}

it("keeps the role and input focus when a rename resolves its only issue", async () => {
  profiles.value = [channel(["model", "other"])];
  const { w } = openDialog([false, true]);
  try {
    const input = w.get('input[aria-label="显示名称"]');
    await input.setValue("Taken");
    await w.get('.batch-tools input[type="checkbox"]').setValue(true);
    (input.element as HTMLInputElement).focus();
    await input.setValue("Taken 2");
    expect(document.activeElement).toBe(input.element);
    await input.setValue("Taken 23");
    // The resolved role stays visible, but only the remaining issue is a batch target.
    const batch = w.get(".batch-tools").getComponent(LlmModelSelector);
    batch.getComponent(ElSelect).vm.$emit("update:modelValue", "channel:other");
    await nextTick();
    await w.get(".batch-tools button").trigger("click");
    await w.get(".actions button:last-child").trigger("click");
    expect(w.emitted("confirm")?.[0][0]).toMatchObject([
      { name: "Left", displayName: "Taken 23", finalModelId: "model" },
      { name: "Right", finalModelId: "other" },
    ]);
  } finally {
    w.unmount();
  }
});

it("discards a removed batch model before applying it to valid roles", async () => {
  profiles.value = [channel(["model", "other"])];
  const { w } = openDialog();
  try {
    const batch = w.get(".batch-tools").getComponent(LlmModelSelector);
    batch.getComponent(ElSelect).vm.$emit("update:modelValue", "channel:other");
    await nextTick();
    const apply = w.get(".batch-tools button");
    expect(apply.attributes("disabled")).toBeUndefined();
    profiles.value = [channel()];
    await nextTick();
    expect(apply.attributes("disabled")).toBeDefined();
    await w.get(".actions button:last-child").trigger("click");
    expect(w.emitted("confirm")?.[0][0]).toMatchObject([
      { finalModelId: "model" },
      { finalModelId: "model" },
    ]);
  } finally {
    w.unmount();
  }
});

it("keeps edits per role, rechecks approval and collisions, and emits only final choices", async () => {
  const { w, agents } = openDialog();
  try {
    const input = () => w.get('input[aria-label="显示名称"]');
    const confirm = () => w.get(".actions button:last-child");
    const manual = async () => {
      w.getComponent(ToolApprovalModeSelect).vm.$emit("change", {
        mode: "manual",
        approveAll: false,
      });
      await nextTick();
    };
    await input().setValue("Taken");
    expect(confirm().attributes("disabled")).toBeDefined();
    await input().setValue("Right");
    expect(confirm().attributes("disabled")).toBeDefined();
    await input().setValue(" Left copy ");
    await manual();
    await w.findAll("nav button")[1].trigger("click");
    await manual();
    expect(w.find('[role="alert"]').exists()).toBe(false);
    await w.get(".identity button").trigger("click");
    expect(w.get('[role="alert"]').text()).toContain("Right");
    profiles.value = [];
    await nextTick();
    profiles.value = [channel()];
    await nextTick();
    expect(confirm().attributes("disabled")).toBeDefined();
    await w.get(".identity button").trigger("click");
    await w.findAll("nav button")[0].trigger("click");
    expect((input().element as HTMLInputElement).value).toBe(" Left copy ");
    expect(agents.every((a) => a.toolCallConfig.approveAll)).toBe(true);
    expect(w.emitted("confirm")).toBeUndefined();
    await w.get(".identity button").trigger("click");
    await input().setValue(" Left copy ");
    await manual();
    profiles.value = [...profiles.value];
    await nextTick();
    await confirm().trigger("click");
    expect(w.emitted("confirm")?.[0][0]).toMatchObject([
      {
        name: "Left",
        displayName: "Left copy",
        toolCallConfig: { approveAll: false, mode: "manual" },
      },
      { name: "Right", toolCallConfig: { approveAll: true } },
    ]);
  } finally {
    w.unmount();
  }
});
