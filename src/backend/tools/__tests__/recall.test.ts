// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { createRecallTool, type BackendRecallPorts } from "../recall";
import { createToolFixture, until } from "./fixture";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import type { ToolArguments } from "../../../shared/runtime/tools";
import type { RecallCollectionMeta } from "../../../shared/recall/types/recall-collection";
import type { RecallEntry } from "../../../shared/recall/types/recall-entry";
const owners: ReturnType<typeof createToolFixture>[] = [];
afterEach(async () => {
  for (const owner of owners.splice(0)) {
    await owner.runtime.shutdown();
    await owner.registry.shutdown();
  }
});
function fixture(options: Partial<BackendRecallPorts> = {}) {
  const saved: RecallEntry = {
    id: "entry",
    key: "Full title",
    content: "before unique after",
    tags: [{ name: "kept", weight: 2 }],
    assets: [
      {
        id: "asset",
        name: "photo",
        mimeType: "image/png",
        protocol: "appdata://",
      },
    ],
    priority: 4,
    enabled: true,
    createdAt: 1,
    updatedAt: 2,
  };
  const entries = new Map([[saved.id, saved]]);
  const otherCollections = [
    { id: "disabled", name: "Disabled" },
    { id: "private", name: "Unbound" },
  ].map((base) => ({
    ...base,
    entries: [{ ...saved, id: base.id + "-entry" }],
  }));
  const meta = () =>
    ({
      id: "bound",
      name: "Renamed",
      description: "Memory",
      entries: [...entries.values()],
    }) as unknown as RecallCollectionMeta;
  const native = vi.fn(
    async (command: string, args: Record<string, unknown> = {}) => {
      if (command === "recall_load_base_meta")
        return args.recallId === "bound"
          ? meta()
          : (otherCollections.find((base) => base.id === args.recallId) ??
              null);
      if (command === "recall_load_entry")
        return structuredClone(entries.get(args.entryId as string) ?? null);
      if (command === "recall_upsert_entry") {
        const entry = structuredClone(args.entry as RecallEntry);
        entries.set(entry.id, entry);
        return entry;
      }
      if (command === "recall_compile_retrieval_pipeline")
        return {
          valid: true,
          configHash: "hash",
          externalRequirements:
            args.presetId === "comprehensive"
              ? [{ kind: "query-embedding" }]
              : [],
          errors: [],
        };
      if (command === "recall_run_retrieval_pipeline")
        return {
          outcome: "success",
          configHash: "hash",
          results: [meta(), ...otherCollections].flatMap((base) =>
            base.entries.map((entry) => ({
              entry,
              recallId: base.id,
              recallName: base.name,
              score: 5,
            }))
          ),
        };
      if (command === "recall_get_embedding_cache") return null;
      if (
        [
          "recall_set_embedding_cache",
          "recall_load_model_vectors",
          "recall_rebuild_tag_pool_index",
        ].includes(command)
      )
        return null;
      throw Error("Unexpected command: " + command);
    }
  );
  const readConfig = vi.fn(async () => null);
  const owner = createToolFixture(
    createRecallTool({
      invoke: native as BackendRecallPorts["invoke"],
      configuration: { read: readConfig },
      models: () => undefined,
      ...options,
    })
  );
  owners.push(owner);
  const agent = owner.saveAgent({
    recallConfig: {
      enabled: true,
      bindings: [
        { recallId: "bound", recallName: "Old name", enabled: true },
        { recallId: "disabled", recallName: "Disabled", enabled: false },
      ],
    },
    toolCallConfig: {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      toolToggles: { "recall-basic": true },
      defaultAutoApprove: true,
    },
  });
  const command = (method: string, args: ToolArguments = {}) => ({
    operationId: crypto.randomUUID(),
    toolId: "recall-basic",
    method,
    args,
    agent: { id: agent.id },
  });
  const settle = (id: string) =>
    until(
      async () => (await owner.client.read(id)).snapshot,
      (task) => ["completed", "failed", "cancelled"].includes(task.status)
    );
  const execute = async (method: string, args: ToolArguments = {}) =>
    settle((await owner.client.submitAgent(command(method, args))).id);
  return {
    ...owner,
    agent,
    command,
    settle,
    execute,
    native,
    entries,
    readConfig,
  };
}
it("defaults search to enabled role bindings and excludes out-of-scope hits", async () => {
  const owner = fixture();
  const task = await owner.execute("searchEntries", { query: "unique" });
  expect(task).toMatchObject({
    status: "completed",
    result: {
      count: 1,
      presetId: "algorithmic",
      results: [
        { id: "entry", recallId: "bound", content: "before unique after" },
      ],
    },
  });
  expect(owner.native).toHaveBeenCalledWith(
    "recall_run_retrieval_pipeline",
    expect.objectContaining({
      request: expect.objectContaining({
        query: "unique",
        filters: expect.objectContaining({
          recallIds: ["bound"],
          enabledOnly: true,
        }),
      }),
    }),
    expect.any(AbortSignal)
  );
});
it("uses saved enabled bindings, current names and bounded pipeline results", async () => {
  const owner = fixture();
  expect(await owner.execute("listRecallCollections")).toMatchObject({
    status: "completed",
    result: { bases: [{ id: "bound", name: "Renamed", entryCount: 1 }] },
  });
  expect(
    await owner.execute("searchEntries", {
      query: "unique",
      recallNames: ["Renamed"],
      maxChars: 6,
    })
  ).toMatchObject({
    status: "completed",
    result: {
      results: [{ id: "entry", content: "before", score: 5 }],
      truncated: true,
    },
  });
  expect(owner.native).toHaveBeenCalledWith(
    "recall_run_retrieval_pipeline",
    expect.objectContaining({
      request: expect.objectContaining({
        filters: expect.objectContaining({
          recallIds: ["bound"],
          enabledOnly: true,
        }),
      }),
    }),
    expect.any(AbortSignal)
  );
  expect(
    await owner.execute("readEntry", {
      entryId: "entry",
      offset: 7,
      maxChars: 6,
    })
  ).toMatchObject({
    status: "completed",
    result: { entry: { content: "unique" }, nextOffset: 13, truncated: true },
  });
  expect(owner.readConfig).toHaveBeenCalledTimes(1);
});
it("uses the saved global Embedding route for comprehensive search and releases the model scope on success and failure", async () => {
  const sendEmbedding = vi.fn(async () => ({ data: [{ embedding: [1, 0] }] }));
  const dispose = vi.fn(async () => {});
  const owner = fixture({
    configuration: {
      read: async () => ({
        config: { defaultEmbeddingModel: "saved-profile:saved-embedding" },
      }),
    },
    models: () =>
      ({
        createScope: async () => ({ sendEmbedding, dispose }),
      }) as unknown as ReturnType<BackendRecallPorts["models"]>,
  });
  expect(
    await owner.execute("searchEntries", {
      query: "a memory",
      presetId: "comprehensive",
    })
  ).toMatchObject({ status: "completed" });
  expect(sendEmbedding).toHaveBeenCalledWith(
    "saved-profile",
    expect.objectContaining({
      modelId: "saved-embedding",
      input: "a memory",
      signal: expect.any(AbortSignal),
    }),
    { toolId: "recall", purpose: "embedding" }
  );
  expect(owner.native).toHaveBeenCalledWith(
    "recall_load_model_vectors",
    { recallId: "bound", modelId: "saved-embedding" },
    expect.any(AbortSignal)
  );
  expect(dispose).toHaveBeenCalledTimes(1);
  owner.native.mockClear();
  sendEmbedding.mockRejectedValueOnce(Error("Embedding unavailable"));
  expect(
    await owner.execute("searchEntries", {
      query: "fail",
      presetId: "comprehensive",
    })
  ).toMatchObject({ status: "failed" });
  expect(
    owner.native.mock.calls.some(
      ([command]) => command === "recall_run_retrieval_pipeline"
    )
  ).toBe(false);
  expect(dispose).toHaveBeenCalledTimes(2);
});
it("rejects unbound and disabled targets, empty explicit scope and removed bindings before reading their contents", async () => {
  const owner = fixture();
  for (const method of ["readEntry", "upsertEntry", "updateEntryContent"]) {
    expect(
      await owner.execute(method, {
        recallId: "private",
        key: "secret",
        ...(method === "upsertEntry" ? { content: "overwrite" } : {}),
      })
    ).toMatchObject({
      status: "failed",
      error: { code: "RECALL_UNAUTHORIZED" },
    });
  }
  expect(
    await owner.execute("searchEntries", {
      query: "secret",
      recallIds: ["disabled"],
    })
  ).toMatchObject({ status: "failed", error: { code: "RECALL_UNAUTHORIZED" } });
  expect(
    await owner.execute("searchEntries", { query: "secret", recallIds: [] })
  ).toMatchObject({ status: "failed", error: { code: "INVALID_ARGUMENTS" } });
  expect(owner.native).not.toHaveBeenCalled();
  owner.saveAgent({
    ...owner.agent,
    recallConfig: {
      enabled: false,
      bindings: owner.agent.recallConfig!.bindings,
    },
  });
  expect(
    await owner.execute("searchEntries", { query: "secret" })
  ).toMatchObject({ status: "failed", error: { code: "RECALL_DISABLED" } });
  expect(owner.native).not.toHaveBeenCalled();
});
it("preserves attachments and metadata during upsert, previews changes and supports deleting a unique content fragment", async () => {
  const owner = fixture();
  expect(
    await owner.execute("upsertEntry", {
      key: "Full title",
      content: "keep unique remainder",
    })
  ).toMatchObject({
    status: "completed",
    result: { isNew: false, entryId: "entry" },
  });
  expect(owner.entries.get("entry")).toMatchObject({
    tags: [{ name: "kept", weight: 2 }],
    assets: [{ id: "asset" }],
    priority: 4,
    createdAt: 1,
  });
  expect(
    await owner.execute("updateEntryContent", {
      entryId: "entry",
      targetContent: "unique ",
      replaceWith: "",
      dryRun: true,
    })
  ).toMatchObject({
    status: "completed",
    result: { dryRun: true, content: "keep remainder" },
  });
  expect(owner.entries.get("entry")?.content).toBe("keep unique remainder");
  expect(
    await owner.execute("updateEntryContent", {
      entryId: "entry",
      targetContent: "unique ",
      replaceWith: "",
    })
  ).toMatchObject({ status: "completed" });
  expect(owner.entries.get("entry")?.content).toBe("keep remainder");
  expect(
    await owner.execute("upsertEntry", { key: "New", content: "Fresh fact" })
  ).toMatchObject({ status: "completed", result: { isNew: true } });
  expect(owner.entries.size).toBe(2);
});
it("requires exact unique entry and replacement targets, rejecting malformed updates without writes", async () => {
  const owner = fixture();
  owner.entries.get("entry")!.content = "repeat repeat";
  const invalidUpdates: ToolArguments[] = [
    { key: "Full", replaceContent: "wrong target" },
    { entryId: "entry", targetContent: "repeat", replaceWith: "new" },
    { entryId: "entry", targetContent: "missing", replaceWith: "new" },
    {
      entryId: "entry",
      targetContent: "repeat ",
      replaceWith: "new",
      replaceContent: "conflict",
    },
    { entryId: "entry", replaceContent: false },
  ];
  for (const args of invalidUpdates)
    expect(await owner.execute("updateEntryContent", args)).toMatchObject({
      status: "failed",
    });
  expect(
    owner.native.mock.calls.some(
      ([command]) => command === "recall_upsert_entry"
    )
  ).toBe(false);
  expect(owner.entries.get("entry")?.content).toBe("repeat repeat");
});
it("waits for standard approval and freezes the accepted binding scope", async () => {
  const owner = fixture();
  owner.saveAgent({
    ...owner.agent,
    toolCallConfig: {
      ...owner.agent.toolCallConfig!,
      defaultAutoApprove: false,
    },
  });
  const receipt = await owner.client.submitAgent(
    owner.command("upsertEntry", { key: "Approved", content: "Remember" })
  );
  const waiting = await until(
    async () => (await owner.client.read(receipt.id)).snapshot,
    (task) => task.status === "waitingApproval"
  );
  expect(owner.native).not.toHaveBeenCalled();
  owner.saveAgent({
    ...owner.agent,
    recallConfig: { enabled: true, bindings: [] },
  });
  await owner.client.resolveApproval({
    taskId: waiting.id,
    approvalId: waiting.approval!.id,
    decision: "approve",
  });
  expect(await owner.settle(receipt.id)).toMatchObject({ status: "completed" });
  owner.native.mockClear();
  expect(
    await owner.execute("upsertEntry", {
      key: "After revocation",
      content: "no",
    })
  ).toMatchObject({ status: "failed", error: { code: "RECALL_DISABLED" } });
  expect(owner.native).not.toHaveBeenCalled();
});
