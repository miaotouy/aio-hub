// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { Blob as NodeBlob } from "node:buffer";
import { createCanvas } from "@napi-rs/canvas";
import Konva from "konva";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { save } from "@/platform/native/dialog";
import { writeFile } from "@/platform/native/fs";
import { writeImage } from "@/platform/native/clipboard";
import { customMessage } from "@/utils/customMessage";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  canvasToBlob,
  exportStageToCanvas,
  getStageImageExportWarning,
} from "../../core/konva-export";
import { packageSketch } from "../../core/sketch-packager";
import type { EditorSession } from "../useEditorSession";
import { useEditorExport } from "../useEditorExport";

const chat = vi.hoisted(() => ({
  importAssetFromBytes: vi.fn(),
  addAssets: vi.fn(),
  push: vi.fn(),
}));
vi.mock("@/composables/useAssetManager", () => ({ assetManagerEngine: chat }));
vi.mock("@/tools/llm-chat/services/llmChatService", () => ({
  llmChatService: chat,
}));
vi.mock("vue-router", () => ({ useRouter: () => chat }));
vi.mock("@/platform/native/fs", () => ({ writeFile: vi.fn() }));
vi.mock("@/platform/native/clipboard", () => ({
  writeImage: vi.fn(),
}));
vi.mock("@/utils/customMessage", () => ({
  customMessage: { success: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: vi.fn(() => ({ error: vi.fn() })),
}));
vi.mock("../../stores/sketchPadStore", () => ({
  useSketchPadStore: () => ({}),
}));
vi.mock("../useImageAsset", () => ({ useImageAsset: () => ({}) }));
vi.mock("../../core/sketch-packager", () => ({ packageSketch: vi.fn() }));
vi.mock(import("../../core/konva-export"), async (importOriginal) => ({
  ...(await importOriginal()),
  canvasToBlob: vi.fn(),
  exportStageToCanvas: vi.fn(),
}));

function createLayer() {
  let visible = true;
  return {
    hide: () => {
      visible = false;
    },
    show: () => {
      visible = true;
    },
    isVisible: () => visible,
  };
}

function createEditor() {
  const overlay = createLayer();
  const border = createLayer();
  const content = new Konva.Group();
  const stage = {
    getType: () => "Stage",
    find: content.find.bind(content),
    findOne: (selector: string) => (selector === ".overlay" ? overlay : border),
    batchDraw: vi.fn(),
  };
  const session = {
    state: {
      project: ref({ name: "Sketch", width: 320, height: 240 }),
      layers: ref([]),
    },
    runtime: {
      capabilities: {
        getStage: () => stage,
        getCanvases: () => new Map(),
        collectObjectLayerData: () => new Map(),
      },
    },
    actions: {},
  } as unknown as EditorSession;
  return { ...useEditorExport(session), stage, overlay, border, content };
}

describe("sketch image export", () => {
  const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const canvas = {} as HTMLCanvasElement;
  const errorHandler = vi.mocked(createModuleErrorHandler).mock.results[0]
    .value;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Konva.Util, "createCanvasElement").mockImplementation(
      () =>
        Object.assign(createCanvas(1, 1), {
          style: {},
        }) as unknown as HTMLCanvasElement
    );
    vi.mocked(writeImage).mockResolvedValue(undefined);
    vi.mocked(exportStageToCanvas).mockReturnValue(canvas);
    vi.mocked(canvasToBlob).mockResolvedValue(
      new NodeBlob([pngBytes], { type: "image/png" }) as unknown as Blob
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("copies the full canvas as PNG image data without opening a save dialog", async () => {
    const editor = createEditor();
    vi.mocked(exportStageToCanvas).mockImplementation(() => {
      expect(editor.overlay.isVisible()).toBe(false);
      expect(editor.border.isVisible()).toBe(false);
      return canvas;
    });

    await editor.handleExport("clipboard-png");

    expect(exportStageToCanvas).toHaveBeenCalledWith(editor.stage, {
      x: 0,
      y: 0,
      width: 320,
      height: 240,
      pixelRatio: 2,
    });
    expect(canvasToBlob).toHaveBeenCalledWith(canvas, "image/png", undefined);
    expect(writeImage).toHaveBeenCalledWith(pngBytes);
    expect(save).not.toHaveBeenCalled();
    expect(editor.overlay.isVisible()).toBe(true);
    expect(editor.border.isVisible()).toBe(true);
    expect(customMessage.success).toHaveBeenCalledOnce();
  });

  it.each(["encoding", "clipboard"] as const)(
    "reports %s failure and leaves the editor usable",
    async (failure) => {
      const editor = createEditor();
      const error = new Error("Export failed");
      if (failure === "encoding") {
        vi.mocked(canvasToBlob).mockRejectedValueOnce(error);
      } else {
        vi.mocked(writeImage).mockRejectedValueOnce(error);
      }

      await expect(
        editor.handleExport("clipboard-png")
      ).resolves.toBeUndefined();

      expect(errorHandler.error).toHaveBeenCalledWith(
        error,
        expect.any(String)
      );
      expect(customMessage.success).not.toHaveBeenCalled();
      expect(editor.overlay.isVisible()).toBe(true);
      expect(editor.border.isVisible()).toBe(true);
    }
  );

  it("saves a PNG only after the visible image has loaded and the user retries", async () => {
    const editor = createEditor();
    const image = new Konva.Image({ image: undefined });
    editor.content.add(image);

    await editor.handleExport("png");

    expect(customMessage.warning).toHaveBeenCalledWith(
      expect.stringContaining("加载")
    );
    expect(save).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();

    image.image(document.createElement("canvas"));
    vi.mocked(save).mockResolvedValueOnce("C:/Sketch.png");

    await editor.handleExport("png");

    expect(canvasToBlob).toHaveBeenCalledWith(canvas, "image/png", undefined);
    expect(writeFile).toHaveBeenCalledWith("C:/Sketch.png", pngBytes);
    expect(writeImage).not.toHaveBeenCalled();
  });

  it("blocks clipboard export for a missing visible image and skips hidden images", async () => {
    const editor = createEditor();
    const layer = new Konva.Group();
    layer.add(
      new Konva.Image({
        image: document.createElement("canvas"),
        isBroken: true,
      }),
      new Konva.Image({ image: undefined })
    );
    editor.content.add(layer);

    await editor.handleExport("clipboard-png");

    expect(customMessage.warning).toHaveBeenCalledWith(
      expect.stringContaining("缺失")
    );
    expect(writeImage).not.toHaveBeenCalled();

    layer.hide();
    await editor.handleExport("clipboard-png");

    expect(writeImage).toHaveBeenCalledWith(pngBytes);
  });

  it("checks a hidden target layer before rasterizing it", () => {
    const layer = new Konva.Layer({ visible: false });
    const image = new Konva.Image({ image: undefined });
    layer.add(image);

    expect(getStageImageExportWarning(layer)).toContain("加载");

    image.image(document.createElement("canvas"));
    image.setAttr("isBroken", true);
    expect(getStageImageExportWarning(layer)).toContain("缺失");

    image.setAttr("isBroken", false);
    expect(getStageImageExportWarning(layer)).toBeUndefined();
  });

  it("attaches the PNG to chat only after the visible image finishes loading", async () => {
    const editor = createEditor();
    const image = new Konva.Image({ image: undefined });
    editor.content.add(image);

    await editor.handleSendToChat();

    expect(customMessage.warning).toHaveBeenCalledWith(
      expect.stringContaining("加载")
    );
    expect(chat.importAssetFromBytes).not.toHaveBeenCalled();
    expect(chat.addAssets).not.toHaveBeenCalled();
    expect(chat.push).not.toHaveBeenCalled();

    const asset = { id: "sketch-png" };
    chat.importAssetFromBytes.mockResolvedValueOnce(asset);
    image.image(document.createElement("canvas"));
    await editor.handleSendToChat();

    expect(chat.addAssets).toHaveBeenCalledWith([asset]);
    expect(chat.push).toHaveBeenCalledWith("/llm-chat");
  });

  it("exports an editable project package while an image preview is still loading", async () => {
    const editor = createEditor();
    editor.content.add(new Konva.Image({ image: undefined }));
    const archive = new Uint8Array([1, 2, 3]);
    vi.mocked(packageSketch).mockResolvedValueOnce(archive);
    vi.mocked(save).mockResolvedValueOnce("C:/Sketch.aiosk");

    await editor.handleExport("aiosk");

    expect(writeFile).toHaveBeenCalledWith("C:/Sketch.aiosk", archive);
  });
});
