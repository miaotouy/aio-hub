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
  mediaUrl(source: string): Promise<string>;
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

export function isResourceMedia(source: string) {
  // Existing absolute media (e.g. pasted chat logs) keep their renderer fallback.
  return (
    /^(?:workspace:|appdata:\/\/)/i.test(source) ||
    !!attachmentId(source) ||
    ((/^file:\/\//i.test(source) || isHostAsset(source)) &&
      /(?:[\\/]|%2f|%5c)chat-workspaces(?:[\\/]|%2f|%5c)/i.test(source))
  );
}

export function mediaLoadError(source: string) {
  return attachmentId(source) || /^appdata:/i.test(source)
    ? "附件已失效，请重新发送"
    : "无法加载媒体，请检查会话工作区中的文件和访问权限";
}

/** Show the original destination even when navigation is delegated to the host. */
export function linkDetails(href: string, title?: string | null) {
  const label = title?.trim();
  if (!href || href.startsWith("#") || /^(?:data|blob):/i.test(href))
    return label;
  return label && label !== href ? `${label}\n${href}` : href;
}

/** Move local destinations out of navigation attributes before V1 sanitization. */
export function prepareResourceHtml(
  html: string,
  resources?: MessageResources
) {
  if (!resources || !/<(?:img|a|audio|video)\b/i.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  let changed = false;
  for (const element of template.content.querySelectorAll(
    "a[href], img[src], audio[src], video[src], audio > source[src], video > source[src]"
  )) {
    const link = element.localName === "a";
    const attr = link ? "href" : "src";
    const source = element.getAttribute(attr)!.trim();
    if (link) {
      const title = linkDetails(source, element.getAttribute("title"));
      if (title) {
        element.setAttribute("title", title);
        changed = true;
      }
    }
    if (link ? isResourceLink(source) : isResourceMedia(source)) {
      changed = true;
      element.setAttribute("data-message-resource", source);
      if (link) element.setAttribute("href", "#");
      else element.removeAttribute("src");
    }
  }
  return changed ? template.innerHTML : html;
}

// A v-html block can be replaced during streaming; ignore obsolete resolutions.
const loading = new WeakMap<Element, string>();
function loadImage(img: HTMLImageElement, resources: MessageResources) {
  const source = img.dataset.messageResource;
  if (!source || !isResourceMedia(source)) {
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
  void resources.mediaUrl(source).then((url) => {
    if (img.dataset.messageResource !== source) return;
    img.alt = originalAlt;
    img.onerror = fail;
    img.src = url;
  }, fail);
}
function markExplicitImageWidth(img: HTMLImageElement) {
  const { style } = img;
  img.toggleAttribute(
    "data-explicit-image-width",
    !!(
      style.width ||
      style.minWidth ||
      style.maxWidth ||
      style.inlineSize ||
      style.minInlineSize ||
      style.maxInlineSize
    )
  );
}

export const vResourceMedia: Directive<
  HTMLElement,
  MessageResources | undefined
> = (element, binding) => {
  const resources = binding.value;
  if (binding.modifiers.single) {
    if (element instanceof HTMLImageElement) {
      markExplicitImageWidth(element);
      if (resources) loadImage(element, resources);
    }
    return;
  }
  for (const img of element.querySelectorAll<HTMLImageElement>(
    "img[style], img[data-explicit-image-width], img[data-message-resource]"
  )) {
    markExplicitImageWidth(img);
    if (resources) loadImage(img, resources);
  }
  if (!resources) return;
  for (const media of element.querySelectorAll<
    HTMLMediaElement | HTMLSourceElement
  >(
    "audio[data-message-resource], video[data-message-resource], audio > source[data-message-resource], video > source[data-message-resource]"
  )) {
    const source = media.dataset.messageResource;
    if (!source || !isResourceMedia(source) || loading.get(media) === source)
      continue;
    loading.set(media, source);
    const player =
      media instanceof HTMLMediaElement ? media : media.parentElement;
    if (!(player instanceof HTMLMediaElement)) continue;
    void resources.mediaUrl(source).then(
      (url) => {
        if (
          !element.contains(media) ||
          media.dataset.messageResource !== source
        )
          return;
        media.src = url;
        if (media !== player) player.load();
      },
      () => {
        if (media.dataset.messageResource === source)
          player.title = mediaLoadError(source);
      }
    );
  }
};
