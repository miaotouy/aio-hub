// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Directive, InjectionKey } from "vue";
import type MarkdownIt from "markdown-it";

/** Keep file destinations as tokens for the scoped click handler, not browser navigation. */
export function enableMessageFileLinks(md: MarkdownIt) {
  const validate = md.validateLink;
  md.validateLink = (url) => /^file:\/\/\//i.test(url) || validate(url);
}

/** Only the message owner can resolve a reference against a branch or workspace. */
export interface MessageResources {
  image(source: string): Promise<string>;
  open(source: string): Promise<void>;
}
export const messageResourcesKey: InjectionKey<MessageResources | undefined> =
  Symbol("message-resources");

export function attachmentId(source: string) {
  // markdown-it percent-encodes the full-width brackets in destinations.
  return /^(?:file:\/\/)?(?:【|%E3%80%90)file::([\w-]+)(?:】|%E3%80%91)$/i.exec(
    source
  )?.[1];
}

export function isHostAsset(source: string) {
  if (/^asset:/i.test(source)) return true;
  if (!/^(?:https?:|\/\/)/i.test(source)) return false;
  try {
    return new URL(source, "https://localhost").hostname === "asset.localhost";
  } catch {
    return false;
  }
}
export function isResourceLink(source: string) {
  return (
    /^(?:file:\/\/|workspace:|appdata:\/\/)/i.test(source) ||
    !!attachmentId(source) ||
    isHostAsset(source)
  );
}

export function isResourceImage(source: string) {
  // Existing absolute images (e.g. pasted chat logs) keep their renderer fallback.
  return (
    /^(?:workspace:|appdata:\/\/)/i.test(source) ||
    !!attachmentId(source) ||
    ((/^file:\/\//i.test(source) || isHostAsset(source)) &&
      /(?:[\\/]|%2f|%5c)chat-workspaces(?:[\\/]|%2f|%5c)/i.test(source))
  );
}

/** Move local destinations out of navigation attributes before V1 sanitization. */
export function prepareResourceHtml(
  html: string,
  resources?: MessageResources
) {
  if (!resources || !/<(?:img|a)\b/i.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  let changed = false;
  for (const element of template.content.querySelectorAll(
    "a[href], img[src]"
  )) {
    const link = element.localName === "a";
    const attr = link ? "href" : "src";
    const source = element.getAttribute(attr)!.trim();
    if (link ? isResourceLink(source) : isResourceImage(source)) {
      changed = true;
      element.setAttribute("data-message-resource", source);
      if (link) element.setAttribute("href", "#");
      else element.removeAttribute("src");
    }
  }
  return changed ? template.innerHTML : html;
}

// A v-html block can be replaced during streaming; ignore obsolete resolutions.
const loading = new WeakMap<HTMLImageElement, string>();
function loadImage(img: HTMLImageElement, resources: MessageResources) {
  const source = img.dataset.messageResource;
  if (!source || !isResourceImage(source)) {
    if (loading.delete(img)) img.onerror = null;
    return;
  }
  if (loading.get(img) === source) return;
  loading.set(img, source);
  img.removeAttribute("src");
  const originalAlt = img.alt;
  const fail = () => {
    if (img.dataset.messageResource !== source) return;
    img.alt =
      attachmentId(source) || /^appdata:/i.test(source)
        ? "图片已失效，请重新发送"
        : "图片不可用，请检查会话工作区";
  };
  void resources.image(source).then((url) => {
    if (img.dataset.messageResource !== source) return;
    img.alt = originalAlt;
    img.onerror = fail;
    img.src = url;
  }, fail);
}
export const vResourceImages: Directive<
  HTMLElement,
  MessageResources | undefined
> = (element, binding) => {
  const resources = binding.value;
  if (!resources) return;
  if (binding.modifiers.single) {
    if (element instanceof HTMLImageElement) loadImage(element, resources);
    return;
  }
  for (const img of element.querySelectorAll<HTMLImageElement>(
    "img[data-message-resource]"
  ))
    loadImage(img, resources);
};
