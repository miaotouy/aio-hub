// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { builtinRecipes } from "../../shared/web-distillery/builtin-recipes";
import {
  normalizeRecipe,
  RECIPE_FIELDS,
  type RecipeData,
  type RecipeMutation,
  type RecipeReceipt,
  type RecipeSnapshot,
} from "../../shared/web-distillery/recipes";
import { isEntityId } from "../../shared/runtime/entity-id";
import { assertJson } from "../tools/types";
import { DistilleryHtmlExtractor } from "./extraction";
import {
  DistilleryDocumentFile,
  dataObject,
  dataRevision,
  documentHash,
} from "./document-file";
const META = "__distilleryRecipesBackend";
interface State {
  version: 1;
  entities: Array<{ id: string; generation: string }>;
  operations: Array<{ id: string; fingerprint: string; result: RecipeReceipt }>;
}
interface Entry {
  raw: Record<string, unknown>;
  recipe: RecipeData;
}
const sourceRecipes = builtinRecipes.map(
  ({ evaluatorFn: _evaluator, ...recipe }) => normalizeRecipe(recipe)
);
/** Versioned recipe owner. Matching reads one accepted snapshot and runs user patterns in a bounded process. */
export class DistilleryRecipeRepository {
  private file: DistilleryDocumentFile;
  constructor(
    root: string,
    private changed?: () => void,
    private matcher: Pick<
      DistilleryHtmlExtractor,
      "matchRecipes" | "shutdown"
    > = new DistilleryHtmlExtractor()
  ) {
    this.file = new DistilleryDocumentFile(
      root,
      "web-distillery/recipes.json",
      META,
      "DISTILLERY_RECIPES",
      "站点配方"
    );
  }
  archiveScope<T>(action: () => Promise<T>, restoring: boolean) {
    return this.file.archiveScope(action, restoring ? this.changed : undefined);
  }
  validateArchive(paths?: readonly string[]) {
    return this.file.validateArchive(paths, (value) => this.views(value));
  }
  private invalid(): never {
    return this.file.fail(
      "INVALID",
      "站点配方文件格式无效，原文件已保留，请检查后重新加载"
    );
  }
  private entries(document: Record<string, unknown>): Entry[] {
    if (document.recipes === undefined) return [];
    if (!Array.isArray(document.recipes) || document.recipes.length > 2048)
      return this.invalid();
    const ids = new Set<string>();
    return document.recipes.map((raw, index) => {
      if (!dataObject(raw)) return this.invalid();
      let recipe: RecipeData;
      try {
        recipe = normalizeRecipe({
          ...raw,
          id: raw.id ?? "legacy-" + documentHash([index, raw]).slice(0, 32),
        });
      } catch {
        return this.invalid();
      }
      if (
        ids.has(recipe.id) ||
        (recipe.id.startsWith("builtin-") &&
          !sourceRecipes.some((r) => r.id === recipe.id))
      )
        return this.invalid();
      ids.add(recipe.id);
      return { raw, recipe };
    });
  }
  private state(document: Record<string, unknown>): State {
    const v = document[META];
    if (v === undefined) return { version: 1, entities: [], operations: [] };
    if (
      !dataObject(v) ||
      v.version !== 1 ||
      !Array.isArray(v.entities) ||
      v.entities.length > 2048 ||
      !Array.isArray(v.operations) ||
      v.operations.length > 128 ||
      v.entities.some(
        (e) => !dataObject(e) || !isEntityId(e.id) || !isEntityId(e.generation)
      ) ||
      v.operations.some(
        (op) =>
          !dataObject(op) ||
          !isEntityId(op.id) ||
          !dataRevision(op.fingerprint) ||
          !dataObject(op.result) ||
          !isEntityId(op.result.id) ||
          !dataRevision(op.result.revision) ||
          typeof op.result.deleted !== "boolean"
      )
    )
      return this.invalid();
    const state = structuredClone(v) as unknown as State;
    if (
      new Set(state.entities.map((e) => e.id)).size !== state.entities.length ||
      new Set(state.operations.map((e) => e.id)).size !==
        state.operations.length
    )
      return this.invalid();
    return state;
  }
  private snapshot(
    recipe: RecipeData,
    state: State,
    source = false
  ): RecipeSnapshot {
    const { createdAt: _created, updatedAt: _updated, ...stable } = recipe;
    return {
      recipe: structuredClone(recipe),
      builtin: sourceRecipes.some((r) => r.id === recipe.id),
      revision: documentHash([
        source ? stable : recipe,
        state.entities.find((e) => e.id === recipe.id)?.generation ?? null,
      ]),
    };
  }
  private views(document: Record<string, unknown>) {
    const entries = this.entries(document),
      state = this.state(document);
    let items = sourceRecipes.map((r) => this.snapshot(r, state, true));
    for (const entry of entries) {
      const index = items.findIndex(
        (r) =>
          r.recipe.id === entry.recipe.id ||
          (r.recipe.domain === entry.recipe.domain &&
            r.recipe.pathPattern === entry.recipe.pathPattern)
      );
      const item = this.snapshot(entry.recipe, state);
      if (index >= 0) {
        items = items.filter(
          (r) =>
            r.recipe.id !== entry.recipe.id &&
            (r.recipe.domain !== entry.recipe.domain ||
              r.recipe.pathPattern !== entry.recipe.pathPattern)
        );
        items.splice(index, 0, item);
      } else items.push(item);
    }
    return { items, entries, state };
  }
  async list() {
    return { items: this.views((await this.file.read()).value).items };
  }
  async get(id: string): Promise<RecipeSnapshot | null> {
    if (!isEntityId(id)) this.file.fail("INVALID", "请选择有效的站点配方");
    const { entries, state } = this.views((await this.file.read()).value);
    const entry = entries.find((e) => e.recipe.id === id),
      source = sourceRecipes.find((r) => r.id === id);
    return entry
      ? this.snapshot(entry.recipe, state)
      : source
        ? this.snapshot(source, state, true)
        : null;
  }
  /** One detached catalog serves both preflight selection and content sniffing throughout an operation. */
  async capture(signal: AbortSignal) {
    signal.throwIfAborted();
    const { items } = await this.list();
    signal.throwIfAborted();
    return {
      match: async (
        url: string,
        content?: string
      ): Promise<RecipeSnapshot | null> => {
        const id = await this.matcher.matchRecipes(
          {
            url,
            content,
            recipes: items.map(({ recipe }) => ({
              id: recipe.id,
              domain: recipe.domain,
              pathPattern: recipe.pathPattern,
              contentPatterns: recipe.contentPatterns,
              disabled: recipe.disabled,
            })),
          },
          signal
        );
        return structuredClone(items.find((r) => r.recipe.id === id) ?? null);
      },
    };
  }
  async match(
    url: string,
    content?: string,
    signal = new AbortController().signal
  ): Promise<RecipeSnapshot | null> {
    return (await this.capture(signal)).match(url, content);
  }
  async mutate(value: unknown): Promise<RecipeReceipt> {
    assertJson(value);
    if (
      !dataObject(value) ||
      !["save", "delete"].includes(value.type as string) ||
      !isEntityId(value.operationId) ||
      !(
        value.expectedRevision === null || dataRevision(value.expectedRevision)
      ) ||
      Object.keys(value).some(
        (k) =>
          ![
            "operationId",
            "expectedRevision",
            "type",
            value.type === "save" ? "recipe" : "id",
          ].includes(k)
      )
    )
      this.file.fail("INVALID", "请完整加载站点配方后再保存");
    const command = structuredClone(value) as unknown as RecipeMutation;
    let recipe: RecipeData | undefined;
    if (command.type === "save") {
      try {
        recipe = normalizeRecipe(command.recipe, true);
      } catch {
        this.file.fail("INVALID", "站点配方规则无效，请检查后重试");
      }
    } else if (!isEntityId(command.id))
      this.file.fail("INVALID", "请选择有效的站点配方");
    const id =
      recipe?.id ?? (command as Extract<RecipeMutation, { type: "delete" }>).id;
    if (id.startsWith("builtin-") && !sourceRecipes.some((r) => r.id === id))
      this.file.fail("INVALID", "请选择有效的内置配方");
    const fingerprint = documentHash(
      command.type === "save"
        ? [command.type, command.expectedRevision, recipe]
        : [command.type, command.expectedRevision, id]
    );
    return this.file.transact((document) => {
      const { entries, state } = this.views(document);
      const prior = state.operations.find(
        (op) => op.id === command.operationId
      );
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          this.file.fail(
            "OPERATION_CONFLICT",
            "此配方操作已用于其他内容，请重新加载后再保存"
          );
        return { result: prior.result };
      }
      const index = entries.findIndex((e) => e.recipe.id === id),
        entry = entries[index],
        source = sourceRecipes.find((r) => r.id === id);
      const before = entry
        ? this.snapshot(entry.recipe, state)
        : source
          ? this.snapshot(source, state, true)
          : null;
      if ((before?.revision ?? null) !== command.expectedRevision)
        this.file.fail("CONFLICT", "站点配方已更新，请保留当前草稿并重新加载");
      if (command.type === "delete" && source)
        this.file.fail("BUILTIN", "内置配方可禁用，请保留其定义");
      if (command.type === "delete" && !before)
        this.file.fail("MISSING", "站点配方已删除，请重新加载列表");
      const generation = randomUUID();
      state.entities = state.entities.filter((e) => e.id !== id);
      let result: RecipeReceipt;
      if (command.type === "save") {
        const now = new Date().toISOString();
        const next = {
          ...recipe!,
          createdAt: before?.recipe.createdAt || now,
          updatedAt: now,
          useCount: before?.recipe.useCount ?? 0,
        };
        const future = Object.fromEntries(
          Object.entries(entry?.raw ?? {}).filter(
            ([k]) => !(RECIPE_FIELDS as readonly string[]).includes(k)
          )
        );
        const row = { raw: { ...future, ...next }, recipe: next };
        if (index >= 0) entries[index] = row;
        else entries.push(row);
        if (entries.length > 2048)
          this.file.fail("LIMIT", "站点配方数量过多，请先整理列表");
        state.entities.push({ id, generation });
        result = {
          id,
          revision: this.snapshot(next, state).revision,
          deleted: false,
        };
      } else {
        entries.splice(index, 1);
        result = {
          id,
          revision: documentHash([id, generation, "deleted"]),
          deleted: true,
        };
      }
      state.operations.push({ id: command.operationId, fingerprint, result });
      state.operations = state.operations.slice(-128);
      return {
        result,
        next: {
          ...document,
          recipes: entries.map((e) => ({ ...e.raw, id: e.recipe.id })),
          [META]: state,
        },
      };
    }, this.changed);
  }
  async shutdown() {
    await Promise.all([this.file.shutdown(), this.matcher.shutdown()]);
  }
}
