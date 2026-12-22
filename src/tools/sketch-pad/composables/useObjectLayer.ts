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
import type {
  SketchObject,
  RectObject,
  EllipseObject,
  StarObject,
  LineObject,
  ArrowObject,
  TextObject,
  ImageObject,
} from "../types";

export function isObjectLocked(node: Konva.Node): boolean {
  return node.getAttr("locked") === true;
}

export function useObjectLayer() {
  function createRectNode(obj: RectObject): Konva.Rect {
    return new Konva.Rect({
      id: obj.id,
      name: "object-node",
      x: obj.x,
      y: obj.y,
      width: obj.width,
      height: obj.height,
      rotation: obj.rotation,
      opacity: obj.opacity,
      scaleX: obj.scaleX ?? 1,
      scaleY: obj.scaleY ?? 1,
      locked: obj.locked,
      draggable: !obj.locked,
      fill: obj.fill || undefined,
      stroke: obj.stroke,
      strokeWidth: obj.strokeWidth,
      cornerRadius: obj.cornerRadius,
      dash: obj.dash || undefined,
    });
  }

  function createEllipseNode(obj: EllipseObject): Konva.Ellipse {
    return new Konva.Ellipse({
      id: obj.id,
      name: "object-node",
      x: obj.x + obj.width / 2,
      y: obj.y + obj.height / 2,
      radiusX: obj.width / 2,
      radiusY: obj.height / 2,
      rotation: obj.rotation,
      opacity: obj.opacity,
      scaleX: obj.scaleX ?? 1,
      scaleY: obj.scaleY ?? 1,
      locked: obj.locked,
      draggable: !obj.locked,
      fill: obj.fill || undefined,
      stroke: obj.stroke,
      strokeWidth: obj.strokeWidth,
      dash: obj.dash || undefined,
    });
  }

  function createStarNode(obj: StarObject): Konva.Star {
    const outerRadius = obj.outerRadius || Math.min(obj.width, obj.height) / 2;
    return new Konva.Star({
      id: obj.id,
      name: "object-node",
      x: obj.x + obj.width / 2,
      y: obj.y + obj.height / 2,
      numPoints: obj.numPoints,
      innerRadius: obj.innerRadius,
      outerRadius,
      rotation: obj.rotation,
      opacity: obj.opacity,
      scaleX: obj.scaleX ?? 1,
      scaleY: obj.scaleY ?? 1,
      locked: obj.locked,
      draggable: !obj.locked,
      fill: obj.fill || undefined,
      stroke: obj.stroke,
      strokeWidth: obj.strokeWidth,
      dash: obj.dash || undefined,
    });
  }

  function createLineNode(obj: LineObject): Konva.Line {
    return new Konva.Line({
      id: obj.id,
      name: "object-node",
      x: obj.x,
      y: obj.y,
      points: [
        obj.points[0].x,
        obj.points[0].y,
        obj.points[1].x,
        obj.points[1].y,
      ],
      rotation: obj.rotation,
      opacity: obj.opacity,
      scaleX: obj.scaleX ?? 1,
      scaleY: obj.scaleY ?? 1,
      locked: obj.locked,
      draggable: !obj.locked,
      stroke: obj.stroke,
      strokeWidth: obj.strokeWidth,
      dash: obj.dash || undefined,
      lineCap: obj.lineCap,
    });
  }

  function createArrowNode(obj: ArrowObject): Konva.Arrow {
    return new Konva.Arrow({
      id: obj.id,
      name: "object-node",
      x: obj.x,
      y: obj.y,
      points: [
        obj.points[0].x,
        obj.points[0].y,
        obj.points[1].x,
        obj.points[1].y,
      ],
      rotation: obj.rotation,
      opacity: obj.opacity,
      scaleX: obj.scaleX ?? 1,
      scaleY: obj.scaleY ?? 1,
      locked: obj.locked,
      draggable: !obj.locked,
      stroke: obj.stroke,
      strokeWidth: obj.strokeWidth,
      pointerLength: obj.arrowSize,
      pointerWidth: obj.arrowSize,
      dash: obj.dash || undefined,
      lineCap: obj.lineCap,
    });
  }

  function createTextNode(obj: TextObject): Konva.Text {
    // autoSize 模式下不设置 width/height，让 Konva 自动计算
    const isAutoSize = obj.autoSize === true;
    return new Konva.Text({
      id: obj.id,
      name: "object-node",
      x: obj.x,
      y: obj.y,
      text: obj.content,
      fontSize: obj.fontSize,
      fontFamily: obj.fontFamily,
      fontStyle: `${obj.fontStyle} ${obj.fontWeight}`.trim(),
      align: obj.textAlign,
      fill: obj.color,
      rotation: obj.rotation,
      opacity: obj.opacity,
      scaleX: obj.scaleX ?? 1,
      scaleY: obj.scaleY ?? 1,
      locked: obj.locked,
      draggable: !obj.locked,
      width: isAutoSize ? undefined : obj.width > 0 ? obj.width : undefined,
      height: isAutoSize ? undefined : obj.height > 0 ? obj.height : undefined,
    });
  }

  /**
   * 创建图片占位节点（同步版本，用于初始渲染）
   * 实际图片加载由 useImageAsset.loadImageNode 异步完成
   */
  function createImagePlaceholderNode(obj: ImageObject): Konva.Image {
    return new Konva.Image({
      image: undefined,
      id: obj.id,
      name: "object-node",
      x: obj.x,
      y: obj.y,
      width: obj.width,
      height: obj.height,
      rotation: obj.rotation,
      opacity: obj.opacity,
      scaleX: obj.scaleX ?? 1,
      scaleY: obj.scaleY ?? 1,
      draggable: !obj.locked,
      fill: "#f0f0f0",
      stroke: "#cccccc",
      strokeWidth: 1,
      dash: [4, 4],
      assetId: obj.assetId,
      cachedRelativePath: obj.cachedRelativePath,
      naturalWidth: obj.naturalWidth,
      naturalHeight: obj.naturalHeight,
      locked: obj.locked,
    });
  }

  function createKonvaNode(obj: SketchObject): Konva.Node {
    switch (obj.type) {
      case "rect":
        return createRectNode(obj as RectObject);
      case "ellipse":
        return createEllipseNode(obj as EllipseObject);
      case "star":
        return createStarNode(obj as StarObject);
      case "line":
        return createLineNode(obj as LineObject);
      case "arrow":
        return createArrowNode(obj as ArrowObject);
      case "text":
        return createTextNode(obj as TextObject);
      case "image":
        return createImagePlaceholderNode(obj as ImageObject);
      default:
        throw new Error(`未知的对象类型: ${(obj as any).type}`);
    }
  }

  function serializeKonvaNode(node: Konva.Node): SketchObject {
    const id = node.id();
    const type = node.className.toLowerCase() as any;
    const x = node.x();
    const y = node.y();
    const width = node.width();
    const height = node.height();
    const rotation = node.rotation();
    const opacity = node.opacity();
    const locked = isObjectLocked(node);

    const scaleX = node.scaleX();
    const scaleY = node.scaleY();

    const base = {
      id,
      type,
      x,
      y,
      width,
      height,
      rotation,
      opacity,
      locked,
      scaleX,
      scaleY,
    };

    if (node instanceof Konva.Image) {
      return {
        ...base,
        type: "image",
        assetId: node.getAttr("assetId") ?? "",
        cachedRelativePath: node.getAttr("cachedRelativePath"),
        naturalWidth: node.getAttr("naturalWidth") ?? width,
        naturalHeight: node.getAttr("naturalHeight") ?? height,
      };
    }

    if (node instanceof Konva.Rect) {
      return {
        ...base,
        type: "rect",
        fill: node.fill() || null,
        stroke: node.stroke() || "#000000",
        strokeWidth: node.strokeWidth() || 1,
        cornerRadius: node.cornerRadius() || 0,
        dash: node.dash() || null,
      } as RectObject;
    } else if (node instanceof Konva.Ellipse) {
      return {
        ...base,
        type: "ellipse",
        x: x - width / 2,
        y: y - height / 2,
        fill: node.fill() || null,
        stroke: node.stroke() || "#000000",
        strokeWidth: node.strokeWidth() || 1,
        dash: node.dash() || null,
      } as EllipseObject;
    } else if (node instanceof Konva.Star) {
      const outerRadius = node.outerRadius();
      return {
        ...base,
        type: "star",
        x: x - outerRadius,
        y: y - outerRadius,
        width: outerRadius * 2,
        height: outerRadius * 2,
        fill: node.fill() || null,
        stroke: node.stroke() || "#000000",
        strokeWidth: node.strokeWidth() || 1,
        numPoints: node.numPoints(),
        innerRadius: node.innerRadius(),
        outerRadius,
        dash: node.dash() || null,
      } as StarObject;
    } else if (node instanceof Konva.Line && !(node instanceof Konva.Arrow)) {
      const pts = node.points();
      return {
        ...base,
        type: "line",
        points: [
          { x: pts[0], y: pts[1] },
          { x: pts[2], y: pts[3] },
        ],
        stroke: node.stroke() || "#000000",
        strokeWidth: node.strokeWidth() || 1,
        dash: node.dash() || null,
        lineCap: node.lineCap() as LineObject["lineCap"],
      } as LineObject;
    } else if (node instanceof Konva.Arrow) {
      const pts = node.points();
      return {
        ...base,
        type: "arrow",
        points: [
          { x: pts[0], y: pts[1] },
          { x: pts[2], y: pts[3] },
        ],
        stroke: node.stroke() || "#000000",
        strokeWidth: node.strokeWidth() || 1,
        arrowSize: node.pointerLength() || 10,
        dash: node.dash() || null,
        lineCap: node.lineCap() as ArrowObject["lineCap"],
      } as ArrowObject;
    } else if (node instanceof Konva.Text) {
      const fontStyleStr = node.fontStyle();
      const isBold = fontStyleStr.includes("bold");
      const isItalic = fontStyleStr.includes("italic");
      // 判断 autoSize：如果 Konva 节点没有显式设置 width（attrs 中无 width），则为自适应模式
      const hasExplicitWidth =
        node.attrs.width !== undefined && node.attrs.width !== null;
      const autoSize = !hasExplicitWidth;
      return {
        ...base,
        type: "text",
        content: node.text(),
        fontSize: node.fontSize(),
        fontFamily: node.fontFamily(),
        fontWeight: isBold ? "bold" : "normal",
        fontStyle: isItalic ? "italic" : "normal",
        textAlign: node.align() as any,
        color: node.fill() as string,
        backgroundColor: null,
        lineHeight: node.lineHeight(),
        autoSize,
      } as TextObject;
    }

    throw new Error(`不支持序列化的节点类型: ${node.className}`);
  }

  return {
    createKonvaNode,
    createImagePlaceholderNode,
    serializeKonvaNode,
  };
}
