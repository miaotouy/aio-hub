// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { flushPromises, mount } from "@vue/test-utils";
import {
  ElButton,
  ElInput,
  ElInputNumber,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTag,
} from "element-plus";
import { nextTick, reactive, ref } from "vue";
import { expect, it, vi } from "vitest";
import type { AgentEditData } from "@/shared/agents/types";
import AgentAssetsSection from "./agent-editor/sections/AgentAssetsSection.vue";
import CollectAssetDialog from "./CollectAssetDialog.vue";

const group = { id: "stickers", displayName: "表情" };
const agents = [{ id: "a", name: "咕咕", assetGroups: [group] }];
const loadAgents = vi.fn();
const collect = vi.fn();
const enabledProfiles = ref([
  { id: "a", name: "渠道甲", type: "openai" },
  { id: "route", name: "自动切换", type: "virtual" },
  { id: "b", name: "渠道乙", type: "anthropic" },
]);
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ enabledProfiles }),
}));
vi.mock("../stores/agentStore", () => ({
  useAgentStore: () => ({
    agents,
    sortedAgents: agents,
    getAgentById: (id: string) => agents.find((agent) => agent.id === id),
    loadAgents,
  }),
}));
vi.mock("../services/agentPrivateAssetClient", () => ({
  collectAgentAsset: (input: unknown) => collect(input),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));

function mountAssets(form: Partial<AgentEditData>) {
  return mount(AgentAssetsSection, {
    global: {
      provide: {
        "agent-edit-form": form,
        mode: "edit",
        "assets-dialog-visible": ref(false),
      },
      components: { ElButton, ElSelect, ElOption, ElInputNumber, ElSwitch },
      stubs: { ElIcon: true },
    },
  });
}

it("grants actual channels independently by group and purpose and revokes the last grant", async () => {
  const form = reactive<Partial<AgentEditData>>({
    assetGroups: [group],
    assets: [],
  });
  const wrapper = mountAssets(form);
  const selectors = () =>
    wrapper
      .findAllComponents(ElSelect)
      .filter((item) => item.props("multiple"));
  const [vision, transcription] = selectors();
  for (const select of selectors()) {
    expect(select.props("modelValue")).toEqual([]);
    expect(
      select.findAllComponents(ElOption).map((option) => option.props("value"))
    ).toEqual(["a", "b"]);
  }
  vision.vm.$emit("update:modelValue", ["a", "b"]);
  transcription.vm.$emit("update:modelValue", ["b"]);
  await wrapper.get('button[value="default"]').trigger("click");
  expect(selectors().map((select) => select.props("modelValue"))).toEqual([
    [],
    [],
    [],
  ]);
  selectors()[2].vm.$emit("update:modelValue", ["a"]);
  const stickers = {
    group: group.id,
    vision: ["a", "b"],
    transcription: ["b"],
    generation: [],
  };
  expect(form.assetImageAccess).toEqual([
    stickers,
    { group: "default", vision: [], transcription: [], generation: ["a"] },
  ]);
  selectors()[2].vm.$emit("update:modelValue", []);
  await wrapper.get(`button[value="${group.id}"]`).trigger("click");
  expect(form.assetImageAccess).toEqual([stickers]);
  expect(selectors()[0].props("modelValue")).toEqual(["a", "b"]);
  wrapper.unmount();
});

it("can revoke an ungrouped grant even when its channel is no longer available", async () => {
  const form = reactive<Partial<AgentEditData>>({
    assetGroups: [],
    assets: [],
    assetImageAccess: [
      { group: "default", vision: ["a"], transcription: [], generation: [] },
    ],
  });
  const profiles = enabledProfiles.value;
  const wrapper = mountAssets(form);
  try {
    enabledProfiles.value = profiles.filter(
      (profile) => profile.type === "virtual"
    );
    await flushPromises();
    wrapper.getComponent(ElTag).vm.$emit("close", new MouseEvent("click"));
    await nextTick();
    expect(form.assetImageAccess).toEqual([]);
  } finally {
    wrapper.unmount();
    enabledProfiles.value = profiles;
  }
});

it("requires explicit permission and stores optional limits independently in bytes and items", async () => {
  const form = reactive<Partial<AgentEditData>>({
    assetGroups: [group],
    assets: [],
  });
  const wrapper = mountAssets(form);
  wrapper
    .findAllComponents(ElSelect)
    .find((select) => !select.props("multiple"))!
    .vm.$emit("change", group.id);
  await nextTick();
  expect(form.assetCollection?.enabled).toBe(false);
  await wrapper.getComponent(ElSwitch).trigger("click");
  const [count, size] = wrapper.findAllComponents(ElInputNumber);
  await count.get("input").setValue("8");
  await size.get("input").setValue("1.5");
  expect(form.assetCollection).toEqual({
    enabled: true,
    group: group.id,
    maxCount: 8,
    maxBytes: 1572864,
  });
  await count.get("input").setValue("");
  expect(form.assetCollection).toEqual({
    enabled: true,
    group: group.id,
    maxBytes: 1572864,
  });
  wrapper.unmount();
});

it("keeps the chosen image and target after a name conflict and refreshes on success", async () => {
  collect
    .mockRejectedValueOnce(Error("同名"))
    .mockResolvedValueOnce({ status: "created" });
  const wrapper = mount(CollectAssetDialog, {
    props: { modelValue: true, assetId: "image-2" },
    global: {
      components: { ElButton, ElInput, ElSelect },
      stubs: {
        BaseDialog: { template: "<div><slot /><slot name='footer' /></div>" },
        ElForm: { template: "<form><slot /></form>" },
        ElFormItem: { template: "<div><slot /></div>" },
        ElOption: true,
      },
    },
  });
  const [role, target] = wrapper.findAllComponents(ElSelect);
  role.vm.$emit("update:modelValue", "a");
  await nextTick();
  target.vm.$emit("update:modelValue", group.id);
  const [name, description] = wrapper
    .findAllComponents(ElInput)
    .filter((item) => !item.element.closest(".el-select"));
  await name.get("input").setValue("早安");
  await description.get("textarea").setValue("挥手");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  await name.get("input").setValue("早安_2");
  await wrapper.get("form").trigger("submit");
  await flushPromises();
  expect(collect).toHaveBeenLastCalledWith({
    assetId: "image-2",
    agentId: "a",
    group: group.id,
    name: "早安_2",
    description: "挥手",
  });
  expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
  expect(loadAgents).toHaveBeenCalledWith(true);
  wrapper.unmount();
});
