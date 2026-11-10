import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, reactive } from "vue";
import TranscriptionWorkbench from "../components/TranscriptionWorkbench.vue";

const mocks = vi.hoisted(() => ({
  store: null as any,
  interaction: null as any,
  importAsset: vi.fn(),
  getBinary: vi.fn(),
  getBasePath: vi.fn(),
  saveResult: vi.fn(),
  openResult: vi.fn(),
}));
vi.mock("../stores/transcriptionStore", () => ({
  useTranscriptionStore: () => mocks.store,
}));
vi.mock("../composables/useTranscriptionManager", () => ({
  useTranscriptionManager: () => ({
    getTranscriptionText: async () => null,
    openTranscriptionResult: mocks.openResult,
  }),
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: {
    importAssetFromPath: mocks.importAsset,
    getAssetBinary: mocks.getBinary,
    getAssetBasePath: mocks.getBasePath,
    convertToAssetProtocol: () => "asset://audio",
  },
}));
vi.mock("@/composables/useFileInteraction", () => ({
  useFileInteraction: (options: any) => {
    mocks.interaction = options;
    return { isDraggingOver: false };
  },
}));
vi.mock("@/composables/useSendToChat", () => ({
  useSendToChat: () => ({ sendToChat: vi.fn() }),
}));
vi.mock("@/composables/useImageViewer", () => ({
  useImageViewer: () => ({ show: vi.fn() }),
}));
vi.mock("@/platform/native/core", () => ({ convertFileSrc: (p: string) => p }));
vi.mock("@/platform/native/dialog", () => ({ open: vi.fn() }));
vi.mock("@/platform/native/browser", () => ({
  getBrowserClipboard: () => ({ writeText: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/components/common/VideoPlayer.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/components/common/AudioPlayer.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/components/common/FileIcon.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/components/common/LlmModelSelector.vue", () => ({
  default: { template: "<div />" },
}));
vi.mock("@/components/common/RichCodeEditor.vue", () => ({
  default: {
    props: ["modelValue"],
    emits: ["update:modelValue"],
    template:
      '<textarea :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
}));
const asset = {
  id: "audio-asset",
  name: "sample.mp3",
  path: "audio/2026-11/audio-asset.mp3",
  type: "audio",
  mimeType: "audio/mpeg",
  importStatus: "complete",
  size: 100,
};
const resultPath = "derived/audio/2026-11/audio-asset/transcription.md";
const task = () => ({
  id: "task",
  assetId: asset.id,
  status: "processing",
  progress: 0,
  resultPath,
  resultText: "",
});
async function workbench() {
  const wrapper = mount(TranscriptionWorkbench, {
    global: {
      stubs: {
        ElButton: defineComponent({ template: "<button><slot /></button>" }),
        ElIcon: { template: "<span><slot /></span>" },
        ElSwitch: true,
        ElDivider: true,
      },
    },
  });
  await mocks.interaction.onPaths(["E:/source/sample.mp3"]);
  await flushPromises();
  return wrapper;
}
beforeEach(() => {
  vi.clearAllMocks();
  const store: any = reactive({
    tasks: [],
    config: { autoStartOnImport: false },
    pendingWorkbenchAssetId: null,
  });
  store.getTaskByAssetId = (id: string) =>
    store.tasks.find((t: any) => t.assetId === id);
  store.submitTask = vi.fn();
  mocks.store = store;
  mocks.importAsset.mockResolvedValue(asset);
  mocks.getBasePath.mockResolvedValue("E:\\isolated assets");
  mocks.getBinary.mockResolvedValue(
    new TextEncoder().encode("Recovered transcript")
  );
  mocks.saveResult.mockImplementation(async (text: string) => ({
    assetId: asset.id,
    revision: "b".repeat(64),
    text,
    info: { path: resultPath, updatedAt: "2026-11-10T00:00:00Z" },
  }));
  mocks.openResult.mockImplementation(async (id: string) => {
    const task = mocks.store.tasks.find((item: any) => item.assetId === id);
    return {
      snapshot: {
        assetId: id,
        revision: "a".repeat(64),
        text:
          task?.status === "completed"
            ? task.resultText || "Recovered transcript"
            : null,
      },
      save: mocks.saveResult,
    };
  });
});
describe("transcription workbench results", () => {
  it("reveals an automatically completed transcript and awaits the revision-bound save", async () => {
    const wrapper = await workbench();
    mocks.store.tasks.push(task());
    await flushPromises();
    Object.assign(mocks.store.tasks[0], {
      status: "completed",
      resultText: "Automatic transcript",
    });
    await flushPromises();
    expect(wrapper.find(".result-container textarea").element).toHaveProperty(
      "value",
      "Automatic transcript"
    );
    await wrapper
      .find(".result-container textarea")
      .setValue("Edited transcript");
    await wrapper.find(".result-header button").trigger("click");
    await flushPromises();
    expect(mocks.saveResult).toHaveBeenCalledWith("Edited transcript");
    wrapper.unmount();
  });
  it("loads the current backend result instead of a cached task path", async () => {
    const wrapper = await workbench();
    mocks.store.tasks.push({ ...task(), status: "completed" });
    await flushPromises();
    expect(mocks.openResult).toHaveBeenCalledWith(asset.id);
    expect(wrapper.find(".result-container textarea").element).toHaveProperty(
      "value",
      "Recovered transcript"
    );
    wrapper.unmount();
  });
  it("reveals the failed automatic task in the result pane", async () => {
    const wrapper = await workbench();
    mocks.store.tasks.push(task());
    await flushPromises();
    Object.assign(mocks.store.tasks[0], {
      status: "error",
      error: "Audio upload timed out",
    });
    await flushPromises();
    expect(wrapper.find(".result-container textarea").element).toHaveProperty(
      "value",
      expect.stringContaining("Audio upload timed out")
    );
    wrapper.unmount();
  });
});

it("keeps edited content when the backend rejects a stale save", async () => {
  const wrapper = await workbench();
  mocks.store.tasks.push({ ...task(), status: "completed" });
  await flushPromises();
  await wrapper.find(".result-container textarea").setValue("Unsaved draft");
  mocks.saveResult.mockRejectedValueOnce(Error("conflict"));
  await wrapper.find(".result-header button").trigger("click");
  await flushPromises();
  expect(wrapper.find(".result-container textarea").element).toHaveProperty(
    "value",
    "Unsaved draft"
  );
  expect(wrapper.find(".result-save-error[role=alert]").exists()).toBe(true);
  wrapper.unmount();
});

it("replaces a system failure message when a retried task completes", async () => {
  const wrapper = await workbench();
  mocks.store.tasks.push({ ...task(), status: "error", error: "temporary" });
  await flushPromises();
  Object.assign(mocks.store.tasks[0], {
    status: "completed",
    resultText: "Retry result",
  });
  await flushPromises();
  expect(wrapper.find(".result-container textarea").element).toHaveProperty(
    "value",
    "Retry result"
  );
  expect(wrapper.find("[role=alert]").exists()).toBe(false);
  wrapper.unmount();
});
it("keeps user edits when a newer task fails and later completes", async () => {
  const wrapper = await workbench();
  mocks.store.tasks.push({
    ...task(),
    status: "completed",
    resultText: "Original",
  });
  await flushPromises();
  await wrapper.find("textarea").setValue("User draft");
  Object.assign(mocks.store.tasks[0], { status: "error", error: "temporary" });
  await flushPromises();
  expect(wrapper.find("textarea").element).toHaveProperty(
    "value",
    "User draft"
  );
  Object.assign(mocks.store.tasks[0], {
    status: "completed",
    resultText: "New result",
  });
  await flushPromises();
  expect(wrapper.find("textarea").element).toHaveProperty(
    "value",
    "User draft"
  );
  expect(wrapper.find("[role=alert]").exists()).toBe(true);
  wrapper.unmount();
});

it("binds the plain-text preview to a backend revision before editing", async () => {
  mocks.importAsset.mockResolvedValueOnce({
    ...asset,
    name: "sample.txt",
    mimeType: "text/plain",
    type: "document",
  });
  const wrapper = await workbench();
  expect(mocks.openResult).toHaveBeenCalledWith(asset.id);
  await wrapper
    .find(".result-container textarea")
    .setValue("Edited text preview");
  await wrapper.find(".result-header button").trigger("click");
  await flushPromises();
  expect(mocks.saveResult).toHaveBeenCalledWith("Edited text preview");
  wrapper.unmount();
});
it("preserves typing that begins while a newer result is being read", async () => {
  const wrapper = await workbench();
  mocks.store.tasks.push({
    ...task(),
    status: "completed",
    resultText: "Original",
  });
  await flushPromises();
  let resolve!: (draft: any) => void;
  const pending = new Promise((done) => {
    resolve = done;
  });
  mocks.openResult.mockReturnValueOnce(pending);
  mocks.store.tasks[0].resultText = "New task result";
  await flushPromises();
  await wrapper.find("textarea").setValue("Typing during read");
  resolve({
    snapshot: {
      assetId: asset.id,
      revision: "c".repeat(64),
      text: "New task result",
    },
    save: vi.fn(),
  });
  await flushPromises();
  expect(wrapper.find("textarea").element).toHaveProperty(
    "value",
    "Typing during read"
  );
  expect(wrapper.find("[role=alert]").exists()).toBe(true);
  wrapper.unmount();
});
