// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import parseLinkDestination from "markdown-it/lib/helpers/parse_link_destination.mjs";
import { decodeMarkdownEntities } from "./markdown-reference";

export interface VcpCitationTarget {
  href: string;
  title: string;
}

export interface VcpCitationSource extends VcpCitationTarget {
  number: string;
  closed: boolean;
}

export function readVcpCitationNumber(label: string): string | undefined {
  return /^cite:[ \t]*([1-9]\d*)$/i.exec(label)?.[1];
}

export function hasVcpCitation(text: string): boolean {
  return /\[cite:[ \t]*[1-9]\d*\]/i.test(text);
}

export function readVcpCitationUrl(value: string): string | undefined {
  if (!/^https?:\/\//i.test(value) || /[\s\\\u0000-\u001f]/.test(value))
    return undefined;
  try {
    return new URL(value).href;
  } catch {
    return undefined;
  }
}

/** VSearch emits "[cite: 1] Title: URL"; model replies may use Markdown links. */
export function readVcpCitationSource(
  text: string,
  start: number
): VcpCitationSource | undefined {
  if (text.slice(start, start + 6).toLowerCase() !== "[cite:") return;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const prefix = text.slice(lineStart, start);
  if (!/^ {0,3}(?:(?:[-+*]|\d+\.)[ \t]+)?$/.test(prefix)) return;

  const lineEnd = text.indexOf("\n", start);
  const line = text.slice(start, lineEnd < 0 ? undefined : lineEnd);
  const marker = /^\[cite:[ \t]*([1-9]\d*)\](?:[ \t]+|[:：][ \t]*)/i.exec(line);
  if (!marker) return;
  const body = line.slice(marker[0].length).trim();
  const link = /^\[((?:\\.|[^\]\\])+)\]\(/.exec(body);
  let title = "";
  let href: string | undefined;
  if (link) {
    const destination = parseLinkDestination(body, link[0].length, body.length);
    if (!destination.ok || body.slice(destination.pos).trim() !== ")") return;
    title = link[1];
    href = readVcpCitationUrl(destination.str);
  } else {
    const source =
      /^(?:(.+?)[:：][ \t]*)?(<)?(https?:\/\/[^\s<>"\u0000-\u001f]+)(>)?$/i.exec(
        body
      );
    if (!source || Boolean(source[2]) !== Boolean(source[4])) return;
    title = source[1]?.trim() ?? "";
    href = readVcpCitationUrl(decodeMarkdownEntities(source[3]));
  }
  if (href) {
    return {
      number: marker[1],
      href,
      title: decodeMarkdownEntities(title),
      closed: lineEnd >= 0,
    };
  }
}

/** Carry a visible source into another display fragment as a hidden Markdown definition. */
export function formatVcpCitationDefinition(source: VcpCitationSource): string {
  const href = source.href.replace(/&/g, "&amp;");
  const title = source.title.replace(/[\\"]/g, "\\$&").replace(/&/g, "&amp;");
  return `[cite: ${source.number}]: <${href}>${title ? ` "${title}"` : ""}`;
}
