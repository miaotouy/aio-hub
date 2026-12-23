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

import type Konva from "konva";

export interface StageImageExportOptions {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  pixelRatio?: number;
  mimeType?: string;
  quality?: number;
}

export function getStageImageExportWarning(
  target: Konva.Stage | Konva.Layer
): string | undefined {
  // 单层栅格化会临时显示目标层。
  const visibleOnly = target.getType() === "Stage";
  let loading = false;
  for (const node of target.find<Konva.Image>("Image")) {
    if (visibleOnly && !node.isVisible()) continue;
    if (node.getAttr("isBroken")) {
      return visibleOnly
        ? "有可见图片缺失或无法读取，请替换图片或隐藏所在图层后重试"
        : "图层中的图片缺失或无法读取，请替换图片后重试";
    }
    if (!node.image()) loading = true;
  }
  if (loading) return "图片正在加载，请稍后重试";
}

/**
 * Export document coordinates, not the currently panned/zoomed editor viewport.
 */
export function exportStageToCanvas(
  stage: Konva.Stage,
  options: StageImageExportOptions
): HTMLCanvasElement {
  return renderInDocumentSpace(stage, stage, options);
}

export function exportLayerToCanvas(
  stage: Konva.Stage,
  layer: Konva.Layer,
  width: number,
  height: number
): HTMLCanvasElement {
  const opacity = layer.opacity();
  const visible = layer.visible();
  try {
    // 图层属性会应用到目标位图，导出时只烘焙对象自身的属性。
    layer.opacity(1);
    layer.visible(true);
    return renderInDocumentSpace(stage, layer, { width, height });
  } finally {
    layer.opacity(opacity);
    layer.visible(visible);
  }
}

function renderInDocumentSpace(
  stage: Konva.Stage,
  node: Konva.Node,
  options: StageImageExportOptions
): HTMLCanvasElement {
  const originalTransform = {
    x: stage.x(),
    y: stage.y(),
    scaleX: stage.scaleX(),
    scaleY: stage.scaleY(),
  };

  try {
    stage.position({ x: 0, y: 0 });
    stage.scale({ x: 1, y: 1 });

    return node.toCanvas({
      x: options.x ?? 0,
      y: options.y ?? 0,
      width: options.width,
      height: options.height,
      pixelRatio: options.pixelRatio ?? 1,
    });
  } finally {
    stage.position({ x: originalTransform.x, y: originalTransform.y });
    stage.scale({ x: originalTransform.scaleX, y: originalTransform.scaleY });
  }
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType = "image/png",
  quality?: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("导出草图图片失败"));
        }
      },
      mimeType,
      quality
    );
  });
}
