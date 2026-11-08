// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { normalizeCanvasRelativePath } from "@/shared/canvas/paths";
import { useCanvasPreview } from "../composables/useCanvasPreview";
vi.mock("@/platform/native/core", () => ({
  convertFileSrc: () => "asset://localhost/canvas",
}));
it.each([
  "../outside.txt",
  "nested/../../outside.txt",
  "C:/outside.txt",
  "\\\\server\\share\\outside.txt",
  "/outside.txt",
  "nested//file.txt",
  ".GIT/config",
  "src/.canvas.json",
  "NUL.html",
  "src/style.css:stream",
])("rejects unsafe project paths: %s", (filepath) => {
  expect(() => normalizeCanvasRelativePath(filepath)).toThrow();
});
it("normalizes portable relative paths", () => {
  expect(normalizeCanvasRelativePath("src\\components\\App.vue")).toBe(
    "src/components/App.vue"
  );
});
it("inlines candidate HTML, CSS and JS in the isolated preview", async () => {
  vi.useFakeTimers();
  try {
    const preview = useCanvasPreview({
      canvasId: () => "cp_20260811_abc123",
      basePath: () => "C:/canvas",
      readFile: async () =>
        '<html><head><link rel="stylesheet" href="./style.css"></head><body><script src="app.js"></script></body></html>',
      previewOverrides: () => ({
        "style.css": "body { color: red; }",
        "app.js": "window.__previewed = true;",
      }),
    });
    preview.refreshPreview();
    await vi.advanceTimersByTimeAsync(300);
    expect(preview.previewSrcdoc.value).toContain(
      '<style data-canvas-preview-overlay="style.css">body { color: red; }</style>'
    );
    expect(preview.previewSrcdoc.value).toContain("window.__previewed = true;");
    expect(preview.previewSrcdoc.value).not.toContain('src="app.js"');
  } finally {
    vi.useRealTimers();
  }
});
