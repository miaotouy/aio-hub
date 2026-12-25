// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import {
  elements,
  variableName,
  type MarkdownElement,
  type StyleField,
} from "../../utils/styleUtils";

type Values = Partial<Record<StyleField, string>>;
export interface PreviewInfo {
  colors: Values;
  pairs: Partial<Record<StyleField, string[]>>;
  actual: Values;
  sources: Values;
  behavior?: string;
  contrast?: number;
  low?: boolean;
  markerContrast?: number;
  markerLow?: boolean;
}

// 保留 var() 的回退值、color-mix() 等函数内的逗号。
export function splitDual(value?: string): string[] | undefined {
  const body = value?.trim().match(/^light-dark\(([\s\S]*)\)$/i)?.[1];
  if (!body) return;
  let depth = 0,
    split = -1;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "(") depth++;
    if (body[i] === ")" && --depth < 0) return;
    if (depth === 0 && body[i] === ",") {
      if (split >= 0) return;
      split = i;
    }
  }
  if (depth || split < 0) return;
  const pair = [body.slice(0, split).trim(), body.slice(split + 1).trim()];
  if (pair.every(Boolean)) return pair;
}

export function contrastRatio(a: ArrayLike<number>, b: ArrayLike<number>) {
  function light(c: ArrayLike<number>) {
    const [r, g, b] = [0, 1, 2].map((i) => {
      const v = c[i] / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.05 + r * 0.2126 + g * 0.7152 + b * 0.0722;
  }
  const x = light(a),
    y = light(b);
  return Math.max(x, y) / Math.min(x, y);
}

// 用浏览器把半透明底色、文字及 color-mix 逐层合成到两个 sRGB 像素。
let pixelsContext: CanvasRenderingContext2D | null | undefined;
function measureContrast(target: Element) {
  const backgrounds: string[] = [];
  for (let el: Element | null = target; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.backgroundImage !== "none") return;
    // 壁纸是滚动区的兄弟层。只在上层背景已经完全遮住图片时给出比值。
    const wallpaper = el.getAttribute("data-proof-wallpaper");
    if (
      wallpaper === "snow" ||
      wallpaper === "image" ||
      (wallpaper === "global" &&
        style.getPropertyValue("--wallpaper-url").trim().startsWith("url("))
    )
      break;
    backgrounds.push(style.backgroundColor);
    if (style.backgroundColor.startsWith("rgb(")) break;
  }
  if (!pixelsContext) {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 1;
    pixelsContext = canvas.getContext("2d", { willReadFrequently: true });
  }
  const ctx = pixelsContext;
  if (!ctx) return;
  ctx.clearRect(0, 0, 2, 1);
  for (const color of backgrounds.reverse()) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 2, 1);
  }
  const style = getComputedStyle(target);
  ctx.fillStyle = style.color;
  ctx.fillRect(1, 0, 1, 1);
  const pixels = ctx.getImageData(0, 0, 2, 1).data;
  if (pixels[3] !== 255) return;
  const contrast = contrastRatio(pixels, pixels.subarray(4));
  const size = parseFloat(style.fontSize);
  const low =
    contrast <
    (size >= 24 || (size >= 18.67 && Number(style.fontWeight) >= 700)
      ? 3
      : 4.5);
  return { contrast, low };
}

export function readElement(
  el: Element,
  key: MarkdownElement,
  info: PreviewInfo
) {
  const node = getComputedStyle(el);
  const text =
    key === "paragraph" || key === "blockquote" || key === "alert"
      ? (el.querySelector(".markdown-paragraph-content") ?? el)
      : el;
  const ink = getComputedStyle(text);
  const box =
    key === "paragraph"
      ? ink
      : key === "table" && el.parentElement?.matches(".markdown-table-wrapper")
        ? getComputedStyle(el.parentElement)
        : node;
  const marker = el.querySelector(".quote-marker");
  const th = el.querySelector("th");
  for (const field of elements[key].fields) {
    let result: string | undefined;
    switch (field) {
      case "markerColor":
      case "markerWeight":
        if (marker)
          result =
            getComputedStyle(marker)[
              field === "markerColor" ? "color" : "fontWeight"
            ];
        break;
      case "headerBackground":
        if (th) result = getComputedStyle(th).backgroundColor;
        break;
      case "hoverColor":
        if (el.matches(":hover")) result = node.color;
        break;
      case "borderColor":
        result =
          key === "h1" || key === "h2"
            ? node.borderBottomColor
            : key === "paragraph"
              ? ink.borderLeftColor
              : node.borderLeftColor;
        break;
      case "backgroundColor":
        result =
          key === "paragraph" ? ink.backgroundColor : node.backgroundColor;
        break;
      case "boxShadow":
      case "borderRadius":
        result = box[field];
        break;
      case "marginBlock":
        result = (key === "table" ? box : node).marginBlock;
        break;
      case "textDecoration":
        result =
          key === "paragraph"
            ? ink.textDecorationLine
            : node.textDecorationLine;
        break;
      default:
        result = ink[field];
    }
    if (result) info.actual[field] = result;
    const variable = node.getPropertyValue(variableName(key, field)).trim();
    if (variable && !info.sources[field])
      info.sources[field] = "CSS · " + variable;
  }
  if (info.actual.color) Object.assign(info, measureContrast(text));
  if (key === "quote" && marker) {
    const result = measureContrast(marker);
    info.markerContrast = result?.contrast;
    info.markerLow = result?.low;
  }
}
