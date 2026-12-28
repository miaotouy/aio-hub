// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PipelineContext } from "../../../../shared/chat/pipeline/types";
import { shouldActivate } from "../../../../shared/recall/retrieval-policy";
import type { RecallRetrievalRequest } from "../../../../shared/recall/types/retrieval";
import { createRecallProcessors } from "./recall-processor";

const resolvePlaceholderRetrieval = vi.fn();
const { RecallProcessor } = createRecallProcessors({
  resolvePlaceholderRetrieval,
});

const binding = {
  recallId: "collection-1",
  recallName: "Memory",
  enabled: true,
};
function createContext(messages: PipelineContext["messages"]) {
  return {
    messages,
    agentConfig: {
      recallConfig: { enabled: true, bindings: [binding] },
    },
    logs: [],
    sharedData: new Map(),
    index: {},
    detail: {},
    settings: {},
    timestamp: 0,
  } as unknown as PipelineContext;
}

describe("RecallProcessor", () => {
  beforeEach(() => {
    resolvePlaceholderRetrieval.mockReset();
    resolvePlaceholderRetrieval.mockResolvedValue({
      activated: true,
      content: "retrieved",
      resultCount: 1,
    });
  });

  it("injects before session history and processes the generated placeholder", async () => {
    const context = createContext([
      { role: "user", content: "query", sourceType: "session_history" },
    ]);
    await new RecallProcessor().execute(context);

    expect(context.messages[0]).toMatchObject({
      role: "user",
      sourceType: "depth_injection",
      content: "retrieved",
    });
    expect(context.messages[1].content).toBe("query");
  });

  it("places only unreferenced enabled collections automatically and honors their triggers", async () => {
    const ctx = createContext([
      {
        role: "system",
        content: "Here: 【recall::collection=collection-1::limit=2】",
      },
      {
        role: "assistant",
        content: "rust history",
        sourceType: "session_history",
      },
      { role: "user", content: "query", sourceType: "session_history" },
    ]);
    ctx.agentConfig.recallConfig!.autoInjectPosition = "before_last_user";
    ctx.agentConfig.recallConfig!.bindings.push(
      { ...binding, recallId: "second", when: "gate", whenParams: ["rust"] },
      { ...binding, recallId: "disabled", enabled: false }
    );
    resolvePlaceholderRetrieval.mockImplementation(
      async (request: RecallRetrievalRequest) => ({
        activated: shouldActivate(request),
        content: request.recallId,
        resultCount: 1,
      })
    );
    await new RecallProcessor().execute(ctx);
    expect(ctx.messages.map((message) => message.content)).toEqual([
      "Here: collection-1",
      "rust history",
      "second",
      "query",
    ]);
    expect(resolvePlaceholderRetrieval).toHaveBeenCalledTimes(2);
    expect(resolvePlaceholderRetrieval).toHaveBeenCalledWith(
      expect.objectContaining({
        recallId: "second",
        mode: "gate",
        modeParams: ["rust"],
      })
    );
  });

  it("leaves all collections to an explicit unnamed placeholder", async () => {
    const ctx = createContext([
      { role: "system", content: "Here: 【recall】" },
      { role: "user", content: "query", sourceType: "session_history" },
    ]);
    await new RecallProcessor().execute(ctx);
    expect(ctx.messages.map((m) => m.content)).toEqual([
      "Here: retrieved",
      "query",
    ]);
    expect(resolvePlaceholderRetrieval).toHaveBeenCalledTimes(1);
  });

  it("uses the history for gate evaluation and gives explicit legacy profiles precedence over global presets", async () => {
    const context = createContext([
      {
        role: "system",
        content:
          "【recall::collection=collection-1::when=gate::gate-tags=rust::profile=semantic】",
      },
      { role: "user", content: "preset user text" },
      {
        role: "assistant",
        content: "previous answer",
        sourceType: "session_history",
      },
      { role: "user", content: "current query", sourceType: "session_history" },
    ]);
    Object.assign(context.agentConfig, {
      recallSettings: { defaultPresetId: "algorithmic" },
    });
    await new RecallProcessor().execute(context);
    expect(context.messages[0].content).toBe("retrieved");
    expect(resolvePlaceholderRetrieval).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "gate",
        modeParams: ["rust"],
        presetId: "comprehensive",
        userText: "current query",
        aiText: "previous answer",
        turnCount: 1,
        recentMessageTexts: ["previous answer", "current query"],
      })
    );
  });

  it("reports invalid placeholders without blocking valid retrieval", async () => {
    const context = createContext([
      {
        role: "system",
        content: "【recall::old::4】 【recall::collection=collection-1】",
      },
      { role: "user", content: "query", sourceType: "session_history" },
    ]);
    await new RecallProcessor().execute(context);
    expect(context.messages[0].content).toBe("【recall::old::4】 retrieved");
    expect(context.logs).toEqual([
      expect.objectContaining({
        level: "warn",
        message: "Recall 占位符参数必须使用 key=value",
        details: expect.objectContaining({
          messageIndex: 0,
          raw: "【recall::old::4】",
        }),
      }),
    ]);
  });

  it("skips incomplete bindings and gives old or missing turn intervals the one-turn default", async () => {
    const entries = [crypto.randomUUID(), crypto.randomUUID()];
    const context = createContext([
      { role: "user", content: "query", sourceType: "session_history" },
    ]);
    context.agentConfig.recallConfig!.bindings = [
      { ...binding, recallId: "gate", when: "gate", whenParams: [] },
      { ...binding, recallId: "blank", when: "gate", whenParams: [" ", ""] },
      { ...binding, recallId: "unset", when: "static" },
      { ...binding, recallId: "empty", when: "static", whenParams: [] },
      { ...binding, recallId: "turn", when: "turn" },
      { ...binding, recallId: "legacy", when: "turn", whenParams: ["3D"] },
      { ...binding, recallId: "all", when: "static", whenParams: ["all"] },
      {
        ...binding,
        recallId: "entries",
        when: "static",
        whenParams: [...entries],
      },
    ];
    resolvePlaceholderRetrieval.mockImplementation(
      async (request: RecallRetrievalRequest) => ({
        activated: shouldActivate(request),
        content: request.recallId,
        resultCount: 1,
      })
    );

    await new RecallProcessor().execute(context);

    expect(context.messages.map(({ content }) => content)).toEqual([
      "turn\nlegacy\nall\nentries",
      "query",
    ]);
    expect(
      resolvePlaceholderRetrieval.mock.calls.map(([request]) => [
        request.recallId,
        request.mode,
        request.modeParams,
      ])
    ).toEqual([
      ["turn", "turn", ["1"]],
      ["legacy", "turn", ["1"]],
      ["all", "static", ["all"]],
      ["entries", "static", entries],
    ]);
    expect(context.logs).toEqual([]);
  });

  it("treats blank explicit gate tags as inactive", async () => {
    const context = createContext([
      {
        role: "system",
        content: "before【recall::when=gate::gate-tags=%20】after",
      },
      { role: "user", content: "two words", sourceType: "session_history" },
    ]);
    resolvePlaceholderRetrieval.mockImplementation(
      async (request: RecallRetrievalRequest) => ({
        activated: shouldActivate(request),
        content: "retrieved",
        resultCount: 1,
      })
    );

    await new RecallProcessor().execute(context);

    expect(context.messages[0].content).toBe("beforeafter");
  });

  it("strips valid preset placeholders when disabled and preserves literal history", async () => {
    const raw = "【recall::collection=collection-1】";
    const invalid = "【recall::when=turn::every-turns=3D】";
    const context = createContext([
      {
        role: "system",
        content: `before${raw}after ${invalid}`,
        sourceType: "agent_preset",
      },
      { role: "system", content: raw, sourceType: "agent_preset" },
      { role: "user", content: raw, sourceType: "session_history" },
    ]);
    context.agentConfig.recallConfig!.enabled = false;

    await new RecallProcessor().execute(context);

    expect(context.messages.map(({ content }) => content)).toEqual([
      `beforeafter ${invalid}`,
      raw,
    ]);
    expect(context.logs).toContainEqual(
      expect.objectContaining({
        level: "warn",
        details: expect.objectContaining({ raw: invalid, key: "every-turns" }),
      })
    );
    expect(resolvePlaceholderRetrieval).not.toHaveBeenCalled();
  });
});

