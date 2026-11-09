// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { minimatch } from "minimatch";
import type { RecipeData } from "./recipes";
import { HtmlExtractionError, HTML_EXTRACTION_INPUT_BYTES } from "./extraction";
export type RecipeMatchCandidate = Pick<
  RecipeData,
  "id" | "domain" | "pathPattern" | "contentPatterns" | "disabled"
>;
export interface RecipeMatchRequest {
  recipes: RecipeMatchCandidate[];
  url: string;
  content?: string;
}
export function recipeMatchRequest(value: unknown): RecipeMatchRequest {
  const invalid = (): never => {
    throw new HtmlExtractionError(
      "INVALID_RECIPE_MATCH",
      "站点配方匹配参数无效"
    );
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const v = value as RecipeMatchRequest;
  if (
    typeof v.url !== "string" ||
    v.url.length > 8192 ||
    !Array.isArray(v.recipes) ||
    v.recipes.length > 4096 ||
    (v.content !== undefined &&
      (typeof v.content !== "string" ||
        v.content.length > HTML_EXTRACTION_INPUT_BYTES))
  )
    invalid();
  let url: URL;
  try {
    url = new URL(v.url);
  } catch {
    return invalid();
  }
  if (
    !["http:", "https:", "file:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    invalid();
  return {
    url: url.href,
    content: v.content,
    recipes: v.recipes.map((r) => {
      if (
        !r ||
        typeof r !== "object" ||
        typeof r.id !== "string" ||
        r.id.length > 128 ||
        typeof r.domain !== "string" ||
        r.domain.length > 512 ||
        (r.pathPattern !== undefined &&
          (typeof r.pathPattern !== "string" || r.pathPattern.length > 4096)) ||
        (r.disabled !== undefined && typeof r.disabled !== "boolean") ||
        (r.contentPatterns !== undefined &&
          (!Array.isArray(r.contentPatterns) ||
            r.contentPatterns.length > 64 ||
            r.contentPatterns.some(
              (p) => typeof p !== "string" || p.length > 4096
            )))
      )
        invalid();
      return {
        id: r.id,
        domain: r.domain,
        pathPattern: r.pathPattern,
        disabled: r.disabled,
        contentPatterns: r.contentPatterns?.slice(),
      };
    }),
  };
}
/** Run only in the bounded parser process: user regex/globs can consume CPU. */
export function matchRecipe(request: RecipeMatchRequest): string | null {
  const target = new URL(request.url),
    local = target.protocol === "file:";
  const enabled = request.recipes.filter((r) => !r.disabled);
  const candidates = enabled.filter((r) =>
    local
      ? !r.domain ||
        target.pathname.toLowerCase().includes(r.domain.toLowerCase())
      : r.domain === target.hostname
  );
  const patterned = candidates.find(
    (r) =>
      r.pathPattern &&
      minimatch(target.pathname, r.pathPattern, { nocase: true })
  );
  if (patterned) return patterned.id;
  const domain = candidates.find((r) => !r.pathPattern);
  if (domain) return domain.id;
  if (request.content)
    return (
      enabled.find((r) =>
        r.contentPatterns?.some((pattern) => {
          try {
            return new RegExp(pattern, "i").test(request.content!);
          } catch {
            return request.content!.includes(pattern);
          }
        })
      )?.id ?? null
    );
  return null;
}
