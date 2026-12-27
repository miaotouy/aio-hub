// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { createNativeToolPlan } from "./native-tools";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import { resolveSearchLibraries } from "../../../shared/knowledge/access";
import { knowledgeToolMethods } from "../../../shared/knowledge/tool-methods";
import { distilleryToolMethods } from "../../../shared/web-distillery/tool-methods";
import type { KnowledgeLibrary } from "../../../shared/knowledge/types";

const web = {
  toolId: "web-distillery",
  toolName: "网页",
  methods: distilleryToolMethods,
};
const knowledge = {
  toolId: "knowledge",
  toolName: "资料库",
  methods: knowledgeToolMethods,
};
const access = {
  enabled: true,
  allowedLibraryIds: ["a", "b"],
  allowSearchAll: true,
  allowDocumentRead: false,
  allowResearch: false,
};
const libraries = [
  { id: "a", name: "同名" },
  { id: "b", name: "同名" },
  { id: "private", name: "未授权" },
] as KnowledgeLibrary[];
const config = {
  ...DEFAULT_TOOL_CALL_CONFIG,
  enabled: true,
  semanticSearch: true,
};
const context = {
  access,
  resolveScope: (names?: string[]) =>
    resolveSearchLibraries(access, names, async () => libraries),
};
const call = (id: string, input: object) => ({
  id,
  type: "function" as const,
  function: {
    name: "search",
    arguments: JSON.stringify({ query: "query", ...input }),
  },
});

it("routes parallel searches to the selected source, preserving its own options and defaults", async () => {
  const plan = createNativeToolPlan(
    "openai-responses",
    [knowledge, web],
    config,
    context
  );
  const calls = await plan.parseCalls([
    call("web", { source: "网页", limit: 3, web: { needContent: true } }),
    call("saved", { source: "资料库", scope: ["b"] }),
  ]);
  expect(calls[0]).toMatchObject({
    requestId: "web",
    toolId: "web-distillery",
    methodName: "searchWeb",
  });
  expect(calls[0].nativeArgs).toEqual({
    query: "query",
    count: 3,
    needContent: true,
  });
  expect(calls[1].nativeArgs).toEqual({ query: "query", libraryIds: ["b"] });
});

it("rejects ambiguous or unauthorized scopes and cross-source arguments without widening a search", async () => {
  const plan = createNativeToolPlan(
    "openai-responses",
    [knowledge, web],
    config,
    context
  );
  const rejected = await plan.parseCalls([
    call("ambiguous", { source: "资料库", scope: ["同名"] }),
    call("hidden", { source: "资料库", scope: ["a", "未授权"] }),
    call("empty", { source: "资料库", scope: [] }),
    call("wrong", { source: "网页", scope: ["a"] }),
    call("cross", { source: "网页", library: { maxChars: 5000 } }),
    call("override", {
      source: "资料库",
      library: { libraryIds: ["private"] },
    }),
  ]);
  for (const request of rejected)
    expect(request.validation?.isValid, request.requestId).toBe(false);
});

it("limits the shared declaration and dispatch to delivered sources", async () => {
  const plan = createNativeToolPlan(
    "openai-responses",
    [knowledge, web],
    config,
    { ...context, access: { ...access, enabled: false } }
  );
  const search = plan.declarations.find((d) => d.function.name === "search")!;
  expect(search.function.parameters?.required).toEqual(["query"]);
  expect(search.function.parameters?.properties.source).toBeUndefined();
  const [implicit, legacy, stale] = await plan.parseCalls([
    call("only", {}),
    call("legacy", { source: "网页" }),
    call("stale", { source: "资料库" }),
  ]);
  for (const request of [implicit, legacy])
    expect(request).toMatchObject({
      toolId: "web-distillery",
      methodName: "searchWeb",
      nativeArgs: { query: "query" },
    });
  expect(stale.validation?.isValid).toBe(false);
  const [hidden] = await plan.parseCalls([
    call("private", { source: "资料库", scope: ["a"] }),
  ]);
  expect(hidden.validation?.isValid).toBe(false);
});

it("keeps a revoked library search out of on-demand discovery", () => {
  const plan = createNativeToolPlan(
    "openai-responses",
    [knowledge, web],
    { ...config, methodDelivery: { knowledge_search: "deferred" } },
    { ...context, access: { ...access, allowedLibraryIds: [] } }
  );
  expect(plan.loadGroup?.({ methods: ["knowledge:search"] })).toBeUndefined();
});

it("keeps the declared search function stable when a same-named library method is loaded later", async () => {
  const plan = createNativeToolPlan(
    "openai-responses",
    [knowledge, web],
    { ...config, methodDelivery: { knowledge_search: "deferred" } },
    context
  );
  plan.loadGroup!({ methods: ["knowledge:search"] });
  expect(
    await plan.bindChild!("search", { query: "public", limit: 2 })
  ).toMatchObject({
    toolId: "web-distillery",
    methodName: "searchWeb",
    nativeArgs: { query: "public", count: 2 },
  });
  expect(
    await plan.bindChild!("knowledge:search", {
      query: "private",
      libraryIds: ["a"],
    })
  ).toMatchObject({
    toolId: "knowledge",
    methodName: "search",
    nativeArgs: { query: "private", libraryIds: ["a"] },
  });
});
