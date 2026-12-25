// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { mergeStyleOptions, styleVariables } from "../styleUtils";

it("keeps legacy whole-element replacement and lets new overrides inherit by property", () => {
  const base = { strong: { color: "red", fontWeight: 400 } };
  const local = { strong: { enabled: true, fontWeight: 800 } };
  expect(styleVariables(mergeStyleOptions(base, local))).toEqual({
    "--md-strong-font-weight": "800",
  });
  const result = mergeStyleOptions(base, {
    strong: { ...local.strong, inherit: true },
  });
  base.strong.color = "blue";
  expect(styleVariables(result)).toEqual({
    "--md-strong-color": "red",
    "--md-strong-font-weight": "800",
  });
});

it("distinguishes pausing a layer from masking an element", () => {
  const base = { inlineCode: { color: "var(--primary-color)" } };
  const local = { inlineCode: { color: "red" } };
  expect(
    styleVariables(mergeStyleOptions(base, { ...local, globalEnabled: false }))
  ).toEqual({ "--md-inline-code-color": "var(--primary-color)" });
  expect(
    styleVariables(mergeStyleOptions({ ...base, globalEnabled: false }, local))
  ).toEqual({ "--md-inline-code-color": "red" });
  expect(
    styleVariables(mergeStyleOptions(base, { inlineCode: { enabled: false } }))
  ).toEqual({});
});
