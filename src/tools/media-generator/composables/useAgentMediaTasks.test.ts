// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mount, flushPromises, type VueWrapper } from "@vue/test-utils";
import { defineComponent } from "vue";
import type { ToolTaskSnapshot } from "@/shared/runtime/tools";
import { useAgentMediaTasks } from "./useAgentMediaTasks";

const mocks = vi.hoisted(() => ({
  history: vi.fn(),
  read: vi.fn(),
  cancel: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  getAsset: vi.fn(),
  readText: vi.fn(),
}));
vi.mock("@/services/backend-tools-client", () => ({
  backendToolsClient: {
    taskHistory: mocks.history,
    read: mocks.read,
    cancel: mocks.cancel,
  },
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: {
    getAssetById: mocks.getAsset,
    getAssetBasePath: async () => "assets",
  },
}));
vi.mock("@/utils/configManager", () => ({
  createConfigManager: () => ({ load: mocks.load, save: mocks.save }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/platform/native/fs", () => ({ readTextFile: mocks.readText }));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));

let wrapper: VueWrapper | undefined;
let tasks: ReturnType<typeof useAgentMediaTasks>;
let snapshots: ToolTaskSnapshot[];
function snapshot(
  id: string,
  status: ToolTaskSnapshot["status"] = "running"
): ToolTaskSnapshot {
  return {
    id,
    operationId: id,
    toolId: "media-generator:agent",
    method: "generate_image",
    status,
    createdAt: 1,
    updatedAt: 2,
    requestSummary: { 提示词: "summary", 模型: "Model" },
    progress: { value: 0.4, message: "generating" },
  };
}
async function open() {
  wrapper = mount(
    defineComponent({
      setup() {
        tasks = useAgentMediaTasks();
        return () => null;
      },
    })
  );
  await flushPromises();
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  snapshots = [snapshot("running")];
  mocks.load.mockResolvedValue({ hiddenTaskIds: [] });
  mocks.save.mockResolvedValue(undefined);
  mocks.history.mockImplementation(async () => ({
    tasks: snapshots.map(({ result: _result, ...summary }) => summary),
  }));
  mocks.read.mockImplementation(async (id: string) => ({
    snapshot: snapshots.find((task) => task.id === id),
  }));
  mocks.getAsset.mockResolvedValue(null);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.useRealTimers();
});

it("identifies a unified video job alongside older image receipts", async () => {
  snapshots.push({
    ...snapshot("video"),
    method: "generate",
    requestSummary: { 媒体类型: "视频" },
  });
  await open();
  expect(tasks.tasks.value.map((task) => task.type).sort()).toEqual([
    "image",
    "video",
  ]);
});

it("follows backend progress and resolves completed assets with full editable generation metadata", async () => {
  await open();
  expect(tasks.tasks.value[0]).toMatchObject({
    backendTaskId: "running",
    status: "processing",
    progress: 40,
  });
  const fullPrompt = "p".repeat(700);
  mocks.getAsset.mockResolvedValue({
    id: "image",
    type: "image",
    path: "image.png",
    metadata: { derived: { generation: { path: "generation.json" } } },
  });
  mocks.readText.mockResolvedValue(
    JSON.stringify({
      prompt: fullPrompt,
      modelId: "image-model",
      negativePrompt: "blur",
      params: { profileId: "profile", seed: 42 },
    })
  );
  snapshots = [
    {
      ...snapshots[0],
      status: "completed",
      updatedAt: 3,
      result: { assetIds: ["image"] },
    },
  ];
  await vi.advanceTimersByTimeAsync(2000);
  expect(tasks.tasks.value[0]).toMatchObject({
    status: "completed",
    resultAssetIds: ["image"],
    resultAssets: [{ id: "image" }],
    inputComplete: true,
    input: {
      prompt: fullPrompt,
      modelId: "image-model",
      profileId: "profile",
      negativePrompt: "blur",
      params: { seed: 42 },
    },
  });
  expect(mocks.readText).toHaveBeenCalledWith("assets/generation.json");
  mocks.read.mockClear();
  await tasks.refresh();
  expect(mocks.read).not.toHaveBeenCalled();
});

it("loads older generation history, skips query methods, and continues following old active tasks", async () => {
  const recent = snapshot("recent", "completed");
  const old = snapshot("old");
  const cursor = { createdAt: 1, id: "recent" };
  snapshots = [recent, old];
  mocks.history.mockImplementation(async ({ before }) =>
    before
      ? { tasks: [old] }
      : {
          tasks: [recent, { ...snapshot("query"), method: "list_models" }],
          next: cursor,
        }
  );
  await open();
  expect(tasks.tasks.value.map((task) => task.id)).toEqual(["recent", "old"]);
  expect(mocks.history).toHaveBeenCalledWith({
    toolId: "media-generator:agent",
    limit: 100,
    before: cursor,
  });
  snapshots[1] = { ...old, status: "cancelled", updatedAt: 4 };
  await tasks.refresh();
  expect(tasks.tasks.value.find((task) => task.id === "old")?.status).toBe(
    "cancelled"
  );
});

it("keeps tasks usable after asset deletion and retries history loading after failure", async () => {
  snapshots = [
    {
      ...snapshot("completed", "completed"),
      result: { assetIds: ["deleted", "available"] },
    },
  ];
  mocks.history.mockRejectedValueOnce(Error("offline"));
  mocks.getAsset.mockImplementation(async (id) => {
    if (id === "deleted") throw Error("missing");
    return { id, metadata: {} };
  });
  await open();
  expect(tasks.error.value).toBe("offline");
  await tasks.refresh();
  expect(tasks.error.value).toBe("");
  expect(tasks.tasks.value[0]).toMatchObject({
    status: "completed",
    resultAssets: [{ id: "available" }],
  });
  expect(tasks.tasks.value[0].inputComplete).toBeUndefined();
});

it("cancels at the backend and retains removed-row preferences when reopening the list", async () => {
  mocks.cancel.mockImplementation(async (id) => {
    snapshots = snapshots.map((task) =>
      task.id === id ? { ...task, status: "cancelled", updatedAt: 3 } : task
    );
  });
  await open();
  await tasks.cancel("running");
  expect(mocks.cancel).toHaveBeenCalledWith("running");
  expect(tasks.tasks.value[0].status).toBe("cancelled");
  await tasks.remove(["running"]);
  expect(mocks.save).toHaveBeenCalledWith({ hiddenTaskIds: ["running"] });
  expect(tasks.tasks.value).toEqual([]);
  wrapper!.unmount();
  mocks.load.mockResolvedValue({ hiddenTaskIds: ["running"] });
  await open();
  expect(tasks.tasks.value).toEqual([]);
  expect(snapshots[0].status).toBe("cancelled");
});

it("shares updates and removals between the workbench and task tab until the last list closes", async () => {
  await open();
  const first = wrapper!;
  const firstTasks = tasks;
  await open();
  expect(mocks.history).toHaveBeenCalledTimes(1);
  first.unmount();
  snapshots = [{ ...snapshots[0], status: "completed", updatedAt: 3 }];
  await vi.advanceTimersByTimeAsync(2000);
  expect(tasks.tasks.value[0].status).toBe("completed");
  await tasks.remove(["running"]);
  expect(firstTasks.tasks.value).toEqual([]);
  wrapper!.unmount();
  wrapper = undefined;
  mocks.history.mockClear();
  await vi.advanceTimersByTimeAsync(2000);
  expect(mocks.history).not.toHaveBeenCalled();
});
