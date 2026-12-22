// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { effectScope, nextTick, reactive } from "vue";
import type Konva from "konva";
import { createEditorSession } from "./useEditorSession";
import { useAutoSave } from "./useAutoSave";
import { unpackageSketch } from "../core/sketch-packager";
const settings = reactive({ autoSaveEnabled: true, autoSaveInterval: 30 });
const mocks = vi.hoisted(() => ({
  saveProject: vi.fn<() => Promise<boolean | null>>(async () => null),
  loadProject: vi.fn(),
  loadRasterLayers: vi.fn(),
  confirm: vi.fn(async () => undefined),
}));
vi.mock("@/platform/native/dialog", () => ({ save: vi.fn() }));
vi.mock("@/platform/native/fs", () => ({ writeFile: vi.fn() }));
vi.mock("@/platform/native/clipboard", () => ({ writeImage: vi.fn() }));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn() }),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ info: vi.fn(), debug: vi.fn() }),
}));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: mocks.confirm } }));
vi.mock("@/tools/sketch-pad/stores/sketchPadStore", () => ({
  useSketchPadStore: () => ({ settings, storage: mocks }),
}));
vi.mock("@/tools/sketch-pad/composables/useSendSketchToChat", () => ({
  useSendSketchToChat: () => ({}),
}));
vi.mock("@/tools/sketch-pad/composables/useImageAsset", () => ({
  useImageAsset: () => ({}),
}));
vi.mock("@/tools/sketch-pad/core/sketch-packager", () => ({
  packageSketch: vi.fn(),
  unpackageSketch: vi.fn(),
}));
vi.mock("@/tools/sketch-pad/core/konva-export", () => ({
  canvasToBlob: vi.fn(),
  exportStageToCanvas: vi.fn(),
}));
import { useEditorExport } from "./useEditorExport";
import { useProjectLifecycle } from "./useProjectLifecycle";
function editor() {
  const session = createEditorSession();
  session.state.project.value = {
    id: "p1",
    name: "Original",
    width: 1,
    height: 1,
    createdAt: "",
    updatedAt: "",
  };
  session.state.currentView.value = "editor";
  session.state.isDirty.value = true;
  session.runtime.capabilities.getStage = () =>
    ({ batchDraw: vi.fn() }) as unknown as Konva.Stage;
  vi.spyOn(session.actions, "clearLayers");
  return session;
}
beforeEach(() => {
  vi.clearAllMocks();
  settings.autoSaveEnabled = true;
  settings.autoSaveInterval = 30;
  mocks.saveProject.mockResolvedValue(null);
  mocks.confirm.mockResolvedValue(undefined);
});
it("retains dirty edits and the active editor when autosave or Save and Exit fails", async () => {
  const session = editor();
  const exports = useEditorExport(session);
  expect(await exports.handleAutoSave()).toBe(false);
  expect(session.state.isDirty.value).toBe(true);
  await useProjectLifecycle(session).goBack(exports.handleSave);
  expect(session.state.project.value?.id).toBe("p1");
  expect(session.state.currentView.value).toBe("editor");
  expect(session.actions.clearLayers).not.toHaveBeenCalled();
});
it("aborts incremental save after a failed initial save", async () => {
  const session = editor();
  await useEditorExport(session).handleIncrementalSave();
  expect(mocks.saveProject).toHaveBeenCalledOnce();
  expect(session.state.project.value?.id).toBe("p1");
  expect(session.state.isDirty.value).toBe(true);
});
it("only exits after the current edits have been saved", async () => {
  mocks.saveProject.mockResolvedValue(true);
  const session = editor();
  await useProjectLifecycle(session).goBack(
    useEditorExport(session).handleSave
  );
  expect(session.state.currentView.value).toBe("gallery");
  expect(session.state.project.value).toBeNull();
  expect(session.actions.clearLayers).toHaveBeenCalledOnce();
});

