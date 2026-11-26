import { describe, expect, it } from "vitest";
import {
  mapGeometry,
  metric,
  prepareGeometry,
  removeDirection,
  travel,
} from "../geometryLab";

describe("geometry playground", () => {
  for (const space of ["flat", "sphere", "hyperbolic"] as const) {
    it(`${space}: travels at constant intrinsic speed`, () => {
      const [a, b] = mapGeometry(
        [
          [1, 2],
          [-2, 1],
        ],
        space
      );
      const d = metric(a, b, space);
      expect(d).toBeGreaterThan(0);
      expect(metric(a, a, space)).toBe(0);
      expect(metric(b, a, space)).toBeCloseTo(d, 10);
      const q = travel(a, b, 0.25, space);
      expect(metric(a, q, space)).toBeCloseTo(d / 4, 9);
      expect(metric(q, b, space)).toBeCloseTo(d * 0.75, 9);
    });
  }
  it("uses sphere angles and hyperbolic radial lengths", () => {
    const [u, v] = mapGeometry(
      [
        [1, 0],
        [0, 1],
      ],
      "sphere"
    );
    expect(metric(u, v, "sphere")).toBeCloseTo(Math.PI / 2);
    const [o, x, y] = mapGeometry(
      [
        [0, 0],
        [1, 0],
        [2, 0],
      ],
      "hyperbolic"
    );
    expect(metric(o, x, "hyperbolic")).toBeCloseTo(1);
    expect(metric(o, y, "hyperbolic")).toBeCloseTo(2);
  });
  it("centers and removes projection without mutating samples", () => {
    const rows = [
      [1, 2],
      [3, 4],
    ];
    expect(prepareGeometry(rows, true)).toEqual([
      [-1, -1],
      [1, 1],
    ]);
    expect(removeDirection(rows[0], [2, 0], 1)).toEqual([0, 2]);
    expect(rows).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });
  it("reports degenerate geometry", () => {
    expect(() => prepareGeometry([[1], [NaN]], false)).toThrow();
    expect(() => prepareGeometry([[1], [1, 2]], false)).toThrow();
    expect(() => mapGeometry([[0, 0]], "sphere")).toThrow();
    expect(() => travel([1, 0], [-1, 0], 0.5, "sphere")).toThrow();
  });
});
