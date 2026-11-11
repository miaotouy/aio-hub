// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { DistilleryRecipeRepository } from "./recipes";
import { BackendServices } from "../services";
import type {
  RecipeMutation,
  RecipeInput,
} from "../../shared/web-distillery/recipes";
let root: string, repository: DistilleryRecipeRepository;
const changed = vi.fn(),
  matchRecipes = vi.fn(),
  stop = vi.fn(async () => {});
const matcher = () => ({ matchRecipes, shutdown: stop });
const draft = (id = "recipe-a") => ({
  id,
  name: "Saved recipe",
  domain: "example.test",
  pathPattern: "/articles/**",
  extractSelectors: ["article"],
  actions: [{ type: "click" as const, selector: "#more", description: "展开" }],
});
const save = (
  recipe: RecipeInput = draft(),
  expectedRevision: string | null = null
): RecipeMutation => ({
  type: "save",
  operationId: crypto.randomUUID(),
  expectedRevision,
  recipe,
});
const file = () => path.join(root, "web-distillery/recipes.json");
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-distillery-recipes-"));
  vi.clearAllMocks();
  repository = new DistilleryRecipeRepository(root, changed, matcher());
});
afterEach(async () => {
  await repository.shutdown();
  await fs.rm(root, { recursive: true, force: true });
});
// Protect legacy preservation and stable identities, independently of repository implementation.
it("reads legacy recipes without writes, assigns missing IDs and preserves future fields", async () => {
  await fs.mkdir(path.dirname(file()));
  const raw =
    "\uFEFF" +
    JSON.stringify({
      future: { owner: "retain" },
      recipes: [
        { ...draft(), id: undefined, future: "retain" },
        draft("recipe-b"),
      ],
    });
  await fs.writeFile(file(), raw);
  const initial = (await repository.list()).items.find(
    (r) => r.recipe.domain === "example.test"
  )!;
  expect(initial.recipe.id).toBe("recipe-b"); // Existing domain+path overrides remain last-wins.
  const document = await fs.readFile(file(), "utf8");
  expect(document).toBe(raw);
  const legacyId = (await repository.get("recipe-b"))!;
  changed.mockImplementationOnce(() => {
    throw Error("observer gone");
  });
  const receipt = await repository.mutate(
    save({ ...legacyId.recipe, name: "Updated" }, legacyId.revision)
  );
  const stored = JSON.parse(await fs.readFile(file(), "utf8"));
  expect(stored.future).toEqual({ owner: "retain" });
  expect(stored.recipes[0]).toMatchObject({
    id: expect.stringMatching(/^legacy-/),
    future: "retain",
  });
  expect(
    (await repository.get(stored.recipes[0].id))?.recipe.actions?.[0]
  ).toMatchObject({ description: "展开" });
  expect(receipt).toMatchObject({ id: "recipe-b", deleted: false });
  expect(changed.mock.calls).toEqual([[]]);
  if (process.platform !== "win32")
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
});
it("allows unrelated saves and live retries while reopened owners reject stale content revisions", async () => {
  const created = await repository.mutate(save());
  const before = (await repository.get(created.id))!;
  const first = save({ ...before.recipe, name: "First" }, before.revision);
  const second = save({ ...before.recipe, name: "Second" }, before.revision);
  const other = new DistilleryRecipeRepository(root, undefined, matcher());
  try {
    const results = await Promise.allSettled([
      repository.mutate(first),
      other.mutate(second),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "DISTILLERY_RECIPES_CONFLICT" },
    });
    const accepted = results[0].status === "fulfilled" ? first : second;
    const receipt = (
      results.find(
        (r) => r.status === "fulfilled"
      ) as PromiseFulfilledResult<unknown>
    ).value;
    await repository.mutate(save(draft("unrelated")));
    const current = (await repository.get(created.id))!;
    const remove: RecipeMutation = {
      type: "delete",
      operationId: crypto.randomUUID(),
      expectedRevision: current.revision,
      id: created.id,
    };
    const deleted = await repository.mutate(remove);
    expect(await repository.get(created.id)).toBeNull();
    const acceptedOwner =
      results[0].status === "fulfilled" ? repository : other;
    expect(await acceptedOwner.mutate(accepted)).toEqual(receipt);
    expect(await repository.mutate(remove)).toEqual(deleted);
    await expect(
      acceptedOwner.mutate({ ...accepted, expectedRevision: "a".repeat(64) })
    ).rejects.toMatchObject({ code: "DISTILLERY_RECIPES_OPERATION_CONFLICT" });
    const recreated = await repository.mutate(
      save({ ...draft(), name: "Recreated" })
    );
    expect(recreated.revision).not.toBe(created.revision);
    const reopened = new DistilleryRecipeRepository(root, undefined, matcher());
    try {
      await expect(reopened.mutate(accepted)).rejects.toMatchObject({
        code: "DISTILLERY_RECIPES_CONFLICT",
      });
      await expect(reopened.mutate(remove)).rejects.toMatchObject({
        code: "DISTILLERY_RECIPES_CONFLICT",
      });
      expect((await reopened.get(created.id))?.revision).toBe(
        recreated.revision
      );
    } finally {
      await reopened.shutdown();
    }
  } finally {
    await other.shutdown();
  }
});
it("keeps built-in evaluator IDs declarative, persists disabling and uses one saved snapshot for matching", async () => {
  const builtin = (await repository.get("builtin-github-repo"))!;
  expect(builtin.builtin).toBe(true);
  expect(Object.keys(builtin.recipe)).not.toContain("evaluatorFn");
  const another = new DistilleryRecipeRepository(root, undefined, matcher());
  try {
    expect((await another.get(builtin.recipe.id))?.revision).toBe(
      builtin.revision
    );
  } finally {
    await another.shutdown();
  }
  await expect(
    repository.mutate({
      type: "delete",
      operationId: crypto.randomUUID(),
      id: builtin.recipe.id,
      expectedRevision: builtin.revision,
    })
  ).rejects.toMatchObject({ code: "DISTILLERY_RECIPES_BUILTIN" });
  const receipt = await repository.mutate(
    save({ ...builtin.recipe, disabled: true }, builtin.revision)
  );
  expect((await repository.get(builtin.recipe.id))?.recipe.disabled).toBe(true);
  const collision = (await repository.get("builtin-github-issues"))!;
  const destination = (await repository.get("builtin-bilibili-video"))!;
  await repository.mutate(
    save(
      {
        ...collision.recipe,
        domain: destination.recipe.domain,
        pathPattern: destination.recipe.pathPattern,
      },
      collision.revision
    )
  );
  const visible = (await repository.list()).items;
  expect(
    visible.filter((r) => r.recipe.id === collision.recipe.id)
  ).toHaveLength(1);
  expect(
    visible.filter(
      (r) =>
        r.recipe.domain === destination.recipe.domain &&
        r.recipe.pathPattern === destination.recipe.pathPattern
    )
  ).toHaveLength(1);
  const saved = await repository.mutate(save());
  let finish!: (id: string) => void;
  matchRecipes.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      })
  );
  const captured = await repository.capture(new AbortController().signal);
  const matching = captured.match("https://example.test/articles/1");
  await vi.waitFor(() => expect(matchRecipes).toHaveBeenCalledOnce());
  const current = (await repository.get(saved.id))!;
  await repository.mutate(
    save(
      { ...current.recipe, name: "Changed after match admission" },
      current.revision
    )
  );
  finish(saved.id);
  expect((await matching)?.recipe.name).toBe("Saved recipe");
  matchRecipes.mockResolvedValue(saved.id);
  const sniffed = await captured.match(
    "https://example.test/articles/1",
    "body"
  );
  expect(sniffed?.recipe.name).toBe("Saved recipe");
  sniffed!.recipe.name = "Caller mutation";
  expect(
    (await captured.match("https://example.test/articles/1"))?.recipe.name
  ).toBe("Saved recipe");
  const next = await repository.capture(new AbortController().signal);
  expect(
    (await next.match("https://example.test/articles/1"))?.recipe.name
  ).toBe("Changed after match admission");
  expect((await repository.get(builtin.recipe.id))?.revision).toBe(
    receipt.revision
  );
});
it("preserves damaged or oversized files, rejects executable recipes and closes admission", async () => {
  await fs.mkdir(path.dirname(file()));
  for (const content of ["{damaged", " ".repeat(4 * 1024 ** 2 + 1)]) {
    await fs.writeFile(file(), content);
    await expect(repository.list()).rejects.toMatchObject({
      code: "DISTILLERY_RECIPES_INVALID",
    });
    await expect(repository.mutate(save())).rejects.toMatchObject({
      code: "DISTILLERY_RECIPES_INVALID",
    });
    expect(await fs.readFile(file(), "utf8")).toBe(content);
  }
  await fs.rm(file());
  await expect(
    repository.mutate(
      save({ ...draft(), evaluatorFn: "arbitrary code" } as never)
    )
  ).rejects.toMatchObject({ code: "DISTILLERY_RECIPES_INVALID" });
  await repository.shutdown();
  await expect(repository.list()).rejects.toMatchObject({
    code: "DISTILLERY_RECIPES_STOPPED",
  });
});
it("supports mounted data directories and exposes direct RPC without creating tool tasks", async () => {
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.symlink(
    outside,
    path.join(root, "web-distillery"),
    process.platform === "win32" ? "junction" : "dir"
  );
  expect((await repository.list()).items.length).toBeGreaterThan(0);
  await repository.mutate(save());
  expect(
    JSON.parse(await fs.readFile(path.join(outside, "recipes.json"), "utf8"))
      .recipes[0].id
  ).toBe("recipe-a");
  await fs.unlink(path.join(root, "web-distillery"));
  const backend = new BackendServices({ root });
  try {
    const result = await backend.call("distilleryRecipes.mutate", save());
    expect(result).toMatchObject({ id: "recipe-a", deleted: false });
    expect(
      await backend.call("distilleryRecipes.get", { id: "recipe-a" })
    ).toMatchObject({ recipe: { name: "Saved recipe" } });
    await expect(
      backend.call("distilleryRecipes.list", {})
    ).rejects.toMatchObject({ code: "DISTILLERY_RECIPES_INVALID" });
    expect(await backend.call("tools.listTasks", null)).toEqual([]);
  } finally {
    await backend.shutdown();
  }
});
