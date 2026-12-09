vi.mock("@/services/backend-assets-client", () => ({ invokeAsset: vi.fn() }));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reactive } from "vue";
import { DEFAULT_SETTINGS } from "@/shared/chat/default-settings";
import { normalizeTranscriptionSettings } from "@/shared/transcription/settings";

const mocks = vi.hoisted(() => ({
  addTask: vi.fn(),
  deleteTranscription: vi.fn(),
  getAssetById: vi.fn(),
  getProfileById: vi.fn(),
  getTaskByAssetId: vi.fn(),
  settings: {
    value: {
      modelPreferences: { defaultModel: "profile:model" },
      transcription: {
        enabled: false,
        strategy: "smart",
        smartPrioritizeTranscription: true,
        forceTranscriptionAfter: 10,
        timeout: 120,
      },
    },
  },
}));

vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: { value: null } }),
}));

vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: { getAssetById: mocks.getAssetById },
}));

vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ getProfileById: mocks.getProfileById }),
}));

vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: vi.fn() }),
}));

vi.mock("../../input/useChatInputManager", () => ({
  useChatInputManager: () => ({ attachments: { value: [] } }),
}));

vi.mock("../../settings/useChatSettings", () => ({
  useChatSettings: () => ({ settings: mocks.settings }),
}));

vi.mock("@/tools/transcription/composables/useTranscriptionManager", () => ({
  useTranscriptionManager: () => ({
    deleteTranscription: mocks.deleteTranscription,
  }),
}));

vi.mock("@/tools/transcription/transcription.registry", () => ({
  transcriptionRegistry: {
    addTask: mocks.addTask,
    getTranscriptionText: vi.fn(),
    cancelTask: vi.fn(),
  },
}));

vi.mock("@/tools/transcription/stores/transcriptionStore", () => ({
  useTranscriptionStore: () => ({ getTaskByAssetId: mocks.getTaskByAssetId }),
}));

vi.mock("@/tools/transcription/result-state", () => ({
  openTranscriptionResult: vi.fn(),
}));

vi.mock("@/utils/docxParser", () => ({
  isDocxAssetLike: () => false,
}));

vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));

vi.mock("@/platform/native/events", () => ({ listen: vi.fn() }));
vi.mock("@/platform/native/core", () => ({ invoke: vi.fn() }));

import { useTranscriptionManager } from "../useTranscriptionManager";

const imageAsset = {
  id: "image-1",
  type: "image",
  name: "image.png",
  mimeType: "image/png",
  path: "C:/files/image.png",
  metadata: {
    derived: {
      transcription: {
        path: "C:/files/image.transcription.txt",
      },
    },
  },
} as any;

describe("useTranscriptionManager - total enable switch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settings.value.transcription.enabled = false;
    mocks.getTaskByAssetId.mockReturnValue(undefined);
    mocks.getProfileById.mockReturnValue({
      id: "profile",
      models: [{ id: "model", capabilities: { vision: true } }],
    });
  });

  it("does not use an existing transcription when disabled", () => {
    const manager = useTranscriptionManager();

    expect(
      manager.computeWillUseTranscription(imageAsset, "model-1", "profile-1")
    ).toBe(false);
    expect(
      manager.checkTranscriptionNecessity(imageAsset, "model-1", "profile-1")
    ).toBe(false);
  });

  it("does not create or wait for transcription tasks when disabled", async () => {
    const manager = useTranscriptionManager();
    const assets = [imageAsset];

    const updatedAssets = await manager.ensureTranscriptions(
      assets,
      "model-1",
      "profile-1",
      new Set([imageAsset.id])
    );

    expect(updatedAssets).toEqual(new Map([[imageAsset.id, imageAsset]]));
    expect(mocks.getAssetById).not.toHaveBeenCalled();
    expect(mocks.addTask).not.toHaveBeenCalled();
  });
});

