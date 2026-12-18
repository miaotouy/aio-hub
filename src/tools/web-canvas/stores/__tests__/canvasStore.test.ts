// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useCanvasStore } from "../canvasStore";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  read: vi.fn(),
  execute: vi.fn(),
  templates: vi.fn(),
  confirm: vi.fn(),
  metadata: vi.fn(),
}));
vi.mock("@/services/backend-canvas-projects-client", () => ({
  backendCanvasProjectsClient: { ...mocks, gitStatus: async () => [] },
}));
vi.mock("@/services/backend-canvas-files-client", () => ({
  backendCanvasFilesClient: { state: async () => ({ files: [] }) },
}));
vi.mock("@/platform/native/events", () => ({ listen: async () => () => {} }));
vi.mock("@/platform/native/shell", () => ({ Command: {} }));
vi.mock("@vueuse/core", async () => {
  const { ref } = await import("vue");
  return { useLocalStorage: (_: unknown, initial: unknown) => ref(initial) };
});
vi.mock("../../composables/useCanvasStorage", () => ({
  useCanvasStorage: () => ({ readCanvasMetadata: mocks.metadata }),
}));
vi.mock("../../composables/useCanvasErrors", () => ({
  useCanvasErrors: () => ({ markErrorsAsStale: () => {} }),
}));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: mocks.confirm } }));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { warning: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({
    wrapAsync: async (fn: () => unknown) => {
      try {
        return await fn();
      } catch {
        return null;
      }
    },
  }),
}));
const id = "cp_20261109_abc123",
  metadata = {
    id,
    name: "Created",
    createdAt: 100,
    updatedAt: 100,
    basePath: id,
    entryFile: "index.html",
  };
const template = {
  id: "blank",
  key: "builtin:blank",
  name: "Blank",
  description: "",
  version: "1",
  category: "basic" as const,
  source: "builtin" as const,
  entryFile: "index.html",
  revision: "selected",
};
const catalog = { projects: [], revision: "catalog", issues: [], recovery: [] };
beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
  mocks.metadata.mockResolvedValue(metadata);
  mocks.list.mockResolvedValue(catalog);
  mocks.confirm.mockResolvedValue("confirm");
});
it("retries an uncertain creation with its original operation and draft, and returns accepted metadata even when list refresh fails", async () => {
  const store = useCanvasStore();
  mocks.execute
    .mockRejectedValueOnce(new Error("transport disconnected"))
    .mockResolvedValueOnce({ canvasId: id, deleted: false, metadata });
  await expect(store.createCanvas("Original", template)).rejects.toThrow(
    "transport disconnected"
  );
  expect(store.pendingCreation).toMatchObject({
    name: "Original",
    templateRevision: "selected",
  });
  mocks.list.mockRejectedValue(new Error("refresh disconnected"));
  expect(
    await store.createCanvas("New title", { ...template, revision: "new" })
  ).toEqual(metadata);
  expect(mocks.execute.mock.calls[1]).toEqual(mocks.execute.mock.calls[0]);
  expect(store.pendingCreation).toBeNull();
});
it("releases the pending draft after a known rejected task so an explicit next attempt can select a refreshed template", async () => {
  const store = useCanvasStore();
  mocks.execute
    .mockRejectedValueOnce(
      Object.assign(new Error("template changed"), {
        taskSnapshot: { status: "failed" },
      })
    )
    .mockResolvedValueOnce({ canvasId: id, deleted: false, metadata });
  await expect(store.createCanvas("First", template)).rejects.toThrow(
    "template changed"
  );
  expect(store.pendingCreation).toBeNull();
  await store.createCanvas("Second", { ...template, revision: "new" });
  expect(mocks.execute.mock.calls[1][1]).toMatchObject({
    name: "Second",
    templateRevision: "new",
  });
  expect(mocks.execute.mock.calls[1][2]).not.toBe(
    mocks.execute.mock.calls[0][2]
  );
});
it("captures the project version before deletion confirmation and retains the active project if acceptance fails", async () => {
  const store = useCanvasStore();
  store.activeCanvasId = id;
  mocks.read.mockResolvedValue({
    metadata,
    canvasId: id,
    revision: "before-confirm",
  });
  mocks.confirm.mockImplementation(async () => {
    mocks.read.mockResolvedValue({
      metadata,
      canvasId: id,
      revision: "after-confirm",
    });
    return "confirm";
  });
  mocks.execute.mockRejectedValue(new Error("conflict"));
  await expect(store.deleteCanvas(id)).rejects.toThrow("conflict");
  expect(store.activeCanvasId).toBe(id);
  expect(mocks.execute.mock.calls[0][1]).toMatchObject({
    expectedRevision: "before-confirm",
    action: "delete",
  });
});
it("drops a late project catalog instead of replacing a newer projection", async () => {
  const store = useCanvasStore();
  let resolve!: (value: unknown) => void;
  mocks.list
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    )
    .mockResolvedValueOnce({ ...catalog, revision: "new" });
  const old = store.loadCanvasList();
  await store.loadCanvasList();
  resolve({ ...catalog, revision: "old" });
  await old;
  expect(store.projectCatalog?.revision).toBe("new");
  expect(store.isLoading).toBe(false);
});
it("keeps the newer project selected when an earlier metadata read finishes late", async () => {
  const store = useCanvasStore(),
    second = { ...metadata, id: "cp_20261109_def456", name: "Second" };
  store.canvasList = [metadata, second].map((meta) => ({
    metadata: meta,
    status: "idle" as const,
    dirtyFileCount: 0,
  }));
  let resolve!: (value: unknown) => void;
  mocks.metadata
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      })
    )
    .mockResolvedValueOnce(second);
  const old = store.openCanvas(id);
  await store.openCanvas(second.id);
  resolve(metadata);
  await old;
  expect(store.activeCanvasId).toBe(second.id);
  expect(store.canvasList.map((item) => item.status)).toEqual(["idle", "open"]);
});

it("stays in the library when a pending open resolves after returning there", async () => {
  const store = useCanvasStore();
  let resolve!: (value: typeof metadata) => void;
  mocks.metadata.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    })
  );
  const opening = store.openCanvas(id);
  await store.activateCanvas(null);
  resolve(metadata);
  await opening;
  expect(store.activeCanvasId).toBeNull();
});
