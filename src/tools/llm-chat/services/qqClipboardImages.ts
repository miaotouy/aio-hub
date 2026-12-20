// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { fileUriToPath } from "@/utils/fileDropPaths";

/** QQ's rich clipboard refers to images in its Windows chat image cache. */
export function getQqClipboardImagePaths(html: string): string[] {
  const template = document.createElement("template");
  template.innerHTML = html;
  const paths: string[] = [];
  for (const image of template.content.querySelectorAll("img[src]")) {
    const path = fileUriToPath(image.getAttribute("src") ?? "");
    if (!path || !/^[a-z]:\\/i.test(path)) continue;
    if (!/\\nt_qq\\nt_data\\Pic\\/i.test(path)) continue;
    if (/[<>:"|?*\x00-\x1f]/.test(path.slice(2))) continue;
    if (path.split("\\").some((part) => /^\.{1,2} *$/.test(part))) continue;
    if (/\.(?:jpe?g|png|gif|webp|bmp|avif)$/i.test(path)) paths.push(path);
  }
  return paths;
}
