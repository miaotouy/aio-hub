// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
/** 像素边界包含起点，排除终点。手动预览和角色批处理使用相同的分格与去底规则。 */
export function gridCuts(length: number, count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 12 || count > length)
    throw Error("行列数须为 1 到 12，且不能超过图片像素数");
  return Array.from({ length: count + 1 }, (_, i) =>
    Math.round((i * length) / count)
  );
}
export function sheetRects(xs: number[], ys: number[]) {
  return ys.slice(0, -1).flatMap((y, row) =>
    xs.slice(0, -1).map((x, col) => ({
      x,
      y,
      width: xs[col + 1] - x,
      height: ys[row + 1] - y,
    }))
  );
}
export function checkSheetSize(width: number, height: number) {
  if (
    width < 1 ||
    height < 1 ||
    width * height > 16777216 ||
    Math.max(width, height) > 8192
  )
    throw Error("请选用不超过 1600 万像素、单边不超过 8192 像素的图片");
}
/** 从四条边向内填充，保留被轮廓围住的同色细节和原有半透明度。 */
export function clearConnectedBackground(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  color: string,
  tolerance: number
) {
  if (
    !/^#[a-f0-9]{6}$/i.test(color) ||
    !Number.isInteger(tolerance) ||
    tolerance < 0 ||
    tolerance > 255
  )
    throw Error("请检查底色和容差");
  const rgb = Number.parseInt(color.slice(1), 16),
    r = rgb >> 16,
    g = (rgb >> 8) & 255,
    b = rgb & 255;
  const seen = new Uint8Array(width * height),
    queue = new Uint32Array(width * height);
  let head = 0,
    tail = 0;
  function visit(pixel: number) {
    if (seen[pixel]) return;
    seen[pixel] = 1;
    const i = pixel * 4;
    if (
      data[i + 3] === 0 ||
      Math.max(
        Math.abs(data[i] - r),
        Math.abs(data[i + 1] - g),
        Math.abs(data[i + 2] - b)
      ) <= tolerance
    ) {
      queue[tail++] = pixel;
      data[i + 3] = 0;
    }
  }
  for (let x = 0; x < width; x++) {
    visit(x);
    visit((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    visit(y * width);
    visit(y * width + width - 1);
  }
  while (head < tail) {
    const p = queue[head++],
      x = p % width;
    if (x > 0) visit(p - 1);
    if (x + 1 < width) visit(p + 1);
    if (p >= width) visit(p - width);
    if (p + width < width * height) visit(p + width);
  }
}

export interface SheetRequest {
  rows: number;
  columns: number;
  /** 从 1 起算，按行排列。 */
  cells: number[];
  background?: string;
  tolerance: number;
}
export function sheetRequest(input: unknown): SheetRequest {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw Error("sheet 需要填写行数和列数");
  const {
    rows,
    columns,
    cells,
    background,
    tolerance = 24,
  } = input as SheetRequest;
  if (
    !Number.isInteger(rows) ||
    !Number.isInteger(columns) ||
    rows < 1 ||
    columns < 1 ||
    rows > 12 ||
    columns > 12
  )
    throw Error("拼图行列数需为 1 到 12 的整数");
  if (
    cells !== undefined &&
    (!Array.isArray(cells) ||
      !cells.length ||
      cells.length > rows * columns ||
      new Set(cells).size !== cells.length ||
      cells.some((n) => !Number.isInteger(n) || n < 1 || n > rows * columns))
  )
    throw Error("cells 需要从 1 开始的有效格号，每格只能选择一次");
  if (
    background !== undefined &&
    (typeof background !== "string" || !/^#[a-f0-9]{6}$/i.test(background))
  )
    throw Error("background 需要 #RRGGBB 格式的底色");
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255)
    throw Error("tolerance 需为 0 到 255 的整数");
  return {
    rows,
    columns,
    cells: cells ?? Array.from({ length: rows * columns }, (_, i) => i + 1),
    background,
    tolerance,
  };
}
