// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createPinia, setActivePinia } from "pinia";
import { useSketchPadStore } from "../stores/sketchPadStore";
import { Blob as NodeBlob } from "node:buffer";
import { beforeEach, expect, it, vi } from "vitest";
import type Konva from "konva";
import { createEditorSession } from "./useEditorSession";
import { useLayerOperations } from "./useLayerOperations";
import { useSketchStorage } from "./useSketchStorage";
import type { SketchProject } from "../types";

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  readFails: false,
  failIndexReplace: false,
  invoke: vi.fn(),
}));
vi.mock("@/utils/appPath", () => ({
  getAppConfigDir: async () => "C:/sketch-test",
}));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/platform/native/core", () => ({ invoke: disk.invoke }));
vi.mock("@/platform/native/fs", () => ({
  exists: async (path: string) => disk.files.has(path),
  mkdir: async () => {},
  rename: async (src: string, dest: string) => {
    if (disk.failIndexReplace && dest === indexPath)
      throw Error("index replacement failed");
    disk.files.set(dest, disk.files.get(src)!);
    disk.files.delete(src);
  },
  remove: async (path: string) => {
    disk.files.delete(path);
  },
  readTextFile: async (path: string) => {
    if (disk.readFails) throw new Error("index read failed");
    return disk.files.get(path)!;
  },
  writeTextFile: async (path: string, text: string) => {
    disk.files.set(path, text);
  },
  writeFile: async (path: string, bytes: Uint8Array) => {
    disk.files.set(path, new TextDecoder().decode(bytes));
  },
  readFile: async (path: string) =>
    new TextEncoder().encode(disk.files.get(path)!),
  readDir: async () => [],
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
  createModuleErrorHandler: () => ({
    wrapAsync: async (action: () => Promise<unknown>) => {
      try {
        return await action();
      } catch {
        return null;
      }
    },
  }),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), warning: vi.fn() },
}));

const indexPath = "C:/sketch-test/sketch-pad/index.json";
const project = (): SketchProject => ({
  id: "project",
  name: "Sketch",
  width: 1,
  height: 1,
  createdAt: "2026-12-09",
  updatedAt: "2026-12-09",
});
const stage = {
  findOne: (selector: string) =>
    selector === ".overlay"
      ? null
      : {
          getType: () => "Layer",
          find: () => [],
          toCanvas: () => canvas("+upper"),
          visible: () => true,
          opacity: () => 1,
        },
  x: () => 0,
  y: () => 0,
  scaleX: () => 1,
  scaleY: () => 1,
  position: vi.fn(),
  scale: vi.fn(),
  batchDraw: vi.fn(),
  toDataURL: () => "data:image/png;base64,eA==",
} as unknown as Konva.Stage;
function canvas(pixels: string) {
  const value = {
    width: 1,
    height: 1,
    pixels,
    getContext: () => ({
      getImageData: () => ({ pixels: value.pixels }),
      save() {},
      restore() {},
      drawImage(source: { pixels: string }, x: number, y: number) {
        if (x === 0 && y === 0) value.pixels += source.pixels;
      },
    }),
    toBlob: (callback: BlobCallback) =>
      callback(new NodeBlob([value.pixels]) as unknown as Blob),
  };
  return value as unknown as HTMLCanvasElement;
}
beforeEach(() => {
  disk.files.clear();
  disk.readFails = false;
  disk.failIndexReplace = false;
  vi.clearAllMocks();
});

// Save/reload must retain both raster and object content merged into an existing canvas.
it.each(["raster", "object"] as const)(
  "persists a saved raster after merging an upper %s layer",
  async (upperType) => {
    const editor = createEditorSession();
    editor.state.project.value = project();
    const lower = editor.actions.addLayer("raster", "lower");
    const upper = editor.actions.addLayer(upperType, "upper");
    const canvases = new Map([
      [lower.id, canvas("lower")],
      [upper.id, canvas("+upper")],
    ]);
    editor.runtime.capabilities.getCanvases = () => canvases;
    editor.runtime.capabilities.getStage = () => stage;
    const storage = useSketchStorage();
    const save = () =>
      storage.saveProject(
        project(),
        editor.state.layers.value,
        canvases,
        stage,
        [],
        new Map(editor.runtime.rasterRevisions)
      );
    expect(await save()).toBe(true);
    editor.state.isDirty.value = false;
    await useLayerOperations(editor).mergeDown(upper.id);
    expect(editor.state.isDirty.value).toBe(true);
    expect(await save()).toBe(true);
    const reloaded = await storage.loadProject("project");
    const rasters = await storage.loadRasterLayers("project", reloaded!.layers);
    expect(reloaded!.layers.map((layer) => layer.id)).toEqual([lower.id]);
    expect(new TextDecoder().decode(rasters.get(lower.id))).toBe("lower+upper");
  }
);

// A failed index read must stop a save before any existing project file is changed.
it.each(["parse", "read"])(
  "preserves index and project files after an index %s failure",
  async (failure) => {
    disk.files.set(
      indexPath,
      failure === "parse"
        ? "{corrupt original"
        : JSON.stringify({ projects: [project()] })
    );
    disk.files.set(
      "C:/sketch-test/sketch-pad/sketches/project/sketch.json",
      "original manifest"
    );
    const before = new Map(disk.files);
    disk.readFails = failure === "read";
    expect(
      await useSketchStorage().saveProject(project(), [], new Map(), stage)
    ).toBeNull();
    expect(disk.files).toEqual(before);
  }
);

it("preserves project files when deletion or synchronization cannot read the index", async () => {
  disk.files.set(indexPath, "{corrupt original");
  disk.files.set(
    "C:/sketch-test/sketch-pad/sketches/project",
    "existing project"
  );
  const before = new Map(disk.files);
  const storage = useSketchStorage();
  expect(await storage.deleteProject("project")).toBeNull();
  await expect(storage.syncIndex()).rejects.toThrow();
  expect(disk.files).toEqual(before);
  expect(disk.invoke).not.toHaveBeenCalled();
});

it("keeps the gallery, index and reopened name in sync across failed and successful renames", async () => {
  setActivePinia(createPinia());
  const store = useSketchPadStore();
  await store.storage.saveProject(project(), [], new Map(), stage);
  const names = async () => {
    const fresh = useSketchStorage();
    return [
      store.projects[0].name,
      (await fresh.loadIndex()).projects[0].name,
      (await fresh.loadProject("project"))?.project.name,
    ];
  };
  disk.failIndexReplace = true;
  expect(await store.renameProject("project", "New")).toBe(false);
  expect(await names()).toEqual(["Sketch", "Sketch", "Sketch"]);
  disk.failIndexReplace = false;
  expect(await store.renameProject("project", "New")).toBe(true);
  expect(await names()).toEqual(["New", "New", "New"]);
});
