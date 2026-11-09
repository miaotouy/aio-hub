// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { recipeStore } from "../core/recipe-store";
import { useWebDistilleryStore } from "../stores/store";
const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@/services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: { call: mocks.call },
}));
const snapshot = (revision = "a".repeat(64)) => ({
  recipe: {
    id: "builtin-github-repo",
    name: "Saved recipe",
    domain: "github.com",
    createdAt: "",
    updatedAt: "",
    useCount: 0,
    extractSelectors: ["article"],
  },
  builtin: true,
  revision,
});
beforeEach(() => {
  vi.clearAllMocks();
  setActivePinia(createPinia());
});
// Protect the user's editing base: refreshing a catalog must never upgrade the version of an already-open draft.
it("opens a detached recipe draft, pins its version and keeps newer catalog snapshots independent", async () => {
  const first = snapshot();
  mocks.call.mockResolvedValueOnce({ items: [first] });
  const [selected] = await recipeStore.getAll();
  expect(typeof selected.evaluatorFn).toBe("function");
  const store = useWebDistilleryStore();
  store.setCurrentRecipe(selected, selected.revision);
  store.switchToInteractive();
  store.recipeDraft!.name = "Draft";
  store.recipeDraft!.extractSelectors!.push("main");
  expect(selected.name).toBe("Saved recipe");
  expect(selected.extractSelectors).toEqual(["article"]);
  mocks.call.mockResolvedValueOnce({ items: [snapshot("b".repeat(64))] });
  await recipeStore.getAll();
  expect(store.recipeDraftRevision).toBe(first.revision);
  expect(store.recipeDraft!.name).toBe("Draft");
  const command = recipeStore.saveCommand(
    store.recipeDraft as never,
    store.recipeDraftRevision
  );
  expect(command).toMatchObject({
    expectedRevision: first.revision,
    recipe: { name: "Draft" },
  });
  expect(command.type).toBe("save");
  if (command.type === "save") {
    store.recipeDraft!.name = "Later draft";
    expect(command.recipe.name).toBe("Draft");
  }
});
it("creates a stable recipe identity before saving and forwards explicit immutable commands and fresh matching reads", async () => {
  const store = useWebDistilleryStore();
  store.url = "https://example.test/article";
  store.initRecipeDraft();
  const id = store.recipeDraft!.id;
  const command = recipeStore.saveCommand(store.recipeDraft as never, null);
  expect(command).toMatchObject({
    type: "save",
    expectedRevision: null,
    recipe: { id, domain: "example.test" },
  });
  mocks.call.mockResolvedValueOnce({
    id,
    revision: "c".repeat(64),
    deleted: false,
  });
  await recipeStore.mutate(command);
  expect(mocks.call).toHaveBeenLastCalledWith(
    "distilleryRecipes.mutate",
    command
  );
  mocks.call.mockResolvedValueOnce(snapshot());
  expect(
    (await recipeStore.findBestMatch("https://github.com/test/repo"))?.id
  ).toBe("builtin-github-repo");
  expect(mocks.call).toHaveBeenLastCalledWith("distilleryRecipes.match", {
    url: "https://github.com/test/repo",
  });
});
