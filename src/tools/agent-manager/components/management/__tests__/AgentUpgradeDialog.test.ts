import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AgentUpgradeDialog from "../AgentUpgradeDialog.vue";

// Protect actual file-import/confirm behavior, including target identity and save failures.
const mocks = vi.hoisted(() => ({
  preflight: vi.fn(),
  submit: vi.fn(),
  loadAgents: vi.fn(),
  loadWorldbooks: vi.fn(),
  loadAgentDetails: vi.fn(),
  invoke: vi.fn(),
  open: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../../../stores/agentStore", () => ({
  useAgentStore: () => ({
    preflightImportAgents: mocks.preflight,
    loadAgents: mocks.loadAgents,
    loadAgentDetails: mocks.loadAgentDetails,
  }),
}));
vi.mock("@/tools/st-worldbook-manager/stores/worldbookStore", () => ({
  useWorldbookStore: () => ({
    worldbooks: [],
    loadWorldbooks: mocks.loadWorldbooks,
  }),
}));
vi.mock("@/platform/native/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../../services/agentImportClient", () => ({
  importAgentsInBackground: mocks.submit,
}));
vi.mock("@/platform/native/dialog", () => ({ open: mocks.open }));
vi.mock("@/platform/native/fs", () => ({
  readFile: async () => new Uint8Array([1]),
  readDir: vi.fn(),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: mocks.success, warning: mocks.warning },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: mocks.error }),
}));
vi.mock("@/tools/st-worldbook-manager/services/worldbookImportService", () => ({
  normalizeWorldbook: (value: unknown) => value,
}));

vi.mock("@/platform", () => ({ showOpenDialog: mocks.open }));
vi.mock("@/platform/native/events", () => ({
  listen: async () => () => undefined,
}));
vi.mock("@/platform/native/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => undefined }),
}));