it("uses a completed in-memory result before attachment metadata has refreshed", () => {
  mocks.settings.value.transcription.enabled = true;
  mocks.getProfileById.mockReturnValue({
    id: "profile",
    models: [{ id: "model", capabilities: { vision: true } }],
  });
  mocks.getTaskByAssetId.mockReturnValue({
    status: "completed",
    resultPath: "saved.md",
  });
  expect(
    useTranscriptionManager().computeWillUseTranscription(
      { ...imageAsset, metadata: {} },
      "model",
      "profile"
    )
  ).toBe(true);
  mocks.getTaskByAssetId.mockReturnValue(undefined);
});
it("uses the configured reference model when no explicit chat model is supplied", () => {
  mocks.settings.value.transcription.enabled = true;
  mocks.getTaskByAssetId.mockReturnValue(undefined);
  mocks.getProfileById.mockReturnValue({
    id: "profile",
    models: [{ id: "model", capabilities: { vision: true } }],
  });
  expect(
    useTranscriptionManager().checkTranscriptionNecessity(imageAsset)
  ).toBe(false);
  expect(
    useTranscriptionManager().computeWillUseTranscription(
      { ...imageAsset, metadata: {} },
      "",
      ""
    )
  ).toBe(false);
});

it("forwards chat deletion with its original result draft to the shared background command", async () => {
  const draft = {
    snapshot: {
      assetId: "image-1",
      revision: "a".repeat(64),
      text: "original",
    },
    save: vi.fn(),
    remove: vi.fn(),
  };
  mocks.deleteTranscription.mockResolvedValueOnce(undefined);
  await useTranscriptionManager().deleteTranscription("image-1", draft);
  expect(mocks.deleteTranscription).toHaveBeenCalledWith("image-1", draft);
});

it.each(["image", "audio", "video", "document"] as const)(
  "submits %s transcription with a detached snapshot of reactive chat settings",
  async (kind) => {
    const settings = reactive(structuredClone(DEFAULT_SETTINGS));
    settings.transcription.repetitionConfig!.whitelist = ["allowed phrase"];
    settings.transcription.refusalKeywords = ["custom refusal"];
    settings.transcription[kind].modelIdentifier = "saved:chosen";
    Object.assign(settings.transcription.image, {
      enableSlicer: true,
      slicerConfig: { minCutHeight: 480 },
    });
    Object.assign(mocks.settings, { value: settings });
    mocks.addTask.mockResolvedValueOnce({ id: "accepted" });
    const asset = { ...imageAsset, id: `reactive-${kind}`, type: kind };
    await expect(useTranscriptionManager().addTask(asset)).resolves.toEqual({
      id: "accepted",
    });
    const config = mocks.addTask.mock.lastCall![1];
    expect(mocks.addTask.mock.lastCall![0]).toBe(asset);
    expect(normalizeTranscriptionSettings(config, true)).toEqual(config);
    expect(structuredClone(config)).toEqual(config);
    expect(config[kind].modelIdentifier).toBe("saved:chosen");
    expect(config.repetitionConfig.whitelist).toEqual(["allowed phrase"]);
    expect(config.refusalKeywords).toEqual(["custom refusal"]);
    settings.transcription.repetitionConfig!.whitelist!.push("later edit");
    settings.transcription.refusalKeywords!.push("later refusal");
    expect(config.repetitionConfig.whitelist).toEqual(["allowed phrase"]);
    expect(config.refusalKeywords).toEqual(["custom refusal"]);
    await useTranscriptionManager().addTask(asset, {
      modelId: "explicit:chosen",
      additionalPrompt: "extra instructions",
      enableRepetitionDetection: false,
    });
    expect(mocks.addTask.mock.lastCall![1]).toMatchObject({
      [kind]: { modelIdentifier: "explicit:chosen" },
      additionalPrompt: "extra instructions",
      enableRepetitionDetection: false,
    });
  }
);
