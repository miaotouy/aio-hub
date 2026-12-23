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

import Konva from "konva";
import type { HistoryEntry } from "./useHybridHistory";
import type { EditorSession } from "./useEditorSession";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("SketchPad/HistoryApplicator");

/**
 * 历史记录应用器
 * 负责将 undo/redo 操作实际应用到 Konva 画布和图层数据模型上
 */
export function useHistoryApplicator(session: EditorSession) {
  const { state, runtime, actions } = session;

  /**
   * 应用一条历史记录（撤销或重做方向）
   */
  function applyHistoryEntry(
    entry: HistoryEntry,
    direction: "undo" | "redo"
  ): void {
    const stage = runtime.capabilities.getStage();
    const canvases = runtime.capabilities.getCanvases();

    if (!stage) {
      logger.warn("applyHistoryEntry: stage 不可用", {
        type: entry.type,
        direction,
      });
      return;
    }

    switch (entry.type) {
      case "raster-pixels":
        applyRasterPixels(entry, direction, canvases, stage);
        break;

      case "object-add":
        applyObjectAdd(entry, direction, stage);
        break;

      case "object-remove":
        applyObjectRemove(entry, direction, stage);
        break;

      case "object-modify":
        applyObjectModify(entry, direction, stage);
        break;

      case "object-reorder":
        applyObjectReorder(entry, direction, stage);
        break;

      case "layer-add":
        applyLayerAdd(entry, direction);
        break;

      case "layer-remove":
        applyLayerRemove(entry, direction, canvases, stage);
        break;

      case "layer-merge":
        applyLayerMerge(entry, direction, canvases, stage);
        break;

      case "layer-reorder":
        applyLayerReorder(entry, direction);
        break;

      case "layer-modify":
        applyLayerModify(entry, direction);
        break;

      case "layer-rasterize":
        applyLayerRasterize(entry, direction, canvases, stage);
        break;
    }
  }

  // ─── 各类型的具体应用逻辑 ───

  function applyRasterPixels(
    entry: Extract<HistoryEntry, { type: "raster-pixels" }>,
    direction: "undo" | "redo",
    canvases: Map<string, HTMLCanvasElement>,
    stage: Konva.Stage
  ): void {
    const canvas = canvases.get(entry.layerId);
    const ctx = canvas?.getContext("2d");
    if (ctx) {
      const imgData = direction === "undo" ? entry.before : entry.after;
      ctx.putImageData(imgData, entry.rect.x, entry.rect.y);
      stage.batchDraw();
    }
  }

  function applyObjectAdd(
    entry: Extract<HistoryEntry, { type: "object-add" }>,
    direction: "undo" | "redo",
    stage: Konva.Stage
  ): void {
    const konvaLayer = stage.findOne(`#${entry.layerId}`) as Konva.Layer;
    if (!konvaLayer) return;

    if (direction === "undo") {
      const node = konvaLayer.findOne(`#${entry.object.id}`);
      node?.destroy();
    } else {
      runtime.capabilities.addObjectNode(entry.object, konvaLayer);
    }
    stage.batchDraw();

    // 同步对象图层数据模型
    syncObjectLayerData(entry.layerId);
  }

  function applyObjectRemove(
    entry: Extract<HistoryEntry, { type: "object-remove" }>,
    direction: "undo" | "redo",
    stage: Konva.Stage
  ): void {
    const konvaLayer = stage.findOne(`#${entry.layerId}`) as Konva.Layer;
    if (!konvaLayer) return;

    if (direction === "undo") {
      const node = runtime.capabilities.addObjectNode(entry.object, konvaLayer);
      if (entry.index !== undefined) node?.zIndex(entry.index);
    } else {
      const node = konvaLayer.findOne(`#${entry.object.id}`);
      node?.destroy();
    }
    stage.batchDraw();

    // 同步对象图层数据模型
    syncObjectLayerData(entry.layerId);
  }

  function applyObjectModify(
    entry: Extract<HistoryEntry, { type: "object-modify" }>,
    direction: "undo" | "redo",
    stage: Konva.Stage
  ): void {
    const konvaLayer = stage.findOne(`#${entry.layerId}`) as Konva.Layer;
    if (!konvaLayer) return;

    const node = konvaLayer.findOne(`#${entry.objectId}`) as Konva.Shape;
    if (!node) return;

    const attrs = direction === "undo" ? entry.before : entry.after;

    // 逐个属性设置，处理特殊映射
    for (const [key, value] of Object.entries(attrs)) {
      if (key === "content" && node instanceof Konva.Text) {
        node.text(value as string);
      } else if (key === "color" && node instanceof Konva.Text) {
        node.fill(value as string);
      } else if (key === "arrowSize" && node instanceof Konva.Arrow) {
        node.pointerLength(value as number);
        node.pointerWidth(value as number);
      } else if (key === "innerRadius" && node instanceof Konva.Star) {
        node.innerRadius(value as number);
      } else if (key === "outerRadius" && node instanceof Konva.Star) {
        node.outerRadius(value as number);
      } else if (key === "numPoints" && node instanceof Konva.Star) {
        node.numPoints(Math.round(value as number));
      } else if (
        key === "lineCap" &&
        (node instanceof Konva.Line || node instanceof Konva.Arrow)
      ) {
        node.lineCap(value as any);
      } else if (key === "dash" && node instanceof Konva.Shape) {
        node.dash((value as number[] | null) || []);
      } else {
        node.setAttr(key, value === null ? undefined : value);
      }
    }
    stage.batchDraw();
  }

  function applyObjectReorder(
    entry: Extract<HistoryEntry, { type: "object-reorder" }>,
    direction: "undo" | "redo",
    stage: Konva.Stage
  ): void {
    const konvaLayer = stage.findOne(`#${entry.layerId}`) as Konva.Layer;
    if (!konvaLayer) return;

    const order = direction === "undo" ? entry.before : entry.after;
    order.forEach((id, idx) => {
      const node = konvaLayer.findOne(`#${id}`);
      if (node) node.zIndex(idx);
    });
    stage.batchDraw();

    // 同步对象图层数据模型
    syncObjectLayerData(entry.layerId);
  }

  function applyLayerAdd(
    entry: Extract<HistoryEntry, { type: "layer-add" }>,
    direction: "undo" | "redo"
  ): void {
    if (direction === "undo") {
      if (
        actions.deleteLayer(entry.layer.id) &&
        state.layers.value.some((layer) => layer.id === entry.activeBefore)
      ) {
        state.activeLayerId.value = entry.activeBefore;
      }
    } else {
      state.layers.value.splice(entry.index, 0, { ...entry.layer });
      state.activeLayerId.value = entry.layer.id;
    }
    runtime.capabilities.syncLayers();
  }

  function applyLayerRemove(
    entry: Extract<HistoryEntry, { type: "layer-remove" }>,
    direction: "undo" | "redo",
    canvases: Map<string, HTMLCanvasElement>,
    stage: Konva.Stage
  ): void {
    if (direction === "undo") {
      state.layers.value.splice(entry.index, 0, { ...entry.layer });
      state.activeLayerId.value = entry.activeBefore;
      runtime.capabilities.syncLayers();
      restoreLayerPixels(entry.layer.id, entry.imageData, canvases, stage);
    } else {
      if (actions.deleteLayer(entry.layer.id)) {
        state.activeLayerId.value = entry.activeAfter;
        runtime.capabilities.syncLayers();
      }
    }
  }

  function applyLayerMerge(
    entry: Extract<HistoryEntry, { type: "layer-merge" }>,
    direction: "undo" | "redo",
    canvases: Map<string, HTMLCanvasElement>,
    stage: Konva.Stage
  ) {
    const { upper, lowerId } = entry;
    const undo = direction === "undo";
    if (entry.lowerPixels) {
      const canvas = canvases.get(lowerId);
      const ctx = canvas?.getContext("2d");
      if (!ctx || !canvas) return;
      const current = ctx.getImageData(0, 0, canvas.width, canvas.height);
      ctx.putImageData(entry.lowerPixels, 0, 0);
      entry.lowerPixels = current;
    }
    if (undo) {
      const index = state.layers.value.findIndex(
        (layer) => layer.id === lowerId
      );
      // 对象合并只移动节点，保留已解码的图片和原有的层内顺序。
      const restored =
        upper.type === "object" && !entry.lowerPixels
          ? { ...upper, objects: [] }
          : { ...upper };
      state.layers.value.splice(index, 0, restored);
      state.activeLayerId.value = entry.activeBefore;
      runtime.capabilities.syncLayers();
      restoreLayerPixels(upper.id, entry.upperPixels, canvases, stage);
    }
    if (!entry.lowerPixels && upper.type === "object") {
      const top = stage.findOne<Konva.Layer>(`#${upper.id}`)!;
      const bottom = stage.findOne<Konva.Layer>(`#${lowerId}`)!;
      const ids = new Set(upper.objects.map((obj) => obj.id));
      const source = undo ? bottom : top;
      const moving = source.getChildren((node) => ids.has(node.id()));
      for (const node of moving) node.moveTo(undo ? top : bottom);
      syncObjectLayerData(lowerId);
      if (undo) syncObjectLayerData(upper.id);
    }
    if (!undo) {
      actions.deleteLayer(upper.id);
      state.activeLayerId.value =
        entry.activeBefore === upper.id ? lowerId : entry.activeBefore;
    }
    runtime.capabilities.syncLayers();
    stage.batchDraw();
  }

  function applyLayerReorder(
    entry: Extract<HistoryEntry, { type: "layer-reorder" }>,
    direction: "undo" | "redo"
  ): void {
    const order = direction === "undo" ? entry.before : entry.after;
    actions.reorderLayers(order);
    runtime.capabilities.syncLayers();
  }

  function applyLayerModify(
    entry: Extract<HistoryEntry, { type: "layer-modify" }>,
    direction: "undo" | "redo"
  ): void {
    const layer = state.layers.value.find((l) => l.id === entry.layerId);
    if (layer) {
      const attrs = direction === "undo" ? entry.before : entry.after;
      Object.assign(layer, attrs);
    }
  }

  function applyLayerRasterize(
    entry: Extract<HistoryEntry, { type: "layer-rasterize" }>,
    direction: "undo" | "redo",
    canvases: Map<string, HTMLCanvasElement>,
    stage: Konva.Stage
  ): void {
    if (direction === "undo") {
      actions.replaceLayer(entry.afterLayer.id, { ...entry.beforeLayer });
      runtime.capabilities.syncLayers();
    } else {
      actions.replaceLayer(entry.layerId, { ...entry.afterLayer });
      runtime.capabilities.syncLayers();
      restoreLayerPixels(entry.afterLayer.id, entry.imageData, canvases, stage);
    }
  }

  function restoreLayerPixels(
    id: string,
    imageData: ImageData | undefined,
    canvases: Map<string, HTMLCanvasElement>,
    stage: Konva.Stage
  ): void {
    if (!imageData) return;
    canvases.get(id)?.getContext("2d")?.putImageData(imageData, 0, 0);
    stage.batchDraw();
  }

  // ─── 辅助函数 ───

  /** 从 Konva 运行时同步对象图层数据到数据模型 */
  function syncObjectLayerData(layerId: string): void {
    const objectData = runtime.capabilities.collectObjectLayerData();
    const objects = objectData.get(layerId);
    if (objects) {
      actions.updateLayerObjects(layerId, objects);
    }
  }

  return {
    applyHistoryEntry,
  };
}
