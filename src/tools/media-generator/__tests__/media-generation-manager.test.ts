import { builtinSheets } from "../sheetPresets";
import { draftOf, assembleSheet } from "../utils/sheetPlan";
import { describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { fetch as downloadMedia } from "@/platform/native/http";
import { fetchDesktopLlm } from "@/platform/modules/llm-http";
import { useAppSettingsStore } from "@/stores/appSettingsStore";
import type { LlmProfile } from "@/types/llm-profiles";
import type { MediaTask } from "../types";

const { sendRequest, mockProfiles, importAssetFromBytes, desktop } = vi.hoisted(
  () => ({
    sendRequest: vi.fn(),
    importAssetFromBytes: vi.fn(),
    mockProfiles: { value: [] as LlmProfile[] },
    desktop: { available: false },
  })
);

vi.mock("@/platform/core/capabilities", () => ({
  getHostCapability: () => desktop,
}));
vi.mock("@/composables/useLlmRequest", () => ({
  useLlmRequest: () => ({ sendRequest }),
}));
vi.mock("@/composables/useAssetManager", () => ({
  useAssetManager: () => ({
    importAssetFromBytes,
    importAssetFromPath: vi.fn(),
    getAssetBinary: vi.fn(),
  }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ profiles: mockProfiles }),
}));
vi.mock("@/tools/llm-chat/stores/userProfileStore", () => ({
  useUserProfileStore: () => ({ profile: ref(null) }),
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
vi.mock("@/platform/native/core", () => ({ invoke: vi.fn() }));
const saveGeneration = vi.hoisted(() => vi.fn());
vi.mock("@/services/backend-assets-client", () => ({
  galleryAssets: { saveGeneration },
}));
vi.mock("@/platform/native/http", () => ({ fetch: vi.fn() }));
vi.mock("@/platform/modules/llm-http", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/modules/llm-http")>()),
  fetchDesktopLlm: vi.fn(),
}));

import { useMediaGenerationManager } from "../composables/useMediaGenerationManager";
import { useMediaTaskManager } from "../composables/useMediaTaskManager";

const makeTask = (id: string): MediaTask => ({
  id,
  type: "image",
  status: "pending",
  input: {
    prompt: id,
    modelId: "model",
    profileId: "profile",
    params: { prompt: id },
  },
  progress: 0,
  createdAt: Date.now(),
});

describe("media generation queue", () => {
  it("maxConcurrentTasks 限制实际启动数量，并在槽位释放后继续排队任务", async () => {
    const first = makeTask("first");
    const second = makeTask("second");
    const taskManager = useMediaTaskManager();
    taskManager.addTask(first);
    taskManager.addTask(second);

    let releaseFirst!: () => void;
    const firstResponse = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    sendRequest.mockReset();
    sendRequest
      .mockImplementationOnce(async () => {
        await firstResponse;
        return { images: [], videos: [], audios: [] };
      })
      .mockResolvedValue({ images: [], videos: [], audios: [] });

    const manager = useMediaGenerationManager();
    const firstRun = manager.executeGeneration(first, undefined, {
      maxConcurrentTasks: 1,
    });
    const secondRun = manager.executeGeneration(second, undefined, {
      maxConcurrentTasks: 1,
    });

    await Promise.resolve();
    expect(sendRequest).toHaveBeenCalledTimes(1);
    expect(taskManager.getTask(second.id)?.status).toBe("pending");

    releaseFirst();
    await firstRun;
    await secondRun;
    expect(sendRequest).toHaveBeenCalledTimes(2);
    expect(taskManager.getTask(first.id)).toMatchObject({
      status: "error",
      error: "响应中没有媒体资产",
    });
    expect(taskManager.getTask(second.id)).toMatchObject({
      status: "error",
      error: "响应中没有媒体资产",
    });
  });

  it("取消排队任务不会发送请求，并将其状态落为 cancelled", async () => {
    const first = makeTask("cancel-first");
    const second = makeTask("cancel-second");
    const taskManager = useMediaTaskManager();
    taskManager.addTask(first);
    taskManager.addTask(second);

    let releaseFirst!: () => void;
    const firstResponse = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    sendRequest.mockReset();
    sendRequest.mockImplementationOnce(async () => {
      await firstResponse;
      return { images: [], videos: [], audios: [] };
    });

    const manager = useMediaGenerationManager();
    const firstRun = manager.executeGeneration(first, undefined, {
      maxConcurrentTasks: 1,
    });
    const secondRun = manager.executeGeneration(second, undefined, {
      maxConcurrentTasks: 1,
    });
    manager.abortTask(second.id);

    await secondRun;
    expect(sendRequest).toHaveBeenCalledTimes(1);
    expect(taskManager.getTask(second.id)?.status).toBe("cancelled");

    releaseFirst();
    await firstRun;
  });

  it("生成期间通过 onMediaProgress 接收上游轮询进度并刷新任务", async () => {
    const task = makeTask("progress-task");
    const taskManager = useMediaTaskManager();
    taskManager.addTask(task);

    sendRequest.mockReset();
    sendRequest.mockImplementationOnce(async (options: any) => {
      expect(typeof options.onMediaProgress).toBe("function");
      options.onMediaProgress({
        status: "generating",
        progress: 55,
        statusText: "上游生成中...",
      });
      expect(taskManager.getTask(task.id)).toMatchObject({
        status: "processing",
        progress: 55,
        statusText: "上游生成中...",
      });
      options.onMediaProgress({
        status: "generating",
        progress: 55,
        statusText: "上游推进中...",
      });
      expect(taskManager.getTask(task.id)).toMatchObject({
        status: "processing",
        progress: 55,
        statusText: "上游推进中...",
      });
      return { images: [], videos: [], audios: [] };
    });

    const manager = useMediaGenerationManager();
    await manager.executeGeneration(task);

    expect(sendRequest).toHaveBeenCalledTimes(1);
  });

  it("submits both desktop jobs immediately and cancels a backend-queued job", async () => {
    const first = makeTask("desktop-active");
    const second = makeTask("desktop-waiting");
    const taskManager = useMediaTaskManager();
    taskManager.addTask(first);
    taskManager.addTask(second);
    desktop.available = true;
    const manager = useMediaGenerationManager();
    sendRequest.mockReset();
    sendRequest.mockImplementation(async (options) => {
      options.onMediaProgress({
        status: options.prompt === first.id ? "generating" : "queued",
      });
      return new Promise((_, reject) => {
        options.signal.addEventListener(
          "abort",
          () => reject(options.signal.reason),
          { once: true }
        );
      });
    });
    const one = manager.executeGeneration(first, undefined, {
      maxConcurrentTasks: 1,
    });
    const two = manager.executeGeneration(second, undefined, {
      maxConcurrentTasks: 1,
    });
    try {
      expect(sendRequest).toHaveBeenCalledTimes(2);
      expect(taskManager.getTask(first.id)?.status).toBe("processing");
      expect(taskManager.getTask(second.id)?.status).toBe("pending");
      manager.abortTask(second.id);
      await two;
      expect(taskManager.getTask(second.id)?.status).toBe("cancelled");
      expect(taskManager.getTask(first.id)?.status).toBe("processing");
    } finally {
      manager.abortAll();
      await Promise.all([one, two]);
      desktop.available = false;
    }
  });

  it("uses the asset returned by the desktop task without importing it again", async () => {
    const task = makeTask("desktop-result");
    const taskManager = useMediaTaskManager();
    taskManager.addTask(task);
    const asset = { id: "stored-image", type: "image", mimeType: "image/png" };
    importAssetFromBytes.mockClear();
    sendRequest.mockReset();
    sendRequest.mockResolvedValue({
      content: "",
      generatedAssets: { assets: [asset], assetIds: [asset.id] },
    });
    await useMediaGenerationManager().executeGeneration(task);
    expect(taskManager.getTask(task.id)).toMatchObject({
      status: "completed",
      resultAssetIds: [asset.id],
      resultAsset: asset,
    });
    expect(importAssetFromBytes).not.toHaveBeenCalled();
  });

  it("retries a failed download in place and only calls the model once", async () => {
    const task = makeTask("retry-remote-image");
    const taskManager = useMediaTaskManager();
    taskManager.addTask(task);
    const url = "https://cdn.example.test/draw.webp?token=one%2Ftwo";
    const asset = {
      id: "retried-image",
      type: "image",
      mimeType: "image/webp",
    };
    sendRequest.mockReset().mockResolvedValue({
      images: [{ url, mimeType: "image/webp" }],
    });
    vi.mocked(downloadMedia)
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    importAssetFromBytes.mockReset().mockResolvedValue(asset);

    const manager = useMediaGenerationManager();
    await manager.executeGeneration(task);
    expect(taskManager.getTask(task.id)).toMatchObject({
      status: "error",
      mediaAssetRetry: { images: [{ url, mimeType: "image/webp" }] },
    });
    await manager.retryAssetImport(task.id);
    expect(taskManager.getTask(task.id)).toMatchObject({
      status: "error",
      mediaAssetRetry: { images: [{ url }] },
    });
    await manager.retryAssetImport(task.id);
    expect(taskManager.getTask(task.id)).toMatchObject({
      status: "completed",
      error: undefined,
      mediaAssetRetry: undefined,
      resultAssetIds: [asset.id],
    });
    expect(
      vi.mocked(downloadMedia).mock.calls.map(([address]) => address)
    ).toEqual([url, url, url]);
    expect(sendRequest).toHaveBeenCalledOnce();
    expect(importAssetFromBytes).toHaveBeenCalledOnce();
  });

  it("retries desktop downloads through the current proxy with certificate verification", async () => {
    setActivePinia(createPinia());
    const appSettings = useAppSettingsStore();
    const url = "https://model.example.test/result.png";
    const cdn = "https://cdn.example.test/result.png";
    const task = makeTask("desktop-retry-remote");
    const taskManager = useMediaTaskManager();
    taskManager.addTask({
      ...task,
      status: "error",
      mediaAssetRetry: { images: [{ url }], videos: [], audios: [] },
    });
    vi.mocked(downloadMedia).mockClear();
    sendRequest.mockClear();
    vi.mocked(fetchDesktopLlm)
      .mockRejectedValueOnce(new Error("certificate error"))
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: cdn } })
      )
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    importAssetFromBytes.mockReset().mockResolvedValue({ id: "retried" });

    desktop.available = true;
    try {
      const manager = useMediaGenerationManager();
      appSettings.settings.proxy = { mode: "none", customUrl: "" };
      await manager.retryAssetImport(task.id);
      expect(taskManager.getTask(task.id)?.status).toBe("error");

      appSettings.settings.proxy = {
        mode: "custom",
        customUrl: "http://127.0.0.1:7890",
      };
      await manager.retryAssetImport(task.id);
      expect(taskManager.getTask(task.id)).toMatchObject({
        status: "completed",
        resultAssetIds: ["retried"],
      });
      expect(
        vi
          .mocked(fetchDesktopLlm)
          .mock.calls.map(([address, , settings]) => [
            address,
            settings.proxy,
            settings.relaxIdCerts,
          ])
      ).toEqual([
        [url, { mode: "none", customUrl: "" }, false],
        [url, appSettings.settings.proxy, false],
        [cdn, appSettings.settings.proxy, false],
      ]);
      expect(downloadMedia).not.toHaveBeenCalled();
      expect(sendRequest).not.toHaveBeenCalled();
    } finally {
      desktop.available = false;
    }
  });

  it("uses the selected channel's transparency mode without changing the saved format", () => {
    const sheetPlan = draftOf(builtinSheets[0]);
    sheetPlan.background = "transparent";
    const options = {
      prompt: "猫头鹰",
      profileId: "profile",
      modelId: "model",
      background: "opaque",
      outputFormat: "jpeg",
      sheetPlan,
    };
    const manager = useMediaGenerationManager();
    const build = (
      transparency: "parameter" | "prompt" | "native" | "unsupported"
    ) => {
      mockProfiles.value = [
        {
          id: "profile",
          models: [
            {
              id: "model",
              mediaGenParams: {
                transparency,
                background: {
                  supported: true,
                  options: [{ label: "自动", value: "auto" }],
                },
                outputFormat: { supported: true },
              },
            },
          ],
        },
      ] as typeof mockProfiles.value;
      return manager.buildTask(options, "image").input;
    };
    try {
      expect(build("parameter").params).toMatchObject({
        background: "transparent",
        outputFormat: "png",
      });
      expect(build("prompt").params).toMatchObject({
        background: "auto",
        outputFormat: "png",
      });
      expect(build("native").params.background).toBeUndefined();
      expect(() => build("unsupported")).toThrow(/纯色底/);
      expect(options.outputFormat).toBe("jpeg");
    } finally {
      mockProfiles.value = [];
    }
  });

  it("sends a single assembled prompt and keeps an independent sheet record with each image", async () => {
    const manager = useMediaGenerationManager(),
      sheetPlan = draftOf(builtinSheets[0]);
    const prompt = "冬天";
    const preview = assembleSheet(prompt, sheetPlan);
    const task = manager.buildTask(
      { prompt, profileId: "profile", modelId: "model", n: 2, sheetPlan },
      "image"
    );
    sheetPlan.cells[0].name = "改名";
    useMediaTaskManager().addTask(task);
    sendRequest.mockReset().mockResolvedValue({
      images: [{ b64_json: "AQID" }, { b64_json: "BAUG" }],
    });
    saveGeneration.mockClear();
    importAssetFromBytes
      .mockReset()
      .mockResolvedValueOnce({ id: "one", type: "image" })
      .mockResolvedValueOnce({ id: "two", type: "image" });
    await manager.executeGeneration(task);
    expect(sendRequest).toHaveBeenCalledOnce();
    const [request, output] = sendRequest.mock.calls[0];
    expect(request).toMatchObject({ prompt: preview, n: 2 });
    expect(request.sheetPlan).toBeUndefined();
    expect(request.editablePrompt).toBeUndefined();
    expect(task.input.params.sheetPlan).toBeUndefined();
    expect(output.sheetPlan.cells[0].name).toBe("探头");
    for (const id of ["one", "two"])
      expect(saveGeneration).toHaveBeenCalledWith(
        id,
        expect.objectContaining({
          prompt: preview,
          editablePrompt: prompt,
          sheetPlan: task.input.sheetPlan,
        })
      );
  });
  it("imports encoded image results with their returned MIME-derived extension", async () => {
    const task = makeTask("webp-result");
    const taskManager = useMediaTaskManager();
    taskManager.addTask(task);
    sendRequest.mockReset();
    sendRequest.mockResolvedValue({
      images: [{ b64_json: "AQID", mimeType: "image/webp" }],
    });
    importAssetFromBytes.mockReset();
    importAssetFromBytes.mockResolvedValue({
      id: "webp-asset",
      type: "image",
      mimeType: "image/webp",
      size: 3,
    });
    await useMediaGenerationManager().executeGeneration(task);
    expect(importAssetFromBytes).toHaveBeenCalledWith(
      expect.any(ArrayBuffer),
      "generated-webp-result-0.webp",
      expect.objectContaining({ sourceModule: "media-generator" })
    );
    expect(saveGeneration).toHaveBeenCalledWith(
      "webp-asset",
      expect.objectContaining({ prompt: task.input.prompt })
    );
    expect(taskManager.getTask(task.id)).toMatchObject({
      status: "completed",
      resultAssetIds: ["webp-asset"],
    });
  });
});