const stubs = {
  BaseDialog: {
    template: '<div><slot /><footer><slot name="footer" /></footer></div>',
  },
  DropZone: { template: '<div><slot :dragging="false" /></div>' },
  "el-input": {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template: `<textarea :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
  },
  "el-button": {
    props: ["disabled"],
    template: '<button :disabled="disabled"><slot /></button>',
  },
  "el-radio-group": {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template: `<select aria-label="strategy" :value="modelValue" @change="$emit('update:modelValue', $event.target.value)"><slot /></select>`,
  },
  "el-radio-button": {
    props: ["value"],
    template: '<option :value="value">{{ value }}</option>',
  },
  "el-icon": true,
  "el-tag": true,
};
const current = {
  id: "target",
  name: "Current",
  icon: "current-avatar.png",
  profileId: "local-profile",
  modelId: "local-model",
  parameters: {},
  repositoryRevision: 4,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.invoke.mockResolvedValue(undefined);
  mocks.submit.mockResolvedValue({ saved: [], failed: [] });
  mocks.open.mockResolvedValue("C:/package.zip");
  mocks.loadAgentDetails.mockResolvedValue(current);
  mocks.preflight.mockResolvedValue({
    agents: [
      {
        id: "source",
        name: "Incoming",
        icon: "assets/avatar.png",
        parameters: {},
        assets: [
          {
            id: "picture",
            path: "assets/images/picture.png",
            thumbnailPath: "assets/thumbs/picture.png",
          },
        ],
      },
    ],
    assets: {
      source: {
        "assets/avatar.png": new Uint8Array([1]).buffer,
        "assets/images/picture.png": new Uint8Array([2]).buffer,
        "assets/thumbs/picture.png": new Uint8Array([3]).buffer,
      },
    },
  });
});

async function openPackage(strategy = "merge") {
  const wrapper = mount(AgentUpgradeDialog, {
    props: { visible: true, agent: current as any },
    global: { stubs, directives: { loading: {} } },
  });
  await wrapper.find('select[aria-label="strategy"]').setValue(strategy);
  await wrapper
    .findAll("button")
    .find((button) => button.text() === "选择文件")!
    .trigger("click");
  await flushPromises();
  return wrapper;
}

describe("agent package upgrades", () => {
  it.each(["merge", "overwrite"])(
    "captures %s target revision and input without applying save policy in the window",
    async (strategy) => {
      const wrapper = await openPackage(strategy);
      try {
        await wrapper.find("footer button:last-child").trigger("click");
        await flushPromises();
        expect(mocks.submit).toHaveBeenCalledOnce();
        expect(mocks.submit.mock.calls[0][0]).toMatchObject([
          {
            mode: strategy,
            target: { id: "target", revision: 4 },
            config: {
              name: "Incoming",
              icon: "assets/avatar.png",
              assets: [
                {
                  path: "assets/images/picture.png",
                  thumbnailPath: "assets/thumbs/picture.png",
                },
              ],
            },
            assets: { "assets/avatar.png": expect.any(ArrayBuffer) },
            worldbooks: [],
          },
        ]);
        expect(mocks.success).toHaveBeenCalledOnce();
        expect(wrapper.emitted("upgraded")).toHaveLength(1);
        expect(mocks.loadAgents).toHaveBeenCalledOnce();
      } finally {
        wrapper.unmount();
      }
    }
  );
  it("keeps the dialog open on failure and waits for durable acceptance before emitting success", async () => {
    const wrapper = await openPackage();
    try {
      let reject!: (error: Error) => void;
      mocks.submit.mockImplementationOnce(
        () =>
          new Promise((_resolve, fail) => {
            reject = fail;
          })
      );
      await wrapper.find("footer button:last-child").trigger("click");
      await flushPromises();
      expect(mocks.success).not.toHaveBeenCalled();
      expect(wrapper.emitted("upgraded")).toBeUndefined();
      reject(Error("disk full"));
      await flushPromises();
      expect(mocks.error).toHaveBeenCalled();
      expect(mocks.success).not.toHaveBeenCalled();
      expect(wrapper.emitted("upgraded")).toBeUndefined();
    } finally {
      wrapper.unmount();
    }
  });
  it("detaches a switched target from a late completion without cancelling the accepted task", async () => {
    const wrapper = await openPackage();
    try {
      let finish!: (value: unknown) => void;
      mocks.submit.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      await wrapper.find("footer button:last-child").trigger("click");
      await flushPromises();
      await wrapper.setProps({ agent: { ...current, id: "other" } as any });
      finish({ saved: [], failed: [] });
      await flushPromises();
      expect(mocks.success).not.toHaveBeenCalled();
      expect(wrapper.emitted("upgraded")).toBeUndefined();
      expect(mocks.loadAgents).toHaveBeenCalledOnce();
    } finally {
      wrapper.unmount();
    }
  });
});

it("imports a pathless dropped YAML file through the real DropZone without a path warning", async () => {
  const wrapper = mount(AgentUpgradeDialog, {
    props: { visible: true, agent: current as any },
    global: {
      stubs: { ...stubs, DropZone: false },
      directives: { loading: {} },
    },
  });
  try {
    await flushPromises();
    const content =
      "type: AIO_Agent_Export\nagents:\n  - name: Dropped\n    modelId: ''\n";
    const file = new File([content], "test.agent.yaml", { type: "text/yaml" });
    // jsdom File lacks text(); the native renderer supplies it.
    Object.defineProperty(file, "text", { value: async () => content });
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { files: [file], getData: () => "" },
    });
    wrapper.get(".drop-zone").element.dispatchEvent(event);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 80));
    await flushPromises();
    expect(wrapper.get("textarea").element.value).toBe(content);
    expect(mocks.warning).not.toHaveBeenCalled();
    await wrapper.find("footer button:last-child").trigger("click");
    await flushPromises();
    expect(mocks.submit).toHaveBeenCalledOnce();
    expect(mocks.submit.mock.calls[0][0][0].config).toMatchObject({
      name: "Dropped",
      modelId: "",
    });
  } finally {
    wrapper.unmount();
  }
});

it("requires a source choice and submits that role with its own resources and books", async () => {
  mocks.preflight.mockResolvedValueOnce({
    agents: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
    assets: { a: {}, b: { "avatar.png": new Uint8Array([2]).buffer } },
    bundledWorldbooks: { b: [{ name: "B lore", content: { entries: {} } }] },
  });
  const wrapper = mount(AgentUpgradeDialog, {
    props: { visible: true, agent: current as any },
    global: {
      stubs: {
        ...stubs,
        ElSelect: {
          props: ["modelValue"],
          emits: ["update:modelValue"],
          template: `<select data-source-picker @change="$emit('update:modelValue',Number($event.target.value))"><slot /></select>`,
        },
        ElOption: {
          props: ["value", "label"],
          template: `<option :value="value">{{label}}</option>`,
        },
      },
      directives: { loading: {} },
    },
  });
  try {
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "选择文件")!
      .trigger("click");
    await flushPromises();
    const confirm = wrapper.get("footer button:last-child");
    expect(confirm.attributes("disabled")).toBeDefined();
    await wrapper.get('select[data-source-picker]').setValue("1");
    await confirm.trigger("click");
    await flushPromises();
    expect(mocks.submit.mock.calls[0][0]).toMatchObject([
      {
        config: { name: "B" },
        assets: { "avatar.png": expect.any(ArrayBuffer) },
        worldbooks: [{ name: "B lore" }],
        target: { id: "target", revision: 4 },
      },
    ]);
  } finally {
    wrapper.unmount();
  }
});
