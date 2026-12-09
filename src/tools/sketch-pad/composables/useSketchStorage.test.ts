// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type Konva from "konva";
import { createEditorSession } from "./useEditorSession";
import { useLayerOperations } from "./useLayerOperations";
import { useSketchStorage } from "./useSketchStorage";
import type { SketchProject } from "../types";

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  readFails: false,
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
          toDataURL: () => "data:image/png;base64,K3VwcGVy",
        },
  batchDraw: vi.fn(),
  toDataURL: () => "data:image/png;base64,eA==",
} as unknown as Konva.Stage;
function canvas(pixels: string) {
  const value = {
    width: 1,
    height: 1,
    pixels,
    getContext: () => ({
      save() {},
      restore() {},
      drawImage(source: { pixels: string }) {
        value.pixels += source.pixels;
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
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

// Save/reload must retain both raster and object content merged into an existing canvas.
it.each(["raster", "object"] as const)(
  "persists a saved raster after merging an upper %s layer",
  async (upperType) => {
    let finishImage: (() => void) | undefined;
    vi.stubGlobal(
      "Image",
      class {
        pixels = "+upper";
        onload: (() => void) | null = null;
        set src(_value: string) {
          finishImage = () => this.onload?.();
        }
      }
    );
    const editor = createEditorSession();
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
    finishImage?.();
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
