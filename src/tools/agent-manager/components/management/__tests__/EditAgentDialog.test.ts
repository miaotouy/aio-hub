import { flushPromises, mount } from "@vue/test-utils";
import { reactive } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentEditData,
  ChatAgent,
} from "../../../../../shared/agents/types";

// 保护草稿隔离、保存/重开与切换对象的持久化契约；控件布局重构不影响断言。
const mocks = vi.hoisted(() => ({
  agents: new Map<string, ChatAgent>(),
  warning: vi.fn(),
  error: vi.fn(),
  save: vi.fn(),
  confirm: vi.fn(),
  reload: vi.fn(),
  updates: {} as Record<string, "updated" | "deleted">,
  generations: {} as Record<string, number>,
}));
mocks.agents = reactive(mocks.agents);
mocks.updates = reactive(mocks.updates);
mocks.generations = reactive(mocks.generations);
vi.mock("element-plus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("element-plus")>()),
  ElMessageBox: { confirm: mocks.confirm },
}));
vi.mock("../../../stores/agentStore", () => ({
  useAgentStore: () => ({
    getAgentById: (id: string) => mocks.agents.get(id),
    loadAgentDetails: async (id: string) => mocks.agents.get(id),
    repositoryUpdates: mocks.updates,
    repositoryGenerations: mocks.generations,
    reloadSavedAgent: mocks.reload,
  }),
}));
vi.mock("@/tools/llm-chat/composables/settings/useChatSettings", () => ({
  useChatSettings: () => ({
    settings: { value: { modelPreferences: { defaultModel: "" } } },
  }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ enabledProfiles: { value: [] } }),
}));
vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: { value: "agent-a" } }),
}));
vi.mock("@/tools/agent-manager/utils/agentAssetUtils", () => ({
  resolveAgentAvatarPath: () => "",
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: mocks.warning, error: mocks.error },
}));
vi.mock("../../agent-editor/AgentEditor.vue", () => ({
  default: {
    name: "AgentEditor",
    props: ["modelValue"],
    template: `<div>
    <input data-field="name" v-model="modelValue.name" />
    <input data-field="temperature" type="number" v-model.number="modelValue.parameters.temperature" />
    <input data-field="summaryPrompt" v-if="modelValue.parameters.contextCompression" v-model="modelValue.parameters.contextCompression.summaryPrompt" />
    <input data-field="fold" type="checkbox" v-model="modelValue.defaultToolCallCollapsed" />
    <input data-field="visualGuideline" v-model="modelValue.visualGuideline" />
  </div>`,
  },
}));

const EditAgentDialog = (await import("../EditAgentDialog.vue")).default;
const MiniAgentList = (await import("../MiniAgentList.vue")).default;

function agent(id: string, temperature: number): ChatAgent {
  return {
    id,
    repositoryRevision: 3,
    name: id,
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-10-11",
    parameters: {
      temperature,
      maxTokens: 8192,
      enabledParameters: ["temperature", "maxTokens"],
      contextCompression: { enabled: false, summaryPrompt: "original" },
      contextPostProcessing: {
        rules: [{ type: "post:merge-system-to-head", enabled: true }],
      },
      custom: { enabled: true, params: { custom_field: { value: 7 } } },
    },
    defaultToolCallCollapsed: false,
    visualGuideline: "original guideline",
  };
}

function openDialog(props: Record<string, unknown> = {}) {
  return mount(EditAgentDialog, {
    props: {
      saveAgent: mocks.save,
      visible: true,
      mode: "edit",
      agent: mocks.agents.get("agent-a"),
      ...props,
    } as any,
    global: {
      stubs: {
        BaseDialog: {
          props: ["modelValue"],
          template: `<div v-if="modelValue"><slot /><slot name="footer" /></div>`,
        },
        MiniAgentList: {
          name: "MiniAgentList",
          emits: ["switch"],
          template: "<div />",
        },
        Avatar: true,
        "el-button": { template: "<button><slot /></button>" },
        "el-popover": {
          template: `<div><slot name="reference" /><slot /></div>`,
        },
      },
    },
  });
}

