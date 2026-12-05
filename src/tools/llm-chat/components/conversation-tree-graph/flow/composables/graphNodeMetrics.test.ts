// Copyright 2026 miaotouy(Github@miaotouy)
import { describe, expect, it } from "vitest";
import {
  GRAPH_NODE_WIDTH_MAX,
  GRAPH_NODE_WIDTH_MIN,
  estimateGraphNodeWidth,
  resolveGraphNodeWidth,
  resolveGraphPreviewLines,
} from "./graphNodeMetrics";

describe("tree graph node metrics", () => {
  it("gives assistant replies more reading space at each body length", () => {
    for (const length of [0, 400, 1600]) {
      expect(estimateGraphNodeWidth(length, "assistant")).toBeGreaterThan(
        estimateGraphNodeWidth(length, "user")
      );
      expect(estimateGraphNodeWidth(length, "user")).toBe(
        estimateGraphNodeWidth(length)
      );
    }
  });

  it("keeps short messages narrow and grows with the body", () => {
    expect(estimateGraphNodeWidth(0)).toBe(GRAPH_NODE_WIDTH_MIN);
    expect(estimateGraphNodeWidth(400)).toBeGreaterThan(GRAPH_NODE_WIDTH_MIN);
    expect(estimateGraphNodeWidth(400)).toBeLessThan(
      estimateGraphNodeWidth(1600)
    );
    expect(estimateGraphNodeWidth(1_000_000)).toBe(GRAPH_NODE_WIDTH_MAX);
  });

  it("never leaves the width range for negative or missing input", () => {
    expect(estimateGraphNodeWidth(-10)).toBe(GRAPH_NODE_WIDTH_MIN);
    expect(resolveGraphNodeWidth(undefined, false)).toBe(GRAPH_NODE_WIDTH_MIN);
  });

  it("narrows compact cards and grants wider cards more preview lines", () => {
    expect(resolveGraphNodeWidth(400, true)).toBeLessThan(
      resolveGraphNodeWidth(400, false)
    );
    expect(resolveGraphPreviewLines(GRAPH_NODE_WIDTH_MAX, false)).toBeGreaterThan(
      resolveGraphPreviewLines(undefined, false)
    );
  });

  it("bounds preview lines for extreme widths", () => {
    expect(resolveGraphPreviewLines(10, false)).toBe(4);
    expect(resolveGraphPreviewLines(10_000, false)).toBe(8);
    expect(resolveGraphPreviewLines(10, true)).toBe(3);
    expect(resolveGraphPreviewLines(10_000, true)).toBe(5);
  });
});
