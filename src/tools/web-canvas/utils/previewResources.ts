// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { normalizeCanvasRelativePath } from "@/shared/canvas/paths";

// Resolve against a virtual project root. No user-supplied URL is used for a host read.
function localPath(from: string, ref: string) {
  if (!ref || /^(?:[a-z][a-z\d+.-]*:|\/|[?#])/i.test(ref)) return;
  const parts = from.split("/").slice(0, -1);
  for (const part of decodeURIComponent(ref.split(/[?#]/, 1)[0]).split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (!parts.pop()) throw new Error(`预览资源超出画布范围：${ref}`);
  }
  return normalizeCanvasRelativePath(parts.join("/"));
}

export const encodePath = (path: string) =>
  path.split("/").map(encodeURIComponent).join("/");
const urlSuffix = (ref: string) => ref.slice(ref.split(/[?#]/, 1)[0].length);

interface Edit {
  from: number;
  to: number;
  value: string;
}
function replaceRanges(text: string, edits: Edit[]) {
  let result = "",
    start = 0;
  for (const edit of edits) {
    result += text.slice(start, edit.from) + edit.value;
    start = edit.to;
  }
  return result + text.slice(start);
}

/** Build one overlay before begin_canvas_preview verifies the entire read set. */
export async function preparePreviewResources(
  html: string,
  entry: string,
  overrides: Record<string, string>,
  read: (path: string) => Promise<string | null>
) {
  const modules = new Map<string, string | null>();
  const paths = Object.keys(overrides);
  if (!paths.some((path) => path !== entry)) return { html, modules };
  const files = new Map<string, string | null>(Object.entries(overrides));
  const changed = new Set(paths);
  async function load(path: string) {
    if (!files.has(path)) files.set(path, await read(path));
    return files.get(path) ?? null;
  }
  const relative = (path: string) =>
    "../".repeat(entry.split("/").length - 1) + encodePath(path);
  function asset(from: string, ref: string) {
    const path = localPath(from, ref);
    if (!path) return ref;
    const suffix = urlSuffix(ref);
    if (!changed.has(path)) return relative(path) + suffix;
    if (/\.svg$/i.test(path))
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(overrides[path])}${suffix}`;
    throw new Error(`预览暂时无法替换资源：${path}`);
  }

  // Inline imports from the importing sheet's directory, including unchanged parents.
  async function stylesheet(
    text: string,
    from: string,
    chain: string[]
  ): Promise<string> {
    if (!/@import|url\(/i.test(text)) return text;
    const { cssLanguage } = await import("@codemirror/lang-css");
    const edits: Edit[] = [];
    const imports: { edit: Edit; path: string; ref: string; media: string }[] =
      [];
    cssLanguage.parser.parse(text).iterate({
      enter(node) {
        const raw = text.slice(node.from, node.to);
        if (node.name === "ImportStatement") {
          const match = raw.match(
            /^@import\s*(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^\s;)]+))\s*\)?\s*([\s\S]*?)\s*;?$/i
          );
          if (!match) throw new Error(`无法解析样式引用：${from}`);
          const ref = match[1] ?? match[2] ?? match[3];
          const path = localPath(from, ref);
          if (path && !chain.includes(path)) {
            const edit = { from: node.from, to: node.to, value: "" };
            edits.push(edit);
            imports.push({ edit, path, ref, media: match[4] });
          } else if (path)
            edits.push({ from: node.from, to: node.to, value: "" });
          return false;
        }
        if (node.name === "CallLiteral" && /^url\(/i.test(raw)) {
          const ref = raw
            .slice(4, -1)
            .trim()
            .replace(/^(['"])(.*)\1$/, "$2");
          edits.push({
            from: node.from,
            to: node.to,
            value: `url(${JSON.stringify(asset(from, ref))})`,
          });
          return false;
        }
      },
    });
    for (const { edit, path, ref, media } of imports) {
      const source = await load(path);
      if (source === null) {
        const url = JSON.stringify(relative(path) + urlSuffix(ref));
        edit.value = `@import url(${url})${media ? " " + media : ""};`;
        continue;
      }
      const css = await stylesheet(source, path, [...chain, path]);
      if (/^(?:layer|supports)\b/i.test(media))
        throw new Error(`预览暂不支持此条件样式引用：${path}`);
      edit.value = media ? `@media ${media}{${css}}` : css;
    }
    return replaceRanges(text, edits);
  }

  // A module gets one import-map key per URL, even for cycles and shared dependencies.
  function register(path: string, ref: string) {
    const key = path + urlSuffix(ref);
    if (!modules.has(key)) modules.set(key, null);
    return "@canvas/" + key;
  }
  async function moduleSource(text: string, from: string) {
    const { javascriptLanguage } = await import("@codemirror/lang-javascript");
    const edits: Edit[] = [];
    javascriptLanguage.parser.parse(text).iterate({
      enter(node) {
        if (
          node.name === "MemberExpression" &&
          text.slice(node.from, node.to) === "import.meta.url"
        ) {
          edits.push({
            from: node.from,
            to: node.to,
            value: `new URL(${JSON.stringify(relative(from))}, document.baseURI).href`,
          });
          return false;
        }
        if (
          !["ImportDeclaration", "ExportDeclaration", "DynamicImport"].includes(
            node.name
          )
        )
          return;
        const literal = node.node.getChild("String");
        if (!literal) return;
        const ref = text.slice(literal.from + 1, literal.to - 1);
        if (!/^\.\.?\//.test(ref)) return;
        const path = localPath(from, ref);
        if (path)
          edits.push({
            from: literal.from,
            to: literal.to,
            value: JSON.stringify(register(path, ref)),
          });
      },
    });
    return replaceRanges(text, edits);
  }

  // An inert document keeps project scripts and resource loads out of the host.
  const doc = document.implementation.createHTMLDocument("");
  doc.open();
  doc.write(html);
  doc.close();
  for (const link of doc.querySelectorAll<HTMLLinkElement>(
    'link[rel~="stylesheet" i][href]'
  )) {
    const path = localPath(entry, link.getAttribute("href")!);
    if (!path) continue;
    const source = await load(path);
    if (source === null) continue;
    const style = doc.createElement("style");
    style.dataset.canvasPreviewOverlay = path;
    if (link.media) style.media = link.media;
    style.textContent = source;
    link.replaceWith(style);
  }
  for (const style of doc.querySelectorAll("style")) {
    const path = style.dataset.canvasPreviewOverlay || entry;
    style.textContent = (
      await stylesheet(style.textContent || "", path, [path])
    ).replace(/<\/style/gi, "<\\/style");
  }
  for (const element of doc.querySelectorAll("[style]")) {
    const text = element.getAttribute("style")!;
    if (/url\(/i.test(text))
      element.setAttribute("style", await stylesheet(text, entry, [entry]));
  }
  for (const script of doc.querySelectorAll("script")) {
    const src = script.getAttribute("src") || "";
    const path = localPath(entry, src);
    if (src && !path) continue;
    if (script.type.toLowerCase() === "module") {
      if (path && (await load(path)) === null) continue;
      script.removeAttribute("src");
      script.textContent = path
        ? `import ${JSON.stringify(register(path, src))};`
        : await moduleSource(script.textContent || "", entry);
    } else if (
      !script.type ||
      /^(?:text|application)\/(?:javascript|ecmascript)$/i.test(script.type)
    ) {
      if (
        path &&
        !changed.has(path) &&
        !paths.some((file) => /\.[cm]?js$/i.test(file))
      )
        continue;
      const source = path ? await load(path) : script.textContent || "";
      if (source === null) continue;
      const transformed = /\bimport\s*\(/.test(source)
        ? await moduleSource(source, path || entry)
        : source;
      if (path && !changed.has(path) && transformed === source) continue;
      script.removeAttribute("src");
      if (path && (script.defer || script.async)) {
        // Inline scripts ignore defer/async. Reinsert a parser-created external
        // script inside the sandbox so DOMContentLoaded keeps its normal order.
        const attr = script.async ? "async" : "defer";
        const body = JSON.stringify(
          `${transformed}\n//# sourceURL=${encodePath(path)}`
        ).replace(/</g, "\\u003c");
        script.textContent = `document.write('<script ${attr} src="' + URL.createObjectURL(new Blob([${body}],{type:'text/javascript'})) + '"><\\/script>')`;
      } else
        script.textContent = transformed.replace(/<\/script/gi, "<\\/script");
    }
  }
  for (const hint of doc.querySelectorAll(
    'link[rel="modulepreload"][href],link[rel="preload"][href]'
  )) {
    const path = localPath(entry, hint.getAttribute("href")!);
    if (path && changed.has(path)) hint.remove();
  }
  for (const key of modules.keys()) {
    const path = key.split(/[?#]/, 1)[0];
    const source = await load(path);
    if (source !== null) modules.set(key, await moduleSource(source, path));
  }
  for (const image of doc.querySelectorAll(
    "img[src], image[href], use[href]"
  )) {
    const attr = image.hasAttribute("src") ? "src" : "href";
    image.setAttribute(attr, asset(entry, image.getAttribute(attr)!));
  }
  return {
    html:
      (/^\s*<!doctype/i.test(html) ? "<!doctype html>" : "") +
      doc.documentElement.outerHTML,
    modules,
  };
}
