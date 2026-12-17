// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { effectScope } from "vue";
import { expect, it, vi } from "vitest";
import { normalizeCanvasRelativePath } from "@/shared/canvas/paths";
import { preparePreviewResources } from "../utils/previewResources";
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
  const scope = effectScope();
  vi.useFakeTimers();
  try {
    const preview = scope.run(() =>
      useCanvasPreview({
        canvasId: () => "cp_20260811_abc123",
        basePath: () => "C:/canvas",
        readFile: async () =>
          '<html><head><link rel="stylesheet" href="./style.css"></head><body><script src="app.js"></script></body></html>',
        previewOverrides: () => ({
          "style.css": "body { color: red; }",
          "app.js": "window.__previewed = true;",
        }),
      })
    )!;
    await preview.forceRefresh();
    expect(preview.previewSrcdoc.value).toContain(
      '<style data-canvas-preview-overlay="style.css">body { color: red; }</style>'
    );
    expect(preview.previewSrcdoc.value).toContain("window.__previewed = true;");
    expect(preview.previewSrcdoc.value).not.toContain('src="app.js"');
  } finally {
    scope.stop();
    vi.useRealTimers();
  }
});

it("does not publish an earlier render after a newer preview registration completes", async () => {
  const scope = effectScope();
  vi.useFakeTimers();
  try {
    let finish!: (value: string) => void;
    let calls = 0;
    const preview = scope.run(() =>
      useCanvasPreview({
        canvasId: () => "cp_20260811_abc123",
        basePath: () => "C:/canvas",
        readFile: async () => "<html><head></head><body>preview</body></html>",
        previewRevision: () => "saved",
        beginPreview: async () =>
          ++calls === 1
            ? new Promise<string>((resolve) => {
                finish = resolve;
              })
            : "new-render",
      })
    )!;
    preview.refreshPreview();
    await vi.advanceTimersByTimeAsync(300);
    preview.refreshPreview();
    await vi.advanceTimersByTimeAsync(300);
    expect(preview.previewSessionId.value).toBe("new-render");
    finish("old-render");
    await Promise.resolve();
    await Promise.resolve();
    expect(preview.previewSessionId.value).toBe("new-render");
    expect(preview.previewSrcdoc.value).toContain('sessionId: "new-render"');
  } finally {
    scope.stop();
    vi.useRealTimers();
  }
});

it("resolves draft modules and CSS through unchanged parents, retaining nested resource paths and cycles", async () => {
  const disk: Record<string, string> = {
    "lib/main.js": `export { value } from './data.js?v=1';`,
    "css/main.css": `@import url('./layout/grid.css') screen;`,
  };
  const overrides = {
    "lib/data.js": `import './main.js'; export const value = 'draft';`,
    "css/layout/grid.css": `body { background: url(../../assets/bg.png) }`,
  };
  const { html, modules } = await preparePreviewResources(
    `<!doctype html><html lang="zh"><head><link rel="stylesheet" href="../css/main.css"></head><body><script type="module" src="../lib/main.js"></script></body></html>`,
    "pages/index.html",
    overrides,
    async (path) => disk[path] ?? null
  );
  expect(html).toContain('lang="zh"');
  expect(html).toContain("@media screen");
  expect(html).toContain("../assets/bg.png");
  expect(modules.get("lib/main.js")).toContain("@canvas/lib/data.js?v=1");
  expect(modules.get("lib/data.js?v=1")).toContain("'draft'");
  expect(modules.get("lib/data.js?v=1")).toContain("@canvas/lib/main.js");
});
