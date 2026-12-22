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
import { nanoid } from "nanoid";
import type { EditorSession } from "./useEditorSession";
import type { RasterLayer } from "../types";
import type { HistoryEntry } from "./useHybridHistory";
import {
  exportLayerToCanvas,
  getStageImageExportWarning,
} from "../core/konva-export";
import { customMessage } from "@/utils/customMessage";
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("SketchPad/LayerOperations");

/**
 * 高级图层操作
 * 负责栅格化、向下合并等需要操作 Konva 运行时的图层操作
 */
export function useLayerOperations(session: EditorSession) {
  const { state, runtime, actions } = session;

  // 转换会替换原对象层，加载中的占位图不能成为永久像素。
  function imagesReady(layer: Konva.Layer) {
    const warning = getStageImageExportWarning(layer);
    if (!warning) return true;
    customMessage.warning(warning);
    return false;
  }

  /**
   * 栅格化对象图层为位图图层
   */
  async function rasterizeLayer(id: string): Promise<void> {
    const stage = runtime.capabilities.getStage();
    const project = state.project.value;
    if (!stage || !project) return;

    const layerIndex = state.layers.value.findIndex((l) => l.id === id);
    if (layerIndex === -1) return;

    const oldLayer = state.layers.value[layerIndex];
    if (oldLayer.type !== "object") return;

    const konvaLayer = stage.findOne(`#${id}`) as Konva.Layer;
    if (!konvaLayer || !imagesReady(konvaLayer)) return;

    const rendered = exportLayerToCanvas(
      stage,
      konvaLayer,
      project.width,
      project.height
    );
    const source = rendered.getContext("2d");
    if (!source) return;
    const imageData = source.getImageData(
      0,
      0,
      rendered.width,
      rendered.height
    );
    const beforeLayer = {
      ...oldLayer,
      objects:
        runtime.capabilities.collectObjectLayerData().get(id) ??
        oldLayer.objects,
    };

    const rasterId = nanoid();
    const newLayer: RasterLayer = {
      id: rasterId,
      type: "raster",
      name: `${oldLayer.name} (栅格化)`,
      visible: oldLayer.visible,
      locked: oldLayer.locked,
      opacity: oldLayer.opacity,
      blendMode: oldLayer.blendMode,
      imagePath: `layers/${rasterId}.png`,
      imageFormat: "png",
    };

    if (!actions.replaceLayer(id, newLayer)) return;
    runtime.capabilities.syncLayers();
    runtime.capabilities
      .getCanvases()
      .get(newLayer.id)
      ?.getContext("2d")
      ?.putImageData(imageData, 0, 0);
    stage.batchDraw();
    actions.pushHistory({
      type: "layer-rasterize",
      layerId: id,
      beforeLayer,
      afterLayer: newLayer,
      imageData,
    });

    customMessage.success("图层栅格化成功");
    logger.info("图层已栅格化", { oldId: id, newId: newLayer.id });
  }

  /**
   * 向下合并图层
   * 将指定图层合并到其下方的图层
   */
  async function mergeDown(id: string): Promise<void> {
    const stage = runtime.capabilities.getStage();
    if (!stage) return;

    const upperIndex = state.layers.value.findIndex((l) => l.id === id);
    if (upperIndex === -1 || upperIndex === state.layers.value.length - 1)
      return;

    const lowerIndex = upperIndex + 1;
    const upperLayer = state.layers.value[upperIndex];
    const lowerLayer = state.layers.value[lowerIndex];

    if (upperLayer.type === "background" || lowerLayer.type === "background") {
      customMessage.warning("填充图层不参与合并");
      return;
    }

    if (!upperLayer.visible || !lowerLayer.visible) {
      customMessage.warning("请先显示要合并的两个图层");
      return;
    }
    if (upperLayer.type === "raster" && lowerLayer.type === "object") {
      customMessage.warning("请先将下方的对象图层栅格化，或者调整图层顺序");
      return;
    }

    const top = stage.findOne<Konva.Layer>(`#${id}`);
    const bottom = stage.findOne<Konva.Layer>(`#${lowerLayer.id}`);
    if (!top || !bottom) return;

    const objects =
      upperLayer.type === "object"
        ? runtime.capabilities.collectObjectLayerData()
        : undefined;
    const entry: Extract<HistoryEntry, { type: "layer-merge" }> = {
      type: "layer-merge",
      upper:
        upperLayer.type === "object"
          ? { ...upperLayer, objects: objects?.get(id) ?? upperLayer.objects }
          : { ...upperLayer },
      lowerId: lowerLayer.id,
      activeBefore: state.activeLayerId.value,
    };
    if (lowerLayer.type === "raster") {
      const project = state.project.value;
      const canvases = runtime.capabilities.getCanvases();
      const lower = canvases.get(lowerLayer.id);
      const ctx = lower?.getContext("2d");
      if (!project || !lower || !ctx) return;
      let source: HTMLCanvasElement;
      if (upperLayer.type === "object") {
        if (!imagesReady(top)) return;
        source = exportLayerToCanvas(stage, top, project.width, project.height);
      } else {
        const upper = canvases.get(id);
        const src = upper?.getContext("2d");
        if (!upper || !src) return;
        entry.upperPixels = src.getImageData(0, 0, upper.width, upper.height);
        source = upper;
      }
      entry.lowerPixels = ctx.getImageData(0, 0, lower.width, lower.height);
      ctx.save();
      try {
        ctx.globalAlpha = upperLayer.opacity;
        ctx.globalCompositeOperation = upperLayer.blendMode;
        ctx.drawImage(source, 0, 0);
      } finally {
        ctx.restore();
      }
    } else {
      const moving = top.getChildren((node) => node.hasName("object-node"));
      for (const node of moving) node.moveTo(bottom);
      actions.updateLayerObjects(lowerLayer.id, [
        ...(objects?.get(lowerLayer.id) ?? lowerLayer.objects),
        ...(objects?.get(id) ?? []),
      ]);
    }
    actions.deleteLayer(id);
    runtime.capabilities.syncLayers();
    actions.pushHistory(entry);
    stage.batchDraw();
    customMessage.success("图层合并成功");
  }

  return {
    rasterizeLayer,
    mergeDown,
  };
}
