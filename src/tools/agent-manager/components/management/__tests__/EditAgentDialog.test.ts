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

vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: mocks.warning, error: mocks.error },
}));
vi.mock("../../agent-editor/AgentEditor.vue", () => ({
  default: {
    name: "AgentEditor",
    props: ["modelValue"],
    inject: { changeAssets: { from: "agent-update-assets" } },
    template: `<div>
    <button data-action="remove" @click="changeAssets([])">移除</button>
    <input data-field="name" v-model="modelValue.name" />
    <input data-field="temperature" type="number" v-model.number="modelValue.parameters.temperature" />
    <input data-field="summaryPrompt" v-if="modelValue.parameters.contextCompression" v-model="modelValue.parameters.contextCompression.summaryPrompt" />
    <select data-field="tool" v-model="modelValue.toolDisplay.tool">
      <option :value="undefined">跟随全局</option>
      <option value="expanded">展开</option>
      <option value="collapsed">折叠</option>
    </select>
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

  it("undoes nested changes without a write, then saves and reloads parameters and output options", async () => {
    const original = mocks.agents.get("agent-a")!;
    const wrapper = openDialog({
      saveAgent: mocks.save.mockImplementation(
        (data: AgentEditData, options: { agentId: string }) => {
          mocks.agents.set(options.agentId, {
            id: options.agentId,
            createdAt: original.createdAt,
            ...data,
          });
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
    await wrapper.get("[data-testid=agent-editor-undo]").trigger("click");
    await wrapper.get("[data-testid=agent-editor-undo]").trigger("click");
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:visible")).toEqual([[false]]);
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
    const tool = wrapper.get<HTMLSelectElement>("[data-field=tool]");
    expect(tool.element.value).toBe("expanded");
    await tool.setValue("collapsed");
    await wrapper
      .get("[data-field=visualGuideline]")
      .setValue("saved guideline");
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
    await flushPromises();
    const saved = mocks.save.mock.calls[0][0] as AgentEditData;
    expect(saved.parameters).toMatchObject({
      temperature: 0.9,
      enabledParameters: ["temperature", "maxTokens"],
      contextCompression: { summaryPrompt: "saved summary" },
      contextPostProcessing: original.parameters!.contextPostProcessing,
      custom: original.parameters!.custom,
    });
    expect(saved.toolDisplay).toEqual({ tool: "collapsed" });
    expect(saved.defaultToolCallCollapsed).toBeUndefined();
    expect(saved.visualGuideline).toBe("saved guideline");
    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await flushPromises();
    expect(
      (wrapper.get("[data-field=temperature]").element as HTMLInputElement)
        .value
    ).toBe("0.9");
    const reopened = wrapper.get<HTMLSelectElement>("[data-field=tool]");
    expect(reopened.element.value).toBe("collapsed");
    reopened.element.selectedIndex = 0;
    await reopened.trigger("change");
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[1][0].toolDisplay).toBeUndefined();
    expect(
      mocks.save.mock.calls[1][0].defaultToolCallCollapsed
    ).toBeUndefined();
    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await flushPromises();
    expect(
      wrapper.get<HTMLSelectElement>("[data-field=tool]").element.selectedIndex
    ).toBe(0);
    wrapper.unmount();
  });

  it("groups typing and a confirmed preset edit separately and supports redo before closing", async () => {
    const wrapper = openDialog();
    await flushPromises();
    const form = wrapper
      .getComponent({ name: "AgentEditor" })
      .props("modelValue") as AgentEditData;
    const input = wrapper.get("[data-field=name]");
    await input.setValue("edited");
    await input.setValue("edited name");
    await input.trigger("focusout");
    form.presetMessages = [
      {
        id: "msg",
        role: "system",
        parentId: null,
        childrenIds: [],
        status: "complete",
        timestamp: "2026-01-01",
        content: [{ id: "text", type: "text", text: "new" }],
      },
    ];
    form.presetSources = ["worldbook"];
    await flushPromises();
    const undo = wrapper.get("[data-testid=agent-editor-undo]");
    const redo = wrapper.get("[data-testid=agent-editor-redo]");
    await undo.trigger("click");
    expect(form).toMatchObject({
      name: "edited name",
      presetMessages: [],
      presetSources: [],
    });
    await undo.trigger("click");
    expect(form.name).toBe("agent-a");
    await redo.trigger("click");
    await redo.trigger("click");
    expect(form.presetMessages?.[0].id).toBe("msg");
    expect(mocks.save).not.toHaveBeenCalled();
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
    await flushPromises();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save.mock.calls[0][0]).toMatchObject({
      name: "edited name",
      presetMessages: [{ id: "msg" }],
    });
    wrapper.unmount();
  });
  it("undoes a removal and its preset attachment together, then closes without changing the repository", async () => {
    const original = mocks.agents.get("agent-a")!;
    original.assets = [
      {
        entryId: "asset",
        id: "rain",
        path: "assets/rain.png",
        filename: "rain.png",
        type: "image",
      },
    ];
    original.presetMessages = [
      {
        id: "message",
        role: "system",
        content: [],
        parentId: null,
        childrenIds: [],
        status: "complete",
        timestamp: "2026-01-01",
        presetAttachments: [
          { assetId: "rain" },
          {
            assetId: "rain",
            binding: { agentId: "agent-b", entryId: "foreign" },
          },
          {
            assetId: "rain",
            binding: { agentId: original.id, entryId: "asset" },
          },
        ],
      },
    ];
    const wrapper = openDialog();
    await flushPromises();
    const form = wrapper
      .getComponent({ name: "AgentEditor" })
      .props("modelValue") as AgentEditData;
    await wrapper.get("[data-action=remove]").trigger("click");
    expect(form.assets).toEqual([]);
    expect(form.presetMessages?.[0].presetAttachments).toEqual(
      original.presetMessages[0].presetAttachments?.slice(1)
    );
    await wrapper.get("[data-testid=agent-editor-undo]").trigger("click");
    expect(form.assets?.[0].entryId).toBe("asset");
    expect(form.presetMessages?.[0].presetAttachments).toEqual(
      original.presetMessages[0].presetAttachments
    );
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:visible")).toEqual([[false]]);
    expect(mocks.save).not.toHaveBeenCalled();
    wrapper.unmount();
  });
  it("uses create initial data as an editable independent draft", async () => {
    const initialData = agent("template", 0.2);
    const wrapper = openDialog({ mode: "create", agent: null, initialData });
    await flushPromises();
    await wrapper.get("[data-field=temperature]").setValue("0.6");
    await wrapper.get("[data-testid=agent-editor-save]").trigger("click");
    await flushPromises();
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
    await wrapper.get("[data-field=name]").setValue("Updated");
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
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
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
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
  it("refreshes successive collections without losing local edits or quotas", async () => {
    const original: ChatAgent = {
      ...agent("agent-a", 0.4),
      assetGroups: [{ id: "made", displayName: "手作" }],
      assetCollection: { enabled: true, group: "made", maxCount: 6 },
    };
    mocks.agents.set(original.id, original);
    const wrapper = openDialog();
    await flushPromises();
    const form = wrapper
      .getComponent({ name: "AgentEditor" })
      .props("modelValue") as AgentEditData;
    await wrapper.get("[data-field=name]").setValue("草稿");
    form.assetCollection!.maxBytes = 524288;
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
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0]).toMatchObject({
      name: "草稿",
      repositoryRevision: 5,
      assets,
      assetCollection: {
        enabled: true,
        group: "made",
        maxCount: 6,
        maxBytes: 524288,
      },
    });
    wrapper.unmount();
  });

  it("revokes collection when a removed group is recreated with its old name", async () => {
    const group = { id: "made", displayName: "手作" };
    mocks.agents.set("agent-a", {
      ...agent("agent-a", 0.4),
      assetGroups: [group],
      assetCollection: { enabled: true, group: group.id },
    });
    const wrapper = openDialog();
    await flushPromises();
    const form = wrapper
      .getComponent({ name: "AgentEditor" })
      .props("modelValue") as AgentEditData;
    form.assetGroups = [];
    await flushPromises();
    form.assetGroups = [group];
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0].assetCollection?.enabled).toBeFalsy();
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
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0]).toMatchObject({
      name: "My name",
      parameters: { temperature: 1.8 },
      repositoryRevision: 4,
    });
    expect(wrapper.emitted("update:visible")).toEqual([[false]]);
    wrapper.unmount();
  });
  it("merges a locally edited asset description with an asset appended by another window", async () => {
    const asset = {
      entryId: "initial-entry",
      id: "initial",
      type: "image" as const,
      filename: "initial.png",
      path: "initial.png",
      description: "Original",
    };
    const initial = { ...agent("agent-a", 0.4), assets: [asset] };
    mocks.agents.set(initial.id, initial);
    const wrapper = openDialog();
    await flushPromises();
    const form = wrapper
      .getComponent({ name: "AgentEditor" })
      .props("modelValue") as AgentEditData;
    form.assets![0].description = "My description";
    const appended = {
      ...asset,
      entryId: "new-entry",
      id: "new",
      path: "new.png",
    };
    mocks.agents.set(initial.id, {
      ...initial,
      assets: [asset, appended],
      repositoryRevision: 4,
    });
    await flushPromises();
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
    await flushPromises();
    expect(mocks.save.mock.calls[0][0]).toMatchObject({
      repositoryRevision: 4,
      assets: [{ ...asset, description: "My description" }, appended],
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
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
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
    await wrapper.get("[data-field=name]").setValue("Updated");
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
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
    await wrapper.get("[data-field=name]").setValue("Updated");
    await wrapper.get("[data-testid=agent-editor-close]").trigger("click");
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
