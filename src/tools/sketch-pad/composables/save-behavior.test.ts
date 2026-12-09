// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { EditorSession } from "./useEditorSession";
const mocks = vi.hoisted(() => ({
  saveProject: vi.fn<() => Promise<boolean | null>>(async () => null),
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
  createModuleLogger: () => ({ info: vi.fn() }),
}));
vi.mock("element-plus", () => ({ ElMessageBox: { confirm: mocks.confirm } }));
vi.mock("@/tools/sketch-pad/composables/useSketchStorage", () => ({
  useSketchStorage: () => ({ saveProject: mocks.saveProject }),
}));
vi.mock("@/tools/sketch-pad/stores/sketchPadStore", () => ({
  useSketchPadStore: () => ({ loadIndex: vi.fn() }),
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
function editor(): EditorSession {
  return {
    state: {
      project: ref({ id: "p1" }),
      layers: ref([]),
      assetRefs: ref([]),
      editRevision: ref(0),
      isDirty: ref(true),
      currentView: ref("editor"),
    },
    runtime: {
      capabilities: {
        getStage: () => ({}),
        getCanvases: () => new Map(),
        collectObjectLayerData: () => new Map(),
      },
    },
    actions: { clearLayers: vi.fn(), clearHistory: vi.fn() },
  } as unknown as EditorSession;
}
beforeEach(() => {
  vi.clearAllMocks();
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
