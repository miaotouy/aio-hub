// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { FetchFormat, SiteRecipe } from "./types";
export const HTML_EXTRACTION_INPUT_BYTES = 8 * 1024 ** 2;
export const HTML_EXTRACTION_OUTPUT_BYTES = 16 * 1024 ** 2;
/** Only declarative extraction rules cross the process boundary. */
export type HtmlExtractionRecipe = Pick<
  SiteRecipe,
  | "id"
  | "name"
  | "extractSelectors"
  | "excludeSelectors"
  | "protectedSelectors"
  | "metadataScrapers"
>;
export interface HtmlExtractionRequest {
  html: string;
  url: string;
  format?: FetchFormat;
  cleanMode?: boolean;
  mode?: "fast" | "smart";
  extractSelectors?: string[];
  excludeSelectors?: string[];
  recipe?: HtmlExtractionRecipe;
  /** Source-owned evaluators are selected by a known built-in ID. */
  builtinRecipeId?: string;
}
export class HtmlExtractionError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "HtmlExtractionError";
  }
}
function invalid(): never {
  throw new HtmlExtractionError("INVALID_EXTRACTION", "网页提取参数无效");
}
function object(value: unknown, allowed: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    invalid();
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 8192): string {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    invalid();
  return value;
}
function selectors(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 64) invalid();
  return value.map((item) => text(item, 2048));
}
/** Copy the accepted request so callers cannot mutate a queued extraction. */
export function htmlExtractionRequest(value: unknown): HtmlExtractionRequest {
  const v = object(value, [
    "html",
    "url",
    "format",
    "cleanMode",
    "mode",
    "extractSelectors",
    "excludeSelectors",
    "recipe",
    "builtinRecipeId",
  ]);
  const html = text(v.html, HTML_EXTRACTION_INPUT_BYTES);
  const url = text(v.url);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    invalid();
  }
  if (
    !["http:", "https:", "file:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password
  )
    invalid();
  if (
    v.format !== undefined &&
    !["markdown", "text", "html", "json"].includes(v.format as string)
  )
    invalid();
  if (v.mode !== undefined && !["fast", "smart"].includes(v.mode as string))
    invalid();
  if (v.cleanMode !== undefined && typeof v.cleanMode !== "boolean") invalid();
  let recipe: HtmlExtractionRecipe | undefined;
  if (v.recipe !== undefined) {
    const r = object(v.recipe, [
      "id",
      "name",
      "extractSelectors",
      "excludeSelectors",
      "protectedSelectors",
      "metadataScrapers",
    ]);
    recipe = {
      id: text(r.id, 256),
      name: text(r.name, 256),
      extractSelectors: selectors(r.extractSelectors),
      excludeSelectors: selectors(r.excludeSelectors),
      protectedSelectors: selectors(r.protectedSelectors),
    };
    if (r.metadataScrapers !== undefined) {
      if (!Array.isArray(r.metadataScrapers) || r.metadataScrapers.length > 64)
        invalid();
      recipe.metadataScrapers = r.metadataScrapers.map((value) => {
        const rule = object(value, ["type", "target", "mapping"]);
        if (
          !["json-variable", "json-ld", "regex", "meta"].includes(
            rule.type as string
          )
        )
          invalid();
        if (
          !rule.mapping ||
          typeof rule.mapping !== "object" ||
          Array.isArray(rule.mapping)
        )
          invalid();
        const entries = Object.entries(rule.mapping);
        if (entries.length > 64) invalid();
        const mapping = Object.fromEntries(
          entries.map(([key, val]) => {
            if (["__proto__", "prototype", "constructor"].includes(key))
              invalid();
            text(key, 256);
            const paths =
              typeof val === "string" ? text(val, 2048) : selectors(val);
            if (paths === undefined) invalid();
            return [key, paths];
          })
        );
        return {
          type: rule.type as NonNullable<
            HtmlExtractionRecipe["metadataScrapers"]
          >[number]["type"],
          target: text(rule.target),
          mapping,
        };
      });
    }
  }
  if (
    recipe &&
    v.builtinRecipeId !== undefined &&
    recipe.id !== v.builtinRecipeId
  )
    invalid();
  return {
    html,
    url: parsed.href,
    format: v.format as FetchFormat | undefined,
    cleanMode: v.cleanMode as boolean | undefined,
    mode: v.mode as "fast" | "smart" | undefined,
    extractSelectors: selectors(v.extractSelectors),
    excludeSelectors: selectors(v.excludeSelectors),
    recipe,
    builtinRecipeId:
      v.builtinRecipeId === undefined
        ? undefined
        : text(v.builtinRecipeId, 256),
  };
}
