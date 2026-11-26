// SPDX-License-Identifier: Apache-2.0
// Copyright 2025-2026 miaotouy(Github@miaotouy)
export type Space = "flat" | "sphere" | "hyperbolic";
type Vec = readonly number[];

const dot = (a: Vec, b: Vec) => a.reduce((s, x, i) => s + x * b[i], 0);
const norm = (a: Vec) => Math.sqrt(dot(a, a));
const scale = (a: Vec, k: number) => a.map((x) => x * k);
const clamp = (x: number) => Math.min(1, Math.max(-1, x));

function unit(v: Vec) {
  const r = norm(v);
  if (r < 1e-12)
    throw new Error("零向量没有方向；请关闭中心化或降低扣除强度。");
  return scale(v, 1 / r);
}

export function prepareGeometry(rows: readonly Vec[], center: boolean) {
  const d = rows[0]?.length;
  if (
    !d ||
    rows.some(
      (v) =>
        v.length !== d || !v.every(Number.isFinite) || !Number.isFinite(norm(v))
    )
  )
    throw new Error("样本含有空向量、非有限值或维度不一致。");
  const mean = Array<number>(d).fill(0);
  if (center)
    for (const v of rows)
      v.forEach((x, i) => {
        mean[i] += x / rows.length;
      });
  return rows.map((v) => v.map((x, i) => x - mean[i]));
}

export function removeDirection(v: Vec, axis: Vec, strength: number) {
  if (!strength) return [...v];
  const u = unit(axis);
  const projection = strength * dot(v, u);
  return v.map((x, i) => x - projection * u[i]);
}

// Unit-curvature hyperboloid, time coordinate first. A single scale for the
// entire corpus preserves relative radii and bounds cosh/sinh arguments.
export function fitGeometry(
  rows: readonly Vec[],
  space: Space
): (v: Vec) => number[] {
  if (space === "flat") return (v) => [...v];
  if (space === "sphere") return unit;
  const maxRadius = rows.reduce((m, v) => Math.max(m, norm(v)), 0);
  return (v) => {
    const r = norm(v);
    const radius = maxRadius ? 2 * (r / maxRadius) : 0;
    return [Math.cosh(radius), ...scale(v, r ? Math.sinh(radius) / r : 0)];
  };
}

export function mapGeometry(rows: readonly Vec[], space: Space) {
  return rows.map(fitGeometry(rows, space));
}

export function metric(a: Vec, b: Vec, space: Space) {
  if (space === "flat") return norm(a.map((x, i) => x - b[i]));
  const chord = a.reduce(
    (s, x, i) =>
      s + (x - b[i]) ** 2 * (space === "hyperbolic" && i === 0 ? -1 : 1),
    0
  );
  const half = Math.sqrt(Math.max(0, chord)) / 2;
  return 2 * (space === "sphere" ? Math.asin(clamp(half)) : Math.asinh(half));
}

export function travel(a: Vec, b: Vec, t: number, space: Space) {
  if (t <= 0) return [...a];
  if (t >= 1) return [...b];
  let left = 1 - t,
    right = t;
  if (space !== "flat") {
    const d = metric(a, b, space);
    if (space === "sphere" && Math.PI - d < 1e-7)
      throw new Error("两个端点接近球面对跖点，请另选端点以确定路径。");
    if (d > 1e-8) {
      const f = space === "sphere" ? Math.sin : Math.sinh;
      left = f((1 - t) * d) / f(d);
      right = f(t * d) / f(d);
    }
  }
  const point = a.map((x, i) => left * x + right * b[i]);
  return space === "sphere" ? unit(point) : point;
}