// Protect automatic-vs-explicit placement, original tool roles and request-only lifecycle.
describe("cache-friendly automatic Recall", () => {
  function optimized() {
    const ctx = createContext([
      {
        role: "system",
        content: "fixed",
        sourceType: "agent_preset",
        sourceId: "base",
      },
      {
        role: "user",
        content: "query",
        sourceType: "session_history",
        sourceId: "user",
      },
    ]);
    Object.assign(ctx, { traceProcessor: () => () => {} });
    ctx.agentConfig.parameters = {
      contextCacheOptimization: { enabled: true },
    };
    ctx.agentConfig.recallConfig!.autoInjectPosition = "context_head";
    return ctx;
  }
  beforeEach(() => {
    resolvePlaceholderRetrieval.mockReset();
    resolvePlaceholderRetrieval.mockResolvedValue({
      activated: true,
      content: "memory",
      resultCount: 1,
    });
  });
  it("keeps preset System text fixed and identifies automatic Recall and its placeholder", async () => {
    const ctx = optimized();
    await new RecallProcessor().execute(ctx);
    expect(ctx.messages.find((m) => m.sourceId === "base")?.content).toBe(
      "fixed"
    );
    expect(ctx.messages[ctx.messages.length - 2]).toMatchObject({
      role: "user",
      sourceId: "recall:auto",
      content: "<runtime-context>\nmemory\n</runtime-context>",
    });
    expect(ctx.messages[ctx.messages.length - 2]?._snapshotFragments).toEqual([
      expect.objectContaining({
        sourceId: "collection-1",
        collection: "collection-1",
        placeholder: "【recall::collection=collection-1】",
        content: "memory",
      }),
    ]);
    expect(ctx.messages[ctx.messages.length - 1]?.sourceId).toBe("user");
    expect(ctx.agentConfig.recallConfig?.autoInjectPosition).toBe(
      "context_head"
    );
  });
  it("keeps before-last-user retrieval ahead of the question when a palette follows history", async () => {
    const ctx = optimized();
    ctx.agentConfig.parameters = {};
    ctx.agentConfig.recallConfig!.autoInjectPosition = "before_last_user";
    ctx.messages.push({
      role: "user",
      content: "palette",
      sourceType: "anchor_injection",
      _summaryTransient: true,
    });
    await new RecallProcessor().execute(ctx);
    expect(ctx.messages.map((m) => m.content)).toEqual([
      "fixed\n\nmemory",
      "query",
      "palette",
    ]);
  });
  it.each([true, false])(
    "keeps normalized tool receipts out of the recall query and gate (optimization: %s)",
    async (enabled) => {
      const ctx = optimized();
      ctx.agentConfig.parameters!.contextCacheOptimization!.enabled = enabled;
      ctx.agentConfig.recallConfig!.autoInjectPosition = "before_last_user";
      ctx.messages.push(
        {
          role: "assistant",
          content: "calling",
          sourceType: "session_history",
        },
        {
          role: "user",
          _historyRole: "tool",
          content: "tool result",
          sourceType: "session_history",
        }
      );
      await new RecallProcessor().execute(ctx);
      expect(resolvePlaceholderRetrieval).toHaveBeenCalledWith(
        expect.objectContaining({
          userText: "query",
          turnCount: 1,
          recentMessageTexts: ["query"],
        })
      );
      expect(ctx.messages.slice(-3).map((m) => m.content)).toEqual([
        "query",
        "calling",
        "tool result",
      ]);
      expect(ctx.messages[ctx.messages.length - 4].content).toContain("memory");
    }
  );
  it("keeps explicit Recall in its configured role and position", async () => {
    const ctx = optimized();
    ctx.messages[0].content = "fixed 【recall::collection=collection-1】";
    await new RecallProcessor().execute(ctx);
    expect(ctx.messages.find((m) => m.sourceId === "base")).toMatchObject({
      role: "system",
      content: "fixed memory",
    });
    expect(
      ctx.messages.filter((m) => m.role === "user").map((m) => m.content)
    ).toEqual(["query"]);
  });
  it("removes inactive automatic blocks and regenerates only the current request's data", async () => {
    const first = optimized();
    await new RecallProcessor().execute(first);
    resolvePlaceholderRetrieval.mockResolvedValue({
      activated: false,
      content: "",
      resultCount: 0,
    });
    const second = optimized();
    await new RecallProcessor().execute(second);
    expect(
      second.messages.filter((m) => m.role === "user").map((m) => m.content)
    ).toEqual(["query"]);
    expect(first.detail).toEqual({});
    expect(second.detail).toEqual({});
  });
  it("preserves the configured legacy placement when optimization is disabled", async () => {
    const ctx = optimized();
    ctx.agentConfig.parameters!.contextCacheOptimization!.enabled = false;
    await new RecallProcessor().execute(ctx);
    expect(
      ctx.messages.map(({ role, content }) => ({ role, content }))
    ).toEqual([
      { role: "system", content: "fixed\n\nmemory" },
      { role: "user", content: "query" },
    ]);
  });

  it.each([true, false])(
    "omits inactive auto blocks and separators beside active collections (optimization: %s)",
    async (enabled) => {
      const ctx = optimized();
      ctx.agentConfig.parameters!.contextCacheOptimization!.enabled = enabled;
      ctx.agentConfig.recallConfig!.bindings = [
        { ...binding, recallId: "early", when: "gate", whenParams: ["rust"] },
        { ...binding, recallId: "active" },
        { ...binding, recallId: "late", when: "turn", whenParams: ["2"] },
      ];
      resolvePlaceholderRetrieval.mockImplementation(
        async (request: RecallRetrievalRequest) => ({
          activated: shouldActivate(request),
          content: request.recallId,
          resultCount: 1,
        })
      );

      await new RecallProcessor().execute(ctx);

      if (enabled) {
        expect(ctx.messages.find((m) => m.sourceId === "base")?.content).toBe(
          "fixed"
        );
        expect(
          ctx.messages.find((m) => m.sourceId === "recall:auto")?.content
        ).toBe("<runtime-context>\nactive\n</runtime-context>");
      } else {
        expect(ctx.messages.map(({ content }) => content)).toEqual([
          "fixed\n\nactive",
          "query",
        ]);
      }
    }
  );

  it.each([true, false])(
    "keeps an inactive non-cached block out of the request (preset System: %s)",
    async (withSystem) => {
      const ctx = optimized();
      ctx.agentConfig.parameters!.contextCacheOptimization!.enabled = false;
      if (withSystem) ctx.messages[0].content = "fixed \n\n";
      else ctx.messages.shift();
      resolvePlaceholderRetrieval.mockResolvedValue({
        activated: false,
        content: "",
        resultCount: 0,
      });

      await new RecallProcessor().execute(ctx);

      expect(ctx.messages.map(({ content }) => content)).toEqual(
        withSystem ? ["fixed \n\n", "query"] : ["query"]
      );
    }
  );
});
