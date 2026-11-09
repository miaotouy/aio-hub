// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type {
  RecipeMutation,
  RecipeReceipt,
  RecipeSnapshot,
} from "../shared/web-distillery/recipes";
export const distilleryRecipesClient = {
  list: () =>
    backgroundJsRuntimeBridge.call<{ items: RecipeSnapshot[] }>(
      "distilleryRecipes.list",
      null
    ),
  get: (id: string) =>
    backgroundJsRuntimeBridge.call<RecipeSnapshot | null>(
      "distilleryRecipes.get",
      { id }
    ),
  match: (url: string, content?: string) =>
    backgroundJsRuntimeBridge.call<RecipeSnapshot | null>(
      "distilleryRecipes.match",
      { url, ...(content === undefined ? {} : { content }) }
    ),
  mutate: (command: RecipeMutation) =>
    backgroundJsRuntimeBridge.call<RecipeReceipt>(
      "distilleryRecipes.mutate",
      JSON.parse(JSON.stringify(command))
    ),
};
