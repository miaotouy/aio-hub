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

import { ref, computed } from "vue";
import type {
  HybridLayer,
  SketchObject,
  RasterLayer,
  ObjectLayer,
} from "../types";

export type HistoryEntry =
  | {
      type: "raster-pixels";
      layerId: string;
      rect: { x: number; y: number; width: number; height: number };
      before: ImageData;
      after: ImageData;
    }
  | { type: "object-add"; layerId: string; object: SketchObject }
  | {
      type: "object-remove";
      layerId: string;
      object: SketchObject;
      index?: number;
    }
  | {
      type: "object-modify";
      layerId: string;
      objectId: string;
      before: Partial<SketchObject>;
      after: Partial<SketchObject>;
    }
  | {
      type: "object-reorder";
      layerId: string;
      before: string[];
      after: string[];
    }
  | {
      type: "layer-add";
      layer: HybridLayer;
      index: number;
      activeBefore: string;
    }
  | {
      type: "layer-remove";
      layer: HybridLayer;
      index: number;
      imageData?: ImageData;
      activeBefore: string;
      activeAfter: string;
    }
  | {
      type: "layer-merge";
      upper: RasterLayer | ObjectLayer;
      lowerId: string;
      activeBefore: string;
      upperPixels?: ImageData;
      // 回放时与目标画布交换，历史里只保留另一面的像素。
      lowerPixels?: ImageData;
    }
  | { type: "layer-reorder"; before: string[]; after: string[] }
  | {
      type: "layer-modify";
      layerId: string;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    }
  | {
      type: "layer-rasterize";
      layerId: string;
      beforeLayer: ObjectLayer;
      afterLayer: RasterLayer;
      imageData: ImageData;
    };

export function useHybridHistory(maxDepth = 80) {
  const undoStack = ref<HistoryEntry[]>([]);
  const redoStack = ref<HistoryEntry[]>([]);

  const canUndo = computed(() => undoStack.value.length > 0);
  const canRedo = computed(() => redoStack.value.length > 0);

  function pushEntry(entry: HistoryEntry) {
    undoStack.value.push(entry);
    redoStack.value = []; // 每次新操作清空重做栈

    if (undoStack.value.length > maxDepth) {
      undoStack.value.shift(); // 丢弃最早的记录
    }
  }

  function clearHistory() {
    undoStack.value = [];
    redoStack.value = [];
  }

  return {
    undoStack,
    redoStack,
    canUndo,
    canRedo,
    pushEntry,
    clearHistory,
  };
}
