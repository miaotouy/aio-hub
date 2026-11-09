// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SiteRecipe } from "../types";
import { builtinRecipes } from "./builtin-recipes";
import { distilleryRecipesClient } from "../../../services/backend-distillery-recipes-client";
import {
  normalizeRecipe,
  type RecipeInput,
  type RecipeMutation,
  type RecipeSnapshot,
} from "../../../shared/web-distillery/recipes";
export type RecipeProjection = SiteRecipe & {
  revision: string;
  builtin: boolean;
};
/** Window adapter only. Each read is a saved backend snapshot; editing keeps its original revision. */
export class RecipeStore {
  private hydrate(snapshot: RecipeSnapshot): RecipeProjection {
    const evaluatorFn = builtinRecipes.find(
      (r) => r.id === snapshot.recipe.id
    )?.evaluatorFn;
    return {
      ...snapshot.recipe,
      revision: snapshot.revision,
      builtin: snapshot.builtin,
      ...(evaluatorFn ? { evaluatorFn } : {}),
    };
  }
  async load() {
    return this.getAll();
  }
  async getAll(): Promise<RecipeProjection[]> {
    return (await distilleryRecipesClient.list()).items.map((r) =>
      this.hydrate(r)
    );
  }
  async get(id: string): Promise<RecipeProjection | null> {
    const r = await distilleryRecipesClient.get(id);
    return r ? this.hydrate(r) : null;
  }
  async findBestMatch(
    url: string,
    content?: string
  ): Promise<SiteRecipe | null> {
    const r = await distilleryRecipesClient.match(url, content);
    return r ? this.hydrate(r) : null;
  }
  saveCommand(
    recipe: RecipeInput,
    expectedRevision: string | null
  ): RecipeMutation {
    const {
      evaluatorFn: _evaluator,
      revision: _revision,
      builtin: _builtin,
      ...data
    } = recipe as RecipeProjection;
    return {
      type: "save",
      operationId: crypto.randomUUID(),
      expectedRevision,
      recipe: normalizeRecipe(JSON.parse(JSON.stringify(data)), true),
    };
  }
  deleteCommand(id: string, expectedRevision: string): RecipeMutation {
    return {
      type: "delete",
      operationId: crypto.randomUUID(),
      id,
      expectedRevision,
    };
  }
  mutate(command: RecipeMutation) {
    return distilleryRecipesClient.mutate(command);
  }
}
export const recipeStore = new RecipeStore();
