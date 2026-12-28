// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mount } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import { beforeEach, expect, it, vi } from "vitest";
import ElementPlus, { ElSelect } from "element-plus";
import LlmModelSelector from "@/components/common/LlmModelSelector.vue";
import { DEFAULT_TOOL_CALL_CONFIG } from "@/shared/agents/types";
import type { LlmProfile, ModelCapabilities } from "@/types/llm-profiles";
import ToolApprovalModeSelect from "@/tools/tool-calling/components/ToolApprovalModeSelect.vue";
import ImportAgentDialog from "../ImportAgentDialog.vue";
const channel = (
  ids = ["model"],
  capabilities: Record<string, Partial<ModelCapabilities>> = {}
): LlmProfile => ({
  id: "channel",
  name: "Channel",
  type: "openai",
  baseUrl: "http://localhost",
  apiKeys: [],
  enabled: true,
  models: ids.map((id) => ({ id, name: id, capabilities: capabilities[id] })),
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
function openDialog(approveAll = [true, true], modelIds = ["model", "model"]) {
  const agents = modelIds.map((modelId, i) => {
    const name = ["Left", "Right"][i] ?? `Role ${i}`;
    return {
      id: name,
      name,
      modelId,
      parameters: {},
      toolCallConfig: {
        ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        approveAll: approveAll[i],
      },
    };
  });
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

it("discards a batch model whose capabilities changed before applying it", async () => {
  profiles.value = [channel(["model", "other"])];
  const { w } = openDialog();
  try {
    const batch = w.get(".batch-tools").getComponent(LlmModelSelector);
    batch.getComponent(ElSelect).vm.$emit("update:modelValue", "channel:other");
    await nextTick();
    const apply = w.get(".batch-tools button");
    expect(apply.attributes("disabled")).toBeUndefined();
    profiles.value[0].models[1].capabilities = { rerank: true };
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

it("keeps complete IDs and defaults to the first eligible model after empty channels", async () => {
  profiles.value = [
    { ...channel([]), id: "empty" },
    channel(["embed", "rank", "judge", "chat", "latest", "llama3:latest"], {
      embed: { embedding: true },
      rank: { rerank: true },
      judge: { decision: true },
    }),
  ];
  const { w } = openDialog(
    [],
    ["llama3:latest", "embed", "chat", "", "rank", "judge"]
  );
  try {
    await w.get(".actions button:last-child").trigger("click");
    expect(w.emitted("confirm")?.[0][0]).toMatchObject(
      ["llama3:latest", "chat", "chat", "chat", "chat", "chat"].map(
        (finalModelId) => ({ finalProfileId: "channel", finalModelId })
      )
    );
  } finally {
    w.unmount();
  }
});

it("requires a new choice when the same model ID becomes ineligible and keeps other edits", async () => {
  profiles.value = [channel(["model", "other", "valid"])];
  const { w } = openDialog([false, false]);
  try {
    const confirm = w.get(".actions button:last-child");
    const input = w.get('input[aria-label="显示名称"]');
    const model = w.findAllComponents(LlmModelSelector)[1];
    await input.setValue("Renamed");
    model.getComponent(ElSelect).vm.$emit("update:modelValue", "channel:other");
    await nextTick();
    profiles.value[0].models[1].capabilities = { embedding: true };
    await nextTick();
    expect(confirm.attributes("disabled")).toBeDefined();
    expect(model.props("modelValue")).toBe("");
    expect((input.element as HTMLInputElement).value).toBe("Renamed");
    model.getComponent(ElSelect).vm.$emit("update:modelValue", "channel:valid");
    await nextTick();
    await confirm.trigger("click");
    expect(w.emitted("confirm")?.[0][0]).toMatchObject([
      { displayName: "Renamed", finalModelId: "valid" },
      { name: "Right", finalModelId: "model" },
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
