// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { ref, onScopeDispose } from "vue";
import { debounce } from "lodash-es";
import { createCanvasHtmlPreview } from "@/platform/modules/html-preview";
import { isElectronRuntime } from "@/platform/core/env";
import { createModuleLogger } from "@/utils/logger";

import { preparePreviewResources, encodePath } from "../utils/previewResources";
import sandbox from "../utils/previewSandbox.js?raw";

const logger = createModuleLogger("Canvas/Preview");
export interface ConsoleMessage {
  id: string;
  level: "log" | "warn" | "error" | "info";
  args: string[];
  timestamp: number;
}

function buildDocument(
  html: string,
  base: string,
  entry: string,
  sessionId: string,
  modules: Map<string, string | null>,
  overrides: string[],
  capture: boolean
) {
  const local = isElectronRuntime() ? "aiohub://canvas-preview" : "asset:";
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob: ${local} http: https:; style-src 'unsafe-inline' ${local} http: https:; img-src data: blob: ${local} http: https:; font-src data: ${local} http: https:; media-src data: blob: ${local} http: https:; connect-src http: https: ws: wss:; frame-src http: https:; object-src 'none'; form-action 'none'">`;
  const directory = encodePath(entry).split("/").slice(0, -1).join("/");
  const href = (base + (directory ? directory + "/" : ""))
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;");
  const config = JSON.stringify({
    base,
    entry,
    modules: [...modules],
    overrides,
    capture,
  }).replace(/</g, "\\u003c");
  const script = sandbox.replace(
    "__CANVAS_PREVIEW_CONFIG__",
    () => `{sessionId: ${JSON.stringify(sessionId)}, ...${config}}`
  );
  const head = `${csp}<base href="${href}"><script>${script}</script>`;
  // Insert before any project script, preserving standards mode and element attributes.
  return html.replace(
    /^(?:\s*<!doctype[^>]*>)?(?:\s*<html\b[^>]*>)?(?:\s*<head\b[^>]*>)?/i,
    (prefix) => prefix + head
  );
}

export function useCanvasPreview(options: {
  canvasId: () => string | null;
  basePath: () => string | null;
  entryFile?: () => string;
  readFile: (canvasId: string, path: string) => Promise<string | null>;
  previewOverrides?: () => Record<string, string>;
  previewRevision?: () => string;
  capture?: boolean;
  beginPreview?: (
    canvasId: string,
    revision: string,
    generation: number
  ) => Promise<string>;
}) {
  const previewSrc = ref("");
  const previewSessionId = ref("");
  const previewSrcdoc = ref("");
  const previewError = ref("");
  const isRefreshing = ref(false);
  const consoleMessages = ref<ConsoleMessage[]>([]);
  const htmlPreview = createCanvasHtmlPreview();
  let generation = 0,
    disposed = false;

  function resetPreview() {
    generation++;
    refreshPreview.cancel();
    previewSrc.value =
      previewSrcdoc.value =
      previewSessionId.value =
      previewError.value =
        "";
    isRefreshing.value = false;
  }
  async function renderPreview() {
    const current = ++generation;
    const canvasId = options.canvasId();
    const path = options.basePath();
    const entry = options.entryFile?.() || "index.html";
    const revision = options.previewRevision?.() || "";
    const overrides = options.previewOverrides?.() || {};
    if (!canvasId || !path || (options.beginPreview && !revision)) return;
    const stale = () =>
      disposed ||
      current !== generation ||
      canvasId !== options.canvasId() ||
      revision !== (options.previewRevision?.() || "");
    isRefreshing.value = true;
    previewError.value = "";
    try {
      const read = (file: string) =>
        stale() ? Promise.resolve(null) : options.readFile(canvasId, file);
      const content = Object.prototype.hasOwnProperty.call(overrides, entry)
        ? overrides[entry]
        : await read(entry);
      if (stale()) return;
      if (content === null) throw new Error(`找不到画布入口文件：${entry}`);
      const { html, modules } = await preparePreviewResources(
        content,
        entry,
        overrides,
        read
      );
      if (stale()) return;
      const sessionId = options.beginPreview
        ? await options.beginPreview(canvasId, revision, current)
        : crypto.randomUUID();
      if (stale()) return;
      const source = await htmlPreview.render(
        { canvasId, basePath: path },
        (base) =>
          buildDocument(
            html,
            base,
            entry,
            sessionId,
            modules,
            Object.keys(overrides),
            !!options.capture
          )
      );
      if (stale()) return;
      previewSessionId.value = sessionId;
      previewSrcdoc.value = source.srcdoc;
      previewSrc.value = source.src;
    } catch (error) {
      if (!stale()) {
        resetPreview();
        previewError.value =
          error instanceof Error ? error.message : "预览加载失败，请重试";
        logger.warn("更新画布预览失败", error);
      }
    } finally {
      if (current === generation) isRefreshing.value = false;
    }
  }
  const refreshPreview = debounce(renderPreview, 300);
  function forceRefresh() {
    refreshPreview.cancel();
    return renderPreview();
  }
  onScopeDispose(() => {
    disposed = true;
    resetPreview();
    void htmlPreview
      .dispose()
      .catch((error) => logger.warn("释放画布预览失败", error));
  });
  return {
    previewSrc,
    previewSessionId,
    previewSrcdoc,
    previewError,
    isRefreshing,
    consoleMessages,
    refreshPreview,
    forceRefresh,
    resetPreview,
    clearConsole: () => {
      consoleMessages.value = [];
    },
  };
}
