// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { windowBackgroundColor } from "./window-color";
it("preserves string colors and converts RGB/RGBA bytes to Electron ARGB", () => {
  expect(windowBackgroundColor("rgba(1, 2, 3, .5)")).toBe("rgba(1, 2, 3, .5)");
  expect(windowBackgroundColor([18, 52, 86, 128])).toBe("#80123456");
  expect(windowBackgroundColor([18, 52, 86])).toBe("#ff123456");
  for (const value of [[0, 0, 0, 256], [0, 0], [0, 0, 0.5], null])
    expect(() => windowBackgroundColor(value)).toThrow(TypeError);
});