describe("agent configuration draft persistence", () => {
  beforeEach(() => {
    mocks.agents.clear();
    mocks.agents.set("agent-a", agent("agent-a", 0.4));
    mocks.agents.set("agent-b", agent("agent-b", 1.2));
    vi.clearAllMocks();
    Object.keys(mocks.updates).forEach((key) => delete mocks.updates[key]);
    Object.keys(mocks.generations).forEach(
      (key) => delete mocks.generations[key]
    );
    mocks.save.mockResolvedValue(undefined);
  });

  it("discards an unsaved nested draft, then saves and reloads parameters and output options", async () => {
    const original = mocks.agents.get("agent-a")!;
    const wrapper = openDialog({
      saveAgent: mocks.save.mockImplementation(
        (data: AgentEditData, options: { agentId: string }) => {
          mocks.agents.set(options.agentId, { ...original, ...data });
        }
      ),
    });
    await flushPromises();
    await wrapper.get("[data-field=temperature]").setValue("0.8");
    await wrapper.get("[data-field=summaryPrompt]").setValue("draft summary");
    expect(original.parameters?.temperature).toBe(0.4);
    expect(original.parameters?.contextCompression?.summaryPrompt).toBe(
      "original"
    );
    await wrapper.get("[data-testid=agent-editor-cancel]").trigger("click");
    expect(mocks.save).not.toHaveBeenCalled();
    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await flushPromises();
    expect(
      (wrapper.get("[data-field=temperature]").element as HTMLInputElement)
        .value
    ).toBe("0.4");
    await wrapper.get("[data-field=temperature]").setValue("0.9");
    await wrapper.get("[data-field=summaryPrompt]").setValue("saved summary");
    await wrapper.get("[data-field=fold]").setValue(true);
    await wrapper
      .get("[data-field=visualGuideline]")
      .setValue("saved guideline");
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    const saved = mocks.save.mock.calls[0][0] as AgentEditData;
    expect(saved.parameters).toMatchObject({
      temperature: 0.9,
      enabledParameters: ["temperature", "maxTokens"],
      contextCompression: { summaryPrompt: "saved summary" },
      contextPostProcessing: original.parameters!.contextPostProcessing,
      custom: original.parameters!.custom,
    });
    expect(saved.defaultToolCallCollapsed).toBe(true);
    expect(saved.visualGuideline).toBe("saved guideline");
    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await flushPromises();
    expect(
      (wrapper.get("[data-field=temperature]").element as HTMLInputElement)
        .value
    ).toBe("0.9");
    expect(
      (wrapper.get("[data-field=fold]").element as HTMLInputElement).checked
    ).toBe(true);
    wrapper.unmount();
  });

  it("uses create initial data as an editable independent draft", async () => {
    const initialData = agent("template", 0.2);
    const wrapper = openDialog({ mode: "create", agent: null, initialData });
    await flushPromises();
    await wrapper.get("[data-field=temperature]").setValue("0.6");
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    const saved = mocks.save.mock.calls[0][0] as AgentEditData;
    expect(saved.parameters?.temperature).toBe(0.6);
    expect(initialData.parameters?.temperature).toBe(0.2);
    expect(saved.parameters?.custom).toEqual(initialData.parameters?.custom);
    wrapper.unmount();
  });

  it("silently saves to the previous agent before loading the next draft", async () => {
    const wrapper = openDialog();
    await flushPromises();
    await wrapper.get("[data-field=temperature]").setValue("0.7");
    wrapper
      .getComponent(MiniAgentList)
      .vm.$emit("switch", mocks.agents.get("agent-b"));
    await flushPromises();
    expect(mocks.save.mock.calls[0][1]).toMatchObject({
      agentId: "agent-a",
      silent: true,
    });
    expect(
      (mocks.save.mock.calls[0][0] as AgentEditData).parameters?.temperature
    ).toBe(0.7);
    expect(
      (wrapper.get("[data-field=temperature]").element as HTMLInputElement)
        .value
    ).toBe("1.2");
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    expect(mocks.save.mock.calls[1][1]).toMatchObject({
      agentId: "agent-b",
    });
    wrapper.unmount();
  });
  it("keeps a rejected versioned draft open and waits for acknowledgement before switching", async () => {
    const wrapper = openDialog();
    await flushPromises();
    await wrapper.get("[data-field=temperature]").setValue("0.95");
    mocks.save.mockRejectedValueOnce(new Error("conflict"));
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0]).toMatchObject({
      repositoryRevision: 3,
      parameters: { temperature: 0.95 },
    });
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    expect(
      (wrapper.get("[data-field=temperature]").element as HTMLInputElement)
        .value
    ).toBe("0.95");
    let accept!: () => void;
    mocks.save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          accept = resolve;
        })
    );
    wrapper
      .getComponent(MiniAgentList)
      .vm.$emit("switch", mocks.agents.get("agent-b"));
    await flushPromises();
    expect(
      (wrapper.get("[data-field=temperature]").element as HTMLInputElement)
        .value
    ).toBe("0.95");
    accept();
    await flushPromises();
    expect(
      (wrapper.get("[data-field=temperature]").element as HTMLInputElement)
        .value
    ).toBe("1.2");
    wrapper.unmount();
  });
  it("refreshes successive collections without losing draft grants or quotas", async () => {
    const original: ChatAgent = {
      ...agent("agent-a", 0.4),
      assetGroups: [{ id: "made", displayName: "手作" }],
      assetCollection: { enabled: true, group: "made", maxCount: 6 },
      assetImageAccess: [
        { group: "made", vision: ["chat"], transcription: [], generation: [] },
      ],
    };
    mocks.agents.set(original.id, original);
    const wrapper = openDialog();
    await flushPromises();
    const form = wrapper
      .getComponent({ name: "AgentEditor" })
      .props("modelValue") as AgentEditData;
    await wrapper.get("[data-field=name]").setValue("草稿");
    form.assetCollection!.maxBytes = 524288;
    form.assetImageAccess![0].generation.push("paint");
    expect(original.assetImageAccess![0].generation).toEqual([]);
    expect(original.assetCollection?.maxBytes).toBeUndefined();
    const assets: NonNullable<ChatAgent["assets"]> = [];
    for (const id of ["one", "two"]) {
      assets.push({ id, type: "image", group: "made", filename: id, path: id });
      mocks.agents.set(original.id, {
        ...original,
        assets: [...assets],
        repositoryRevision: 3 + assets.length,
      });
      await flushPromises();
      expect(form.assets).toEqual(assets);
    }
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0]).toMatchObject({
      name: "草稿",
      repositoryRevision: 5,
      assets,
      assetImageAccess: [
        {
          group: "made",
          vision: ["chat"],
          transcription: [],
          generation: ["paint"],
        },
      ],
      assetCollection: {
        enabled: true,
        group: "made",
        maxCount: 6,
        maxBytes: 524288,
      },
    });
    wrapper.unmount();
  });

  it("revokes only the removed group's grants even when its ID is reused", async () => {
    const group = { id: "made", displayName: "手作" };
    const ungrouped = {
      group: "default",
      vision: [],
      transcription: ["read"],
      generation: [],
    };
    mocks.agents.set("agent-a", {
      ...agent("agent-a", 0.4),
      assetGroups: [group],
      assetCollection: { enabled: true, group: group.id },
      assetImageAccess: [ungrouped, { ...ungrouped, group: group.id }],
    });
    const wrapper = openDialog();
    await flushPromises();
    const form = wrapper
      .getComponent({ name: "AgentEditor" })
      .props("modelValue") as AgentEditData;
    form.assetGroups = [];
    await flushPromises();
    form.assetGroups = [group];
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0].assetCollection?.enabled).toBeFalsy();
    expect(mocks.save.mock.calls[0][0].assetImageAccess).toEqual([ungrouped]);
    wrapper.unmount();
  });

  it("drops a draft grant if a concurrent save removed its target group", async () => {
    const original = agent("agent-a", 0.4);
    mocks.agents.set(original.id, {
      ...original,
      assetGroups: [{ id: "made", displayName: "手作" }],
    });
    const wrapper = openDialog();
    await flushPromises();
    const form = wrapper
      .getComponent({ name: "AgentEditor" })
      .props("modelValue") as AgentEditData;
    form.assetImageAccess = [
      { group: "made", vision: ["chat"], transcription: [], generation: [] },
    ];
    mocks.agents.set(original.id, {
      ...original,
      assetGroups: [],
      repositoryRevision: 4,
    });
    await flushPromises();
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0]).toMatchObject({
      repositoryRevision: 4,
      assetGroups: [],
      assetImageAccess: [],
    });
    wrapper.unmount();
  });

  it("keeps competing channel grants for explicit conflict resolution", async () => {
    const wrapper = openDialog();
    await flushPromises();
    const form = wrapper
      .getComponent({ name: "AgentEditor" })
      .props("modelValue") as AgentEditData;
    const local = {
      group: "default",
      vision: ["mine"],
      transcription: [],
      generation: [],
    };
    form.assetImageAccess = [local];
    mocks.agents.set("agent-a", {
      ...agent("agent-a", 0.4),
      repositoryRevision: 4,
      assetImageAccess: [{ ...local, vision: ["theirs"] }],
    });
    await flushPromises();
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(form.assetImageAccess).toEqual([local]);
    expect(
      wrapper.getComponent({ name: "EditorConflictBar" }).props("conflict")
    ).toMatchObject({
      differences: [{ key: "assetImageAccess", conflict: true }],
    });
    wrapper.unmount();
  });

  it("merges a local name with a model parameter saved by another window", async () => {
    const wrapper = openDialog();
    await flushPromises();
    await wrapper.get("[data-field=name]").setValue("My name");
    mocks.agents.set("agent-a", {
      ...agent("agent-a", 1.8),
      repositoryRevision: 4,
    });
    await flushPromises();
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0]).toMatchObject({
      name: "My name",
      parameters: { temperature: 1.8 },
      repositoryRevision: 4,
    });
    expect(wrapper.emitted("update:visible")).toEqual([[false]]);
    wrapper.unmount();
  });
  it("retains an open draft and its original version when another window updates, then reloads only after confirmation", async () => {
    const wrapper = openDialog();
    await flushPromises();
    await wrapper.get("[data-field=name]").setValue("My draft");
    mocks.agents.set("agent-a", {
      ...agent("agent-a", 1.8),
      name: "Remote",
      repositoryRevision: 4,
    });
    await flushPromises();
    expect(
      (wrapper.get("[data-field=name]").element as HTMLInputElement).value
    ).toBe("My draft");
    expect(wrapper.find("[data-testid=agent-editor-reload]").exists()).toBe(
      true
    );
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.confirm.mockRejectedValueOnce("cancel");
    await wrapper.get("[data-testid=agent-editor-reload]").trigger("click");
    await flushPromises();
    expect(mocks.reload).not.toHaveBeenCalled();
    mocks.confirm.mockResolvedValueOnce("confirm");
    mocks.reload.mockResolvedValueOnce(mocks.agents.get("agent-a"));
    await wrapper.get("[data-testid=agent-editor-reload]").trigger("click");
    await flushPromises();
    expect(mocks.confirm).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({ lockScroll: false })
    );
    expect(
      (wrapper.get("[data-field=name]").element as HTMLInputElement).value
    ).toBe("Remote");
    expect(wrapper.find("[data-testid=agent-editor-reload]").exists()).toBe(
      false
    );
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0].repositoryRevision).toBe(4);
    wrapper.unmount();
  });
  it("detects restored content at the same saved version without replacing the open draft", async () => {
    const wrapper = openDialog();
    await flushPromises();
    mocks.agents.set("agent-a", { ...agent("agent-a", 0.8), name: "Restored" });
    mocks.generations["agent-a"] = 1;
    await flushPromises();
    expect(wrapper.find("[data-testid=agent-editor-reload]").exists()).toBe(
      true
    );
    expect(
      (wrapper.get("[data-field=name]").element as HTMLInputElement).value
    ).toBe("agent-a");
    wrapper.unmount();
  });
  it("retries preset-resource failure with the already created identity and saved version", async () => {
    mocks.save
      .mockImplementationOnce(async (_data, options) => {
        mocks.agents.set(options.agentId, {
          ...agent(options.agentId, 0.4),
          repositoryRevision: 1,
        });
        throw Error("预设资源暂时无法读取");
      })
      .mockResolvedValueOnce(undefined);
    const wrapper = openDialog({
      mode: "create",
      agent: null,
      initialData: agent("template", 0.4),
    });
    await flushPromises();
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    const id = mocks.save.mock.calls[0][1].agentId;
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[1][0].repositoryRevision).toBe(1);
    expect(mocks.save.mock.calls[1][1].agentId).toBe(id);
    expect(wrapper.emitted("update:visible")).toEqual([[false]]);
    wrapper.unmount();
  });
  it("does not close a reopened editor when the previous Agent save finishes", async () => {
    let accept!: () => void;
    mocks.save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          accept = resolve;
        })
    );
    const wrapper = openDialog();
    await flushPromises();
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
    await wrapper.setProps({ visible: false });
    await wrapper.setProps({
      visible: true,
      agent: mocks.agents.get("agent-b"),
    });
    await flushPromises();
    accept();
    await flushPromises();
    expect(wrapper.emitted("update:visible")).toBeUndefined();
    expect(
      (wrapper.get("[data-field=temperature]").element as HTMLInputElement)
        .value
    ).toBe("1.2");
    wrapper.unmount();
  });
});
