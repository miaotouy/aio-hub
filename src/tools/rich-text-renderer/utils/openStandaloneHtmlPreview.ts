// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isNativeRuntime } from "@/platform/core/env";
import { openBrowserWindow } from "@/platform/browser";
import { invoke } from "@/platform/native/core";
import { convertArrayBufferToBase64 } from "@/utils/base64";
import hostModule from "./preview-download-host.js?raw";
import downloadStyles from "./preview-download.css?inline";
import { withDownloadBridge } from "./previewDownloadBridge";
import { localizeCdnLinks } from "./cdnLocalizer";

/** Keep the standalone page independent of the WebView origin and of the chat frame's lifecycle. */
export async function openStandaloneHtmlPreview(
  content: string,
  title: string,
  policy: string,
  localize: boolean
): Promise<void> {
  const native = isNativeRuntime();
  // Reserve the tab during the click; bundling a local library can be asynchronous.
  const tab = native ? null : openBrowserWindow("about:blank", "_blank");
  if (!native && !tab) throw new Error("请允许此页面打开新标签页，再试一次");
  if (tab) tab.opener = null;
  try {
    const doc = document.implementation.createHTMLDocument(title);
    const charset = doc.createElement("meta");
    charset.setAttribute("charset", "utf-8");
    doc.head.prepend(charset);
    const csp = doc.createElement("meta");
    csp.httpEquiv = "Content-Security-Policy";
    csp.content = policy;
    doc.head.append(csp);
    const frame = doc.createElement("iframe");
    frame.setAttribute(
      "sandbox",
      "allow-scripts allow-forms allow-modals allow-popups"
    );
    frame.title = title;
    frame.style.cssText =
      "position:fixed;inset:0;width:100%;height:100%;border:0";
    if (localize) {
      const { replacements } = localizeCdnLinks(content);
      const bundles = new Map<string, string>();
      for (const { original, local } of replacements) {
        if (!bundles.has(local)) {
          const response = await fetch(local);
          if (!response.ok) throw new Error(`无法读取预览所需的脚本：${local}`);
          bundles.set(
            local,
            "data:text/javascript;base64," +
              (await convertArrayBufferToBase64(await response.arrayBuffer()))
          );
        }
        content = content.split(original).join(bundles.get(local)!);
      }
      if (bundles.size)
        csp.content = policy.replace(/script-src /, "script-src data: ");
    }
    // An opaque frame keeps generated scripts away from both the local file and the opener.
    frame.srcdoc = withDownloadBridge(content);
    doc.body.append(frame);
    const style = doc.createElement("style");
    style.textContent =
      downloadStyles +
      ".preview-download-notice{position:fixed;inset:auto 0 0}";
    doc.head.append(style);
    const host = doc.createElement("script");
    host.type = "module";
    host.textContent =
      hostModule +
      '\ninstallPreviewDownloads(document.querySelector("iframe"));';
    doc.body.append(host);
    const html = "<!doctype html>\n" + doc.documentElement.outerHTML;
    if (tab) {
      tab.document.open();
      tab.document.write(html);
      tab.document.close();
      return;
    }
    const [path] = await invoke<string[]>("write_temp_files", {
      source: "html-preview",
      files: [
        {
          filename: "preview.html",
          content_base64: await convertArrayBufferToBase64(
            new TextEncoder().encode(html)
          ),
        },
      ],
    });
    await invoke("open_path_force", { path });
  } catch (error) {
    tab?.close();
    throw error;
  }
}