it("asks to save a newly imported project when leaving without editing it", async () => {
  const session = createEditorSession();
  session.runtime.capabilities.getStage = () =>
    ({ batchDraw: vi.fn() }) as unknown as Konva.Stage;
  vi.mocked(unpackageSketch).mockResolvedValueOnce({
    manifest: {
      version: 1,
      project: {
        id: "source",
        name: "Imported sketch",
        width: 1,
        height: 1,
        createdAt: "",
        updatedAt: "",
      },
      layers: [],
      assetRefs: [],
    },
    rasterLayers: new Map(),
  });
  mocks.saveProject.mockResolvedValue(true);
  const life = useProjectLifecycle(session);
  const exports = useEditorExport(session);

  expect(await life.importProject(new Uint8Array([1]))).toBe(true);
  const importedId = session.state.project.value?.id;
  expect(importedId).toEqual(expect.any(String));
  expect(importedId).not.toBe("source");
  expect(mocks.saveProject).not.toHaveBeenCalled();

  await life.goBack(exports.handleSave);

  expect(mocks.confirm).toHaveBeenCalledOnce();
  expect(mocks.saveProject).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: importedId, name: "Imported sketch (导入)" }),
    expect.any(Array),
    expect.any(Map),
    expect.anything(),
    expect.any(Array),
    expect.any(Map)
  );
  expect(session.state.currentView.value).toBe("gallery");
});
it("keeps edits made during an asynchronous save dirty and prevents overlapping writes", async () => {
  let complete!: (value: boolean) => void;
  mocks.saveProject.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      })
  );
  const session = editor();
  const exports = useEditorExport(session);
  const pending = exports.handleSave();
  expect(await exports.handleAutoSave()).toBe(false);
  session.state.editRevision.value++;
  complete(true);
  expect(await pending).toBe(false);
  expect(session.state.isDirty.value).toBe(true);
  expect(mocks.saveProject).toHaveBeenCalledOnce();
});

it("applies autosave settings to an open editor and saves the pending edits once re-enabled", async () => {
  vi.useFakeTimers();
  const scope = effectScope();
  try {
    const session = editor();
    mocks.saveProject.mockResolvedValue(true);
    scope.run(() => useAutoSave(session, useEditorExport(session)));
    settings.autoSaveEnabled = false;
    await nextTick();
    await vi.advanceTimersByTimeAsync(31000);
    expect(mocks.saveProject).not.toHaveBeenCalled();
    expect(session.state.isDirty.value).toBe(true);
    settings.autoSaveEnabled = true;
    await nextTick();
    settings.autoSaveInterval = 10;
    await nextTick();
    await vi.advanceTimersByTimeAsync(10000);
    expect(mocks.saveProject).toHaveBeenCalledOnce();
    expect(session.state.isDirty.value).toBe(false);
  } finally {
    scope.stop();
    vi.useRealTimers();
  }
});

it("preserves restored pixels when saving as soon as a sketch opens", async () => {
  const session = editor();
  const life = useProjectLifecycle(session);
  const layer = session.actions.addLayer("raster");
  mocks.loadProject.mockResolvedValue({
    project: session.state.project.value,
    layers: [layer],
  });
  mocks.loadRasterLayers.mockResolvedValue(
    new Map([[layer.id, new Uint8Array([1])]])
  );
  session.state.isDirty.value = false;
  const edits = useEditorExport(session);
  await life.goBack(edits.handleSave);
  let pixel = "blank";
  const canvas = {
    getContext: () => ({
      drawImage: (source: { pixel: string }) => {
        pixel = source.pixel;
      },
    }),
  } as unknown as HTMLCanvasElement;
  session.runtime.capabilities.getCanvases = () =>
    new Map([[layer.id, canvas]]);
  let written: string | undefined;
  mocks.saveProject.mockImplementation(async () => {
    written = pixel;
    return true;
  });
  vi.stubGlobal("createImageBitmap", async () => ({
    pixel: "red",
    close: vi.fn(),
  }));
  try {
    expect(await life.openProject("p1")).toBe(true);
    expect(session.state.isDirty.value).toBe(false);
    expect(await edits.handleSave()).toBe(true);
    expect(written).toBe("red");
  } finally {
    vi.unstubAllGlobals();
  }
});
