// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import type { ContextRecallPort } from "../../background-runtime/host/context-recall";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { RecallRetrievalRequest } from "../../shared/recall/types/retrieval";
import { createBackendRecallScope } from "./recall";
const scopes: ReturnType<typeof createBackendRecallScope>[] = [];
const entryId = "e1bbbb33-4b47-4661-ac6c-ffe3a83661eb";
afterEach(async () => {
  for (const scope of scopes.splice(0)) await scope.dispose();
});
const entry = (recallId = "allowed", enabled = true) => ({
  id: entryId,
  key: "Facts",
  content: "Saved recall content",
  recallId,
  recallName: recallId,
  enabled,
  tags: [],
  assets: [],
  priority: 100,
  createdAt: 1,
  updatedAt: 1,
});
const request = (
  extra: Partial<RecallRetrievalRequest> = {}
): RecallRetrievalRequest => ({
  mode: "always",
  userText: "Rust recall",
  aiText: "Previous answer",
  turnCount: 1,
  recentMessageTexts: [],
  settings: {},
  enabledBindings: [{ recallId: "allowed", recallName: "Allowed" }],
  ...extra,
});
function setup(
  options: {
    native?: (
      command: string,
      args: Record<string, unknown>
    ) => Promise<unknown>;
    saved?: Record<string, unknown>;
    signal?: AbortSignal;
    createScope?: ReturnType<typeof vi.fn>;
  } = {}
) {
  const run = vi.fn(
    async (command: string, args: Record<string, unknown> = {}) => {
      const override = await options.native?.(command, args);
      if (override !== undefined) return override;
      if (command === "recall_get_library_stats")
        return { allDiscoveredTags: ["Rust"] };
      if (command === "recall_compile_retrieval_pipeline")
        return {
          valid: true,
          configHash: "compiled",
          algorithmVersion: "v1",
          externalRequirements:
            args.presetId === "comprehensive"
              ? [{ kind: "query-embedding" }]
              : [],
          issues: [],
        };
      if (command === "recall_run_retrieval_pipeline")
        return {
          outcome: "success",
          results: [
            {
              entry: entry(),
              recallId: "allowed",
              recallName: "Allowed",
              score: 1,
              matchType: "key",
              highlight: null,
            },
          ],
        };
      if (command === "recall_get_entries")
        return [entry(), entry("other"), entry("allowed", false)].filter(
          ({ id }) => (args.ids as string[]).includes(id)
        );
      if (command === "recall_load_base_meta")
        return { entries: [{ id: entryId, enabled: true }] };
      return null;
    }
  );
  const configuration = {
    read: vi.fn(
      async () =>
        options.saved ?? {
          config: {
            defaultEmbeddingModel: "profile:model",
            embeddingAssetGeneration: {
              schemaVersion: 1,
              modelIdentity: "profile:model",
              generationId: "generation-a",
              activatedAt: 1,
            },
          },
        }
    ),
  };
  const models = options.createScope
    ? ({ createScope: options.createScope } as unknown as Pick<
        ChannelModelServices,
        "createScope"
      >)
    : undefined;
  const scope = createBackendRecallScope({
    configuration,
    invoke: run as ContextRecallPort,
    models: () => models,
    signal: options.signal ?? new AbortController().signal,
  });
  scopes.push(scope);
  return { scope, run, configuration };
}
// Protects saved Recall orchestration contracts, independent of native algorithms and renderer Stores.
it("loads static entries only from accepted bindings and observes editor changes on the next scope", async () => {
  let content = "first";
  const native = async (command: string, args: Record<string, unknown>) => {
    if (command === "recall_get_library_stats")
      throw Error("tag statistics unavailable");
    return command === "recall_get_entries"
      ? [{ ...entry(), content }, entry("other")].filter(({ id }) =>
          (args.ids as string[]).includes(id)
        )
      : undefined;
  };
  const first = setup({ native });
  expect(
    (
      await first.scope.resolvePlaceholderRetrieval(
        request({ mode: "static", modeParams: ["all"] })
      )
    ).content
  ).toContain("first");
  content = "edited";
  const second = setup({ native });
  const result = await second.scope.resolvePlaceholderRetrieval(
    request({ mode: "static", modeParams: [entryId] })
  );
  expect(result.resultCount).toBe(1);
  expect(result.content).toContain("edited");
});
it("prepares algorithmic queries with native tags without opening an Embedding scope", async () => {
  const createScope = vi.fn(() => {
    throw Error("unexpected embedding");
  });
  const { scope, run } = setup({ createScope });
  expect(
    (
      await scope.resolvePlaceholderRetrieval(
        request({ presetId: "algorithmic" })
      )
    ).resultCount
  ).toBe(1);
  const native = run.mock.calls.find(
    ([command]) => command === "recall_run_retrieval_pipeline"
  )![1]!.request;
  expect(native).toMatchObject({
    presetId: "algorithmic",
    filters: { recallIds: ["allowed"], tags: ["Rust"], enabledOnly: true },
  });
});
it("uses saved full model identity and generation for embeddings while sharing native cache and disposing the scope", async () => {
  const sendEmbedding = vi.fn(async () => ({
    data: [{ embedding: [1, 0, 0] }],
  }));
  const dispose = vi.fn(async () => {});
  const createScope = vi.fn(async () => ({ sendEmbedding, dispose }));
  const cache = new Map<string, unknown>();
  const native = async (command: string, args: Record<string, unknown>) => {
    const key = JSON.stringify([args.modelId, args.text]);
    if (command === "recall_get_embedding_cache") return cache.get(key) ?? null;
    if (command === "recall_set_embedding_cache") {
      cache.set(key, args.vector);
      return null;
    }
  };
  const first = setup({ createScope, native });
  expect(
    (await first.scope.resolvePlaceholderRetrieval(request())).resultCount
  ).toBe(1);
  expect(sendEmbedding).toHaveBeenCalledWith(
    "profile",
    expect.objectContaining({
      modelId: "model",
      input: expect.any(String),
      signal: expect.any(AbortSignal),
      timeout: 60000,
    }),
    { toolId: "recall", purpose: "embedding" }
  );
  const run = first.run.mock.calls.find(
    ([command]) => command === "recall_run_retrieval_pipeline"
  )![1]!.request;
  expect(run).toMatchObject({
    bundle: {
      modelSignature: "profile:model",
      assetGeneration: "generation-a",
      queryEmbedding: [1, 0, 0],
    },
  });
  const second = setup({ createScope, native });
  await second.scope.resolvePlaceholderRetrieval(request());
  expect(sendEmbedding).toHaveBeenCalledTimes(2); // primary + secondary only on first scope
  const changed = setup({
    createScope,
    native,
    saved: { config: { defaultEmbeddingModel: "other:model" } },
  });
  await changed.scope.resolvePlaceholderRetrieval(request());
  expect(sendEmbedding).toHaveBeenCalledTimes(4);
  const generationChanged = setup({
    createScope,
    native,
    saved: {
      config: {
        defaultEmbeddingModel: "profile:model",
        embeddingAssetGeneration: {
          schemaVersion: 1,
          modelIdentity: "profile:model",
          generationId: "generation-b",
          activatedAt: 2,
        },
      },
    },
  });
  await generationChanged.scope.resolvePlaceholderRetrieval(request());
  expect(sendEmbedding).toHaveBeenCalledTimes(6);
  await first.scope.dispose();
  expect(dispose).toHaveBeenCalledTimes(1);
});
it("returns actionable dependency errors instead of an empty successful recall", async () => {
  const failed = setup({
    native: async (command) => {
      if (command === "recall_get_entries")
        throw Error("repository unavailable");
    },
  });
  await expect(
    failed.scope.resolvePlaceholderRetrieval(
      request({ mode: "static", modeParams: [entryId] })
    )
  ).rejects.toMatchObject({ code: "CONTEXT_DEPENDENCY_FAILED" });
  const missing = setup();
  await expect(
    missing.scope.resolvePlaceholderRetrieval(request())
  ).rejects.toMatchObject({ code: "CONTEXT_DEPENDENCY_FAILED" });
});
it("cancels a waiting native read without affecting another assembly or accepting its late result", async () => {
  const abort = new AbortController();
  let release!: (value: unknown) => void;
  const blocked = setup({
    signal: abort.signal,
    native: (command) =>
      command === "recall_get_entries"
        ? new Promise((resolve) => {
            release = resolve;
          })
        : Promise.resolve(undefined),
  });
  const pending = blocked.scope.resolvePlaceholderRetrieval(
    request({ mode: "static", modeParams: [entryId] })
  );
  const failure = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  abort.abort();
  await failure;
  let disposed = false;
  const disposal = blocked.scope.dispose().then(() => {
    disposed = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(disposed).toBe(false);
  const other = setup();
  expect(
    (
      await other.scope.resolvePlaceholderRetrieval(
        request({ mode: "static", modeParams: [entryId] })
      )
    ).resultCount
  ).toBe(1);
  release([entry()]);
  await disposal;
  expect(disposed).toBe(true);
});
