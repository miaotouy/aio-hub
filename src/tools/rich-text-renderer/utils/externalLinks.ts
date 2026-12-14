// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { openExternalUrl } from "@/platform/modules/opener";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  isResourceLink,
  isHostAsset,
  type MessageResources,
} from "./messageResources";

const errorHandler = createModuleErrorHandler("RichTextExternalLinks");

/** Delegate message links to the host while preserving local anchors and downloads. */
export async function handleExternalLinkClick(
  event: MouseEvent,
  resources?: MessageResources
): Promise<void> {
  if (
    event.defaultPrevented ||
    event.button !== (event.type === "auxclick" ? 1 : 0)
  )
    return;

  // Avoid instanceof checks: HTML previews have their own DOM constructors.
  const target = event.target as Node | null;
  const element =
    target?.nodeType === 1 ? (target as Element) : target?.parentElement;
  const anchor = element?.closest("a[href], a[xlink\\:href]");
  if (!anchor) {
    const image = element?.closest("img[data-message-resource]");
    const source = image?.getAttribute("data-message-resource");
    if (resources && source && isResourceLink(source)) {
      event.preventDefault();
      await resources.open(source);
    }
    return;
  }
  const href = (
    anchor.getAttribute("href") ?? anchor.getAttribute("xlink:href")
  )?.trim();
  const source =
    href === "#" ? anchor.getAttribute("data-message-resource") : href;
  if (source && isResourceLink(source)) {
    event.preventDefault();
    if (resources) await resources.open(source);
    return;
  }
  if (anchor.hasAttribute("download")) return;
  if (!href || !/^(?:https?:|mailto:|\/\/)/i.test(href)) return;

  event.preventDefault();
  try {
    const url = new URL(href, anchor.baseURI).href;
    if (!isHostAsset(url)) await openExternalUrl(url);
  } catch (error) {
    errorHandler.handle(error, { userMessage: "打开链接失败，请稍后重试" });
  }
}

export function installExternalLinks(root: Document): () => void {
  root.addEventListener("click", handleExternalLinkClick);
  root.addEventListener("auxclick", handleExternalLinkClick);
  return () => {
    root.removeEventListener("click", handleExternalLinkClick);
    root.removeEventListener("auxclick", handleExternalLinkClick);
  };
}
