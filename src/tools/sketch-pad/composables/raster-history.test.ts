// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import type Konva from "konva";
import { useRasterBrush } from "./useRasterBrush";
import { useHistoryApplicator } from "./useHistoryApplicator";
import type { EditorSession } from "./useEditorSession";
import type { HistoryEntry } from "./useHybridHistory";

it.each([
  { x: 60.5, y: 40.5 },
  { x: -1.5, y: -1.5 },
  { x: 127.5, y: 127.5 },
])(
  "retains local pixels and replays at the correct position near $x,$y",
  (point) => {
    const size = 128;
    const pixels = new Uint8ClampedArray(size * size * 4).fill(12);
    const image = (width: number, height: number) =>
      ({
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
      }) as ImageData;
    const ctx = {
      createImageData: image,
      getImageData(x: number, y: number, width: number, height: number) {
        const result = image(width, height);
        for (let row = 0; row < height; row++)
          result.data.set(
            pixels.subarray(
              ((y + row) * size + x) * 4,
              ((y + row) * size + x + width) * 4
            ),
            row * width * 4
          );
        return result;
      },
      putImageData(data: ImageData, x: number, y: number) {
        for (let row = 0; row < data.height; row++)
          pixels.set(
            data.data.subarray(
              row * data.width * 4,
              (row + 1) * data.width * 4
            ),
            ((y + row) * size + x) * 4
          );
      },
    };
    const canvas = {
      width: size,
      height: size,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;
    const stage = {
      getAbsoluteTransform: () => ({
        copy: () => ({ invert: () => ({ point: () => point }) }),
      }),
      getPointerPosition: () => point,
      batchDraw: vi.fn(),
    } as unknown as Konva.Stage;
    const brush = useRasterBrush();
    brush.startDrawing(
      { pressure: 0.5 } as PointerEvent,
      stage,
      canvas,
      {} as Konva.Image,
      { size: 2, color: "black", opacity: 1, type: "pencil" }
    );
    const x = Math.max(0, Math.min(size - 1, Math.floor(point.x))),
      y = Math.max(0, Math.min(size - 1, Math.floor(point.y)));
    pixels[(y * size + x) * 4] = 200;
    let history!: Extract<HistoryEntry, { type: "raster-pixels" }>;
    brush.stopDrawing("raster", (entry) => {
      history = entry as typeof history;
    });
    expect(
      history.before.data.byteLength + history.after.data.byteLength
    ).toBeLessThan(1024);
    const { applyHistoryEntry } = useHistoryApplicator({
      state: {},
      actions: {},
      runtime: {
        capabilities: {
          getStage: () => stage,
          getCanvases: () => new Map([["raster", canvas]]),
        },
      },
    } as unknown as EditorSession);
    // A later change outside this stroke must survive either direction.
    pixels[(100 * size + 20) * 4] = 77;
    applyHistoryEntry(history, "undo");
    expect(pixels[(y * size + x) * 4]).toBe(12);
    applyHistoryEntry(history, "redo");
    expect(pixels[(y * size + x) * 4]).toBe(200);
    expect(pixels[(100 * size + 20) * 4]).toBe(77);
  }
);
