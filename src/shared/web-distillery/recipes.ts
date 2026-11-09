// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SiteRecipe } from "./types";
import { isEntityId } from "../runtime/entity-id";
import { htmlExtractionRequest } from "./extraction";
import { browserPagePlan } from "./browser-page";
export type RecipeData = Omit<SiteRecipe, "evaluatorFn">;
export type RecipeInput = Omit<
  RecipeData,
  "createdAt" | "updatedAt" | "useCount"
> &
  Partial<Pick<RecipeData, "createdAt" | "updatedAt" | "useCount">>;
export interface RecipeSnapshot {
  recipe: RecipeData;
  revision: string;
  builtin: boolean;
}
export interface RecipeReceipt {
  id: string;
  revision: string;
  deleted: boolean;
}
export type RecipeMutation = {
  operationId: string;
  expectedRevision: string | null;
} & ({ type: "save"; recipe: RecipeInput } | { type: "delete"; id: string });
export const RECIPE_FIELDS = [
  "id",
  "name",
  "domain",
  "pathPattern",
  "contentPatterns",
  "actions",
  "extractSelectors",
  "excludeSelectors",
  "waitFor",
  "waitTimeout",
  "cookieProfile",
  "createdAt",
  "updatedAt",
  "useCount",
  "disabled",
  "metadataScrapers",
  "protectedSelectors",
  "scrollConfig",
] as const;
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
/** Project declarative fields only. The original document retains future fields. */
export function normalizeRecipe(value: unknown, full = false): RecipeData {
  const invalid = (): never => {
    throw Error("站点配方格式无效，请检查名称、规则和动作后重试");
  };
  if (
    !object(value) ||
    value.evaluatorFn !== undefined ||
    (full &&
      Object.keys(value).some(
        (k) => !(RECIPE_FIELDS as readonly string[]).includes(k)
      ))
  )
    invalid();
  const v = value as Record<string, unknown>;
  const text = (value: unknown, max: number): string => {
    if (typeof value !== "string" || value.length > max || value.includes("\0"))
      return invalid();
    return value;
  };
  if (!isEntityId(v.id)) invalid();
  const name = text(v.name, 256);
  if (!name.trim()) invalid();
  const result: RecipeData = {
    id: v.id as string,
    name,
    domain: text(v.domain, 512),
    createdAt: v.createdAt === undefined ? "" : text(v.createdAt, 64),
    updatedAt: v.updatedAt === undefined ? "" : text(v.updatedAt, 64),
    useCount: v.useCount === undefined ? 0 : (v.useCount as number),
  };
  if (
    ![result.createdAt, result.updatedAt].every(
      (d) => !d || Number.isFinite(Date.parse(d))
    ) ||
    !Number.isSafeInteger(result.useCount) ||
    result.useCount < 0
  )
    invalid();
  for (const key of ["pathPattern", "cookieProfile"] as const)
    if (v[key] !== undefined)
      result[key] = text(v[key], key === "cookieProfile" ? 128 : 4096);
  if (v.disabled !== undefined) {
    if (typeof v.disabled !== "boolean") invalid();
    result.disabled = v.disabled as boolean;
  }
  if (v.contentPatterns !== undefined) {
    if (!Array.isArray(v.contentPatterns) || v.contentPatterns.length > 64)
      invalid();
    result.contentPatterns = (v.contentPatterns as unknown[]).map((p) =>
      text(p, 4096)
    );
  }
  const extraction = htmlExtractionRequest({
    html: "",
    url: "https://recipe.invalid/",
    recipe: {
      id: result.id,
      name: result.name,
      extractSelectors: v.extractSelectors,
      excludeSelectors: v.excludeSelectors,
      protectedSelectors: v.protectedSelectors,
      metadataScrapers: v.metadataScrapers,
    },
  }).recipe!;
  for (const key of [
    "extractSelectors",
    "excludeSelectors",
    "protectedSelectors",
    "metadataScrapers",
  ] as const)
    if (extraction[key] !== undefined)
      Object.assign(result, { [key]: extraction[key] });
  const plan = browserPagePlan({
    actions: v.actions as SiteRecipe["actions"],
    scroll: v.scrollConfig as SiteRecipe["scrollConfig"],
    waitFor: v.waitFor as string | undefined,
    waitTimeout: v.waitTimeout as number | undefined,
  });
  if (v.actions !== undefined)
    result.actions = plan.actions.map((step, i) => {
      const source = (v.actions as Record<string, unknown>[])[i];
      return step.type === "click" && source.description !== undefined
        ? { ...step, description: text(source.description, 2048) }
        : step;
    });
  if (v.scrollConfig !== undefined) result.scrollConfig = plan.scroll;
  if (v.waitFor !== undefined) result.waitFor = plan.waitFor;
  if (v.waitTimeout !== undefined) result.waitTimeout = plan.waitTimeout;
  return JSON.parse(JSON.stringify(result)) as RecipeData;
}
export const DISTILLERY_RECIPE_METHODS = [
  "distilleryRecipes.list",
  "distilleryRecipes.get",
  "distilleryRecipes.match",
  "distilleryRecipes.mutate",
] as const;
export interface DistilleryRecipeRpc {
  "distilleryRecipes.list": {
    params: null;
    result: { items: RecipeSnapshot[] };
  };
  "distilleryRecipes.get": {
    params: { id: string };
    result: RecipeSnapshot | null;
  };
  "distilleryRecipes.match": {
    params: { url: string; content?: string };
    result: RecipeSnapshot | null;
  };
  "distilleryRecipes.mutate": { params: RecipeMutation; result: RecipeReceipt };
}
