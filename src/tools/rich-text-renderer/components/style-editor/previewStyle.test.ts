// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { contrastRatio, splitDual } from "./previewStyle";

it("preserves nested color functions when editing one side of light-dark", () => {
  const light = "var(--ink, rgb(10, 20, 30))";
  const dark = "color-mix(in srgb, var(--primary-color) 20%, transparent)";
  expect(splitDual(`light-dark(${light}, ${dark})`)).toEqual([light, dark]);
  expect(splitDual(dark)).toBeUndefined();
});

it("uses relative luminance for text on both light and dark backgrounds", () => {
  const orange = [238, 171, 65];
  expect(contrastRatio(orange, [237, 234, 222])).toBeCloseTo(1.65);
  expect(contrastRatio(orange, [24, 48, 56])).toBeCloseTo(6.94);
});
