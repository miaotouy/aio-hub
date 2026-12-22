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
import type { RasterLayer, ObjectLayer } from "../types";
import { exportLayerToCanvas } from "../core/konva-export";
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
    if (layer.find<Konva.Image>("Image").every((node) => node.image()))
      return true;
    customMessage.warning("图层中的图片还在加载，请稍后再试");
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

    const upperKonvaLayer = stage.findOne(`#${upperLayer.id}`) as Konva.Layer;
    const lowerKonvaLayer = stage.findOne(`#${lowerLayer.id}`) as Konva.Layer;

    if (!upperKonvaLayer || !lowerKonvaLayer) return;

    // 1. Raster + Raster
    if (upperLayer.type === "raster" && lowerLayer.type === "raster") {
      mergeRasterToRaster(upperLayer, lowerLayer, stage);
    }
    // 2. Object + Raster
    else if (upperLayer.type === "object" && lowerLayer.type === "raster") {
      mergeObjectToRaster(upperLayer, lowerLayer, upperKonvaLayer, stage);
    }
    // 3. Raster + Object (不支持)
    else if (upperLayer.type === "raster" && lowerLayer.type === "object") {
      customMessage.warning(
        "不支持将位图图层合并到对象图层，请先将对象图层栅格化，或者调整图层顺序"
      );
    }
    // 4. Object + Object
    else if (upperLayer.type === "object" && lowerLayer.type === "object") {
      mergeObjectToObject(
        upperLayer as ObjectLayer,
        lowerLayer as ObjectLayer,
        upperKonvaLayer,
        lowerKonvaLayer,
        stage
      );
    }
  }

  // ─── 合并子逻辑 ───

  function mergeRasterToRaster(
    upperLayer: RasterLayer,
    lowerLayer: RasterLayer,
    stage: Konva.Stage
  ): void {
    const canvases = runtime.capabilities.getCanvases();
    const upperCanvas = canvases.get(upperLayer.id);
    const lowerCanvas = canvases.get(lowerLayer.id);

    if (upperCanvas && lowerCanvas) {
      const lowerCtx = lowerCanvas.getContext("2d");
      if (lowerCtx) {
        lowerCtx.save();
        lowerCtx.globalAlpha = upperLayer.opacity;
        lowerCtx.globalCompositeOperation = upperLayer.blendMode;
        lowerCtx.drawImage(upperCanvas, 0, 0);
        lowerCtx.restore();
        actions.markRasterDirty(lowerLayer.id);

        // 删除上层
        actions.deleteLayer(upperLayer.id);
        runtime.capabilities.syncLayers();
        stage.batchDraw();
        customMessage.success("图层合并成功");
      }
    }
  }

  function mergeObjectToRaster(
    upperLayer: ObjectLayer,
    lowerLayer: RasterLayer,
    upperKonvaLayer: Konva.Layer,
    stage: Konva.Stage
  ): void {
    const project = state.project.value;
    const canvases = runtime.capabilities.getCanvases();
    const lowerCanvas = canvases.get(lowerLayer.id);
    const lowerCtx = lowerCanvas?.getContext("2d");
    if (!project || !lowerCtx) return;

    if (!imagesReady(upperKonvaLayer)) return;
    if (upperLayer.visible) {
      const rendered = exportLayerToCanvas(
        stage,
        upperKonvaLayer,
        project.width,
        project.height
      );
      lowerCtx.save();
      try {
        lowerCtx.globalAlpha = upperLayer.opacity;
        lowerCtx.globalCompositeOperation = upperLayer.blendMode;
        lowerCtx.drawImage(rendered, 0, 0);
      } finally {
        lowerCtx.restore();
      }
    }
    actions.deleteLayer(upperLayer.id);
    runtime.capabilities.syncLayers();
    actions.markRasterDirty(lowerLayer.id);
    stage.batchDraw();
    customMessage.success("图层合并成功");
  }

  function mergeObjectToObject(
    upperLayer: ObjectLayer,
    lowerLayer: ObjectLayer,
    upperKonvaLayer: Konva.Layer,
    lowerKonvaLayer: Konva.Layer,
    stage: Konva.Stage
  ): void {
    // 将上层的所有 Konva 节点移动到下层
    const children = [...upperKonvaLayer.getChildren()];
    children.forEach((node) => {
      if (node.name() === "object-node") {
        node.moveTo(lowerKonvaLayer);
      }
    });

    // 合并两者的 objects 数据
    const mergedObjects = [...lowerLayer.objects, ...upperLayer.objects];
    actions.updateLayerObjects(lowerLayer.id, mergedObjects);

    // 删除上层
    actions.deleteLayer(upperLayer.id);
    runtime.capabilities.syncLayers();
    stage.batchDraw();
    customMessage.success("图层合并成功");
  }

  return {
    rasterizeLayer,
    mergeDown,
  };
}
