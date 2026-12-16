import { trajectorySummary } from "../../../../shared/chat/contextTrajectory";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import {
  projectSnapshot,
  freezeSnapshotSources,
  snapshotHash,
} from "../../../../backend/chat/execution/request-snapshot-projection";
import {
  compareRequestSnapshots,
  compareReasoningRemovals,
  defaultSnapshot,
  defaultSnapshotBaseline,
  usageReadRatio,
  snapshotVcpPlaceholders,
} from "../requestSnapshotComparison";
import {
  RequestSnapshotRepository,
  boundAttempt,
  SNAPSHOT_LIMITS,
  snapshotBytes,
} from "../../../../backend/chat/execution/request-snapshot-repository";
import type {
  ChatRequestAttemptSnapshot,
  SessionRequestSnapshotFile,
} from "../../../../shared/chat/types/requestSnapshot";
import type { ChatSessionDetail } from "../../../../shared/chat/session";
import type { WireRequest } from "@aiohub/llm-core";
beforeAll(() => {
  vi.stubGlobal("crypto", webcrypto);
});
function snapshot(
  id = "a",
  patch: Partial<ChatRequestAttemptSnapshot> = {}
): ChatRequestAttemptSnapshot {
  return {
    attemptId: id,
    requestId: "request",
    attemptIndex: 1,
    sessionId: "session",
    assistantNodeIds: ["assistant"],
    triggerNodeId: "user",
    startedAt: 1,
    status: "completed",
    route: {
      logicalProfileId: "logical",
      logicalModelId: "model",
      actualProfileId: "physical",
      actualModelId: "model",
      providerType: "openai",
    },
    captureQuality: "complete",
    inputHash: "same",
    messages: [],
    sources: [],
    providerUsageStatus: "missing",
    ...patch,
  };
}
function wire(value: unknown): WireRequest {
  return {
    method: "POST",
    url: "https://secret:credential@example.test?api_key=hidden",
    headers: { authorization: "secret" },
    body: { kind: "json", value: value as any },
    streaming: false,
  };
}
function memoryIO() {
  const files = new Map<string, string>();
  return {
    files,
    read: vi.fn(async (id: string) =>
      files.has(id)
        ? (JSON.parse(files.get(id)!) as SessionRequestSnapshotFile)
        : null
    ),
    write: vi.fn(async (file: SessionRequestSnapshotFile) => {
      files.set(file.sessionId, JSON.stringify(file));
    }),
  };
}
describe("reasoning removal comparison", () => {
  const item = (idHash: string) => ({
    idHash,
    reason: "prefix_mismatch" as const,
  });
  const after = snapshot("after", {
    reasoningRemovals: { prefix_mismatch: 2 },
    reasoningRemovalItems: [item("a"), item("b")],
  });
  it("compares identities even when totals match and the removal reason changes", () => {
    const before = snapshot("before", {
      reasoningRemovals: { prefix_mismatch: 1, turn_boundary: 1 },
      reasoningRemovalItems: [
        item("c"),
        { idHash: "b", reason: "turn_boundary" },
      ],
    });
    expect(compareReasoningRemovals(after, before)).toMatchObject({
      repeated: 1,
      onlyCurrent: 1,
      unknown: 0,
    });
  });
  it("preserves uncertainty for legacy, missing and partial reports, unlike an explicit empty report", () => {
    const before = snapshot("before", {
      reasoningRemovals: { prefix_mismatch: 2 },
    });
    expect(compareReasoningRemovals(after, before)?.unknown).toBe(2);
    expect(compareReasoningRemovals(after, snapshot())?.unknown).toBe(2);
    before.reasoningRemovalItems = [item("b")];
    expect(compareReasoningRemovals(after, before)).toMatchObject({
      repeated: 1,
      onlyCurrent: 0,
      unknown: 1,
    });
    expect(
      compareReasoningRemovals(
        after,
        snapshot("empty", { reasoningRemovalItems: [] })
      )?.onlyCurrent
    ).toBe(2);
  });
});

describe("request projections and comparison", () => {
  it("compares turn instructions after the stable Responses input and preserves legacy prefix semantics", async () => {
    const project = async (model: string, instructions: string, vcp = false) =>
      snapshot(
        instructions,
        await projectSnapshot(
          wire({
            model,
            instructions,
            input: [{ role: "user", content: "q" }],
          }),
          vcp
        )
      );
    const before = await project("gpt-6.2-sol", "old");
    const after = await project("gpt-6.2-sol", "new");
    expect(compareRequestSnapshots(before, after)).toMatchObject({
      systemChanged: false,
      turnInstructionsChanged: true,
      boundaryEqual: true,
      partDiff: { left: { textPreview: "old" }, right: { textPreview: "new" } },
    });
    for (const [model, vcp] of [
      ["gpt-6.1-sol", false],
      ["gpt-6.2-sol", true],
    ] as const) {
      expect(
        compareRequestSnapshots(
          await project(model, "old", vcp),
          await project(model, "new", vcp)
        )
      ).toMatchObject({ systemChanged: true, turnInstructionsChanged: false });
    }
  });
  it("locates VCP placeholders in the sent protocol when a stored preview has been dropped", async () => {
    const projected = await projectSnapshot(
      wire({
        instructions: "{{AIOgugu}}",
        input: [
          { role: "user", content: "hello" },
          {
            role: "system",
            content: [
              {
                type: "text",
                text: "《《项目日记本::RiverMemo::Time》》 {{VarSystemInfo}}",
              },
            ],
          },
        ],
      }),
      true
    );
    for (const part of projected.messages[1].parts) {
      delete part.textPreview;
      part.textState = "omitted";
    }
    const current = snapshot("vcp", {
      ...projected,
      route: { ...snapshot().route, providerType: "vcp" },
    });
    expect(snapshotVcpPlaceholders(current)).toEqual([
      { index: -1, placeholders: ["{{AIOgugu}}"] },
      {
        index: 1,
        placeholders: [
          "《《项目日记本::RiverMemo::Time》》",
          "{{VarSystemInfo}}",
        ],
      },
    ]);
    expect(
      snapshotVcpPlaceholders({ ...current, route: snapshot().route })
    ).toEqual(snapshotVcpPlaceholders(current));
    const ordinary = await projectSnapshot(
      wire({ messages: [{ role: "system", content: "{{AIOgugu}}" }] })
    );
    expect(snapshotVcpPlaceholders(snapshot("ordinary", ordinary))).toEqual([]);
  });
  it("recognizes placeholders in older VCP snapshots and attributes changed bridge output", async () => {
    const oldProjection = await projectSnapshot(
      wire({ messages: [{ role: "system", content: "{{TarSysPrompt}}" }] })
    );
    expect(
      snapshotVcpPlaceholders(
        snapshot("old", {
          ...oldProjection,
          route: { ...snapshot().route, providerType: "vcp" },
        })
      )
    ).toEqual([{ index: 0, placeholders: ["{{TarSysPrompt}}"] }]);
    const frozen = freezeSnapshotSources(
      [
        {
          role: "system",
          content: "new recall",
          sourceType: "depth_injection",
          sourceId: "preset",
          _vcpExpanded: true,
        },
      ],
      undefined
    );
    const sources = await frozen.sources;
    const current = snapshot("after", { inputHash: "changed", sources });
    const before = snapshot("before", {
      sources: sources.map((s) => ({ ...s, contentHash: "old" })),
    });
    expect(sources[0]).toMatchObject({
      sourceType: "depth_injection",
      vcpExpanded: true,
    });
    expect(compareRequestSnapshots(before, current).causes).toContain(
      "VCP 消息内容变化"
    );
    expect(compareRequestSnapshots(current, current).causes).not.toContain(
      "VCP 消息内容变化"
    );
  });
  async function clockSnapshot(time: string, diary: string, tool = false) {
    const messages = [
      {
        role: "system" as const,
        sourceId: "memory",
        sourceType: "agent_preset" as const,
        _name: "日记摘录",
        _vcpExpanded: true,
        content: `${diary}\n当前时间：${time}`,
      },
      ...(tool
        ? [
            {
              role: "assistant" as const,
              sourceType: "session_history" as const,
              sourceId: "call",
              content: "lookup",
            },
          ]
        : []),
      {
        role: "system" as const,
        sourceId: "environment",
        sourceType: "agent_preset" as const,
        _name: "运行环境",
        content: `当前时间：${time}`,
      },
    ];
    const clocks = [{ name: "datetime", args: [], output: time }];
    const frozen = freezeSnapshotSources(
      messages,
      new Map([
        ["memory", clocks],
        ["environment", clocks],
      ])
    );
    const request = wire({
      messages: messages.map(({ role, content }) => ({ role, content })),
    });
    request.sourceMap = {
      messages: frozen.messageKeys,
      system: [],
      complete: false,
    };
    return snapshot(time, {
      ...(await projectSnapshot(request)),
      sources: await frozen.sources,
    });
  }
  it("isolates the clock in a truncated VCP message and locates its duplicate across tool insertion", async () => {
    const diary = "日记".repeat(12000);
    const a = await clockSnapshot("09:51:07", diary);
    const b = await clockSnapshot("09:51:19", diary, true);
    expect(a.messages[0].parts[0].textState).toBe("truncated");
    expect(a.messages[0].parts[0].textPreview).toEqual(
      b.messages[0].parts[0].textPreview
    );
    const result = compareRequestSnapshots(a, b);
    expect(result.macroChange).toMatchObject({
      index: 0,
      clock: "datetime",
      onlyClock: true,
      source: { sourceId: "memory" },
      duplicate: { sourceId: "environment" },
    });
    expect(trajectorySummary(a, b)).toBe(result.macroChange!.summary);
    const mixed = await clockSnapshot("09:51:19", diary + "新增内容", true);
    expect(compareRequestSnapshots(a, mixed).macroChange).toMatchObject({
      onlyClock: false,
      otherTextChanged: true,
    });
    delete a.sources[0].withoutClockHash;
    expect(compareRequestSnapshots(a, b).macroChange).toMatchObject({
      onlyClock: false,
      otherTextChanged: false,
    });
  });
  it("does not attribute a new tool record to a later clock or mask a timestamp also found in a diary", async () => {
    const a = await clockSnapshot("09:51:07", "记录 09:51:07");
    const b = await clockSnapshot("09:51:19", "记录 09:51:19", true);
    expect(compareRequestSnapshots(a, b).macroChange).toMatchObject({
      onlyClock: false,
      otherTextChanged: false,
    });
    const unchanged = await clockSnapshot("09:51:07", "记录 09:51:07", true);
    unchanged.messages[2] = b.messages[2];
    unchanged.sources[2] = b.sources[2];
    expect(compareRequestSnapshots(a, unchanged)).toMatchObject({
      firstDiffIndex: 1,
      macroChange: undefined,
    });
  });
  it("distinguishes a stable diary moving out of trailing instructions from pure append", async () => {
    const a = await clockSnapshot("09:51:07", "日记");
    const b = structuredClone(a);
    const memory = a.messages.shift()!;
    a.topLevelSystem = { ...memory, afterInput: true };
    a.messages = [];
    b.inputHash = "moved";
    const result = compareRequestSnapshots(a, b);
    expect(result).toMatchObject({
      kind: "changed",
      turnInstructionsChanged: true,
      movedInstructions: [{ index: 0, source: { sourceId: "memory" } }],
    });
    b.sources[0].contentHash = "different";
    expect(compareRequestSnapshots(a, b).movedInstructions).toEqual([]);
  });
  it("hashes semantic object key order consistently and keeps ordered protocol fields", async () => {
    expect(await snapshotHash({ b: 2, a: 1 })).toBe(
      await snapshotHash({ a: 1, b: 2 })
    );
    const body = {
      model: "m",
      messages: [
        {
          role: "assistant",
          content: "same",
          reasoning_content: "old",
          tool_calls: [
            { id: "one", function: { name: "lookup", arguments: "{}" } },
          ],
        },
      ],
    };
    const before = await projectSnapshot(wire(body));
    for (const message of [
      { ...body.messages[0], reasoning_content: "new" },
      {
        ...body.messages[0],
        tool_calls: [
          { id: "two", function: { name: "lookup", arguments: "{}" } },
        ],
      },
    ]) {
      const after = await projectSnapshot(
        wire({ ...body, messages: [message] })
      );
      expect(after.inputHash).not.toBe(before.inputHash);
      expect(after.messages[0].wireHash).not.toBe(before.messages[0].wireHash);
    }
  });
  it("hashes media changes and keeps text previews without retaining binary data", async () => {
    const make = (url: string) =>
      wire({
        messages: [
          {
            role: "user",
            content: [
              { type: "image_url", image_url: { url } },
              { type: "text", text: "private text" },
            ],
          },
        ],
      });
    const before = await projectSnapshot(make("data:image/png;base64,AAAA"));
    const after = await projectSnapshot(make("data:image/png;base64,BBBB"));
    expect(after.inputHash).not.toBe(before.inputHash);
    expect(before.messages[0].parts[1]).toMatchObject({
      textState: "full",
      textPreview: "private text",
      charLength: 12,
    });
    expect(JSON.stringify(before)).not.toContain("AAAA");
  });
  it("preserves message text verbatim and keeps long previews bounded", async () => {
    const text =
      "abc@example.com +1 (202) 555-0142 C:\\Users\\Owner\\notes.txt https://EXAMPLE.com";
    const protocolLikeText =
      "Bearer test.secret https://name:password@example.com?api_key=private&keep=yes data:image/png;base64,YWJj";
    const projected = await projectSnapshot(
      wire({
        messages: [
          { role: "user", content: text },
          { role: "assistant", content: protocolLikeText },
        ],
      })
    );
    expect(projected.messages[0].parts[0]).toMatchObject({
      textState: "full",
      textPreview: text,
    });
    expect(projected.messages[1].parts[0]).toMatchObject({
      textState: "full",
      textPreview: protocolLikeText,
    });
    const long = await projectSnapshot(
      wire({ messages: [{ role: "user", content: "汉".repeat(40000) }] })
    );
    expect(long.messages[0].parts[0].textState).toBe("truncated");
    expect(
      new TextEncoder().encode(long.messages[0].parts[0].textPreview).length
    ).toBeLessThanOrEqual(16 * 1024);
  });
  it("redacts nested tool credentials and binary replay fields before saving readable protocol previews", async () => {
    const projected = await projectSnapshot(
      wire({
        messages: [
          {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call",
                function: {
                  name: "lookup",
                  arguments: JSON.stringify({
                    api_key: "private-value",
                    image: { data: "binary-value" },
                    query: "normal",
                  }),
                },
              },
            ],
          },
        ],
      })
    );
    const preview = projected.messages[0].parts.find(
      (part) => part.kind === "tool_use"
    )?.textPreview;
    expect(preview).toContain("normal");
    expect(preview).toContain("[凭据]");
    expect(preview).not.toContain("private-value");
    expect(preview).not.toContain("binary-value");
  });
  it("preserves recursive merged and Recall sources plus macro occurrence identities", async () => {
    const frozen = freezeSnapshotSources(
      [
        {
          role: "user",
          content: "joined",
          sourceType: "merged",
          _mergedSources: [
            {
              role: "user",
              content: "preset",
              sourceId: "preset",
              sourceType: "agent_preset",
            },
            {
              role: "user",
              content: "history",
              sourceId: "user",
              sourceType: "session_history",
              _snapshotFragments: [
                {
                  sourceType: "recall",
                  sourceId: "recall:auto",
                  collection: "collection",
                  placeholder: "【recall::collection=collection】",
                  content: "retrieved",
                },
              ],
            },
          ],
        },
      ],
      new Map([
        [
          "preset",
          [
            { name: "time", args: ["secret"], output: "one" },
            { name: "time", args: [], output: "two" },
          ],
        ],
      ])
    );
    const sources = await frozen.sources;
    expect(sources[0].parentSourceKeys).toHaveLength(2);
    expect(
      sources.find((source) => source.sourceType === "recall")?.contentHash
    ).toHaveLength(64);
    const recallSource = sources.find(
      (source) => source.sourceId === "recall:auto"
    )!;
    expect(
      recallSource.parentSourceKeys?.map(
        (key) => sources.find((source) => source.sourceKey === key)?.sourceType
      )
    ).toEqual(["recall", "recall_placeholder"]);
    expect(
      sources.find((source) => source.sourceType === "recall_placeholder")
        ?.contentHash
    ).toHaveLength(64);
    expect(sources[1].executedMacros?.map((macro) => macro.occurrence)).toEqual(
      [0, 1]
    );
    expect(sources[1].executedMacros?.[0].argsHash).toHaveLength(64);
    expect(JSON.stringify(sources)).not.toContain("secret");
  });
  it("distinguishes pure append, truncation, and an earlier instruction change", async () => {
    const body = (messages: unknown[], system = "fixed") =>
      wire({ messages, system });
    const first = [{ role: "user", content: "one" }];
    const a = snapshot("a", await projectSnapshot(body(first)));
    const b = snapshot(
      "b",
      await projectSnapshot(
        body([...first, { role: "assistant", content: "two" }])
      )
    );
    expect(compareRequestSnapshots(a, b)).toMatchObject({
      kind: "append",
      firstDiffIndex: 1,
    });
    expect(compareRequestSnapshots(b, a).kind).toBe("shorten");
    const c = snapshot(
      "c",
      await projectSnapshot(
        body([...first, { role: "assistant", content: "two" }], "changed")
      )
    );
    expect(compareRequestSnapshots(a, c)).toMatchObject({
      kind: "changed",
      systemChanged: true,
    });
  });
  it("reports a message-internal prefix with explicit preview coverage", async () => {
    const a = snapshot(
      "a",
      await projectSnapshot(
        wire({ messages: [{ role: "user", content: "prefix-old" }] })
      )
    );
    const b = snapshot(
      "b",
      await projectSnapshot(
        wire({ messages: [{ role: "user", content: "prefix-new" }] })
      )
    );
    expect(compareRequestSnapshots(a, b)).toMatchObject({
      firstDiffIndex: 0,
      partDiff: { firstPart: 0, commonCharacters: 7, prefixQuality: "exact" },
    });
    const hidden = structuredClone(b);
    delete hidden.messages[0].parts[0].textPreview;
    hidden.messages[0].parts[0].textState = "omitted";
    expect(compareRequestSnapshots(a, hidden).partDiff.prefixQuality).toBe(
      "unavailable"
    );
    expect(
      compareRequestSnapshots(
        a,
        snapshot("d", { ...b, captureQuality: "summaryOnly", messages: [] })
      ).kind
    ).toBe("summary");
  });
  it("selects completed attempts, ancestor requests and same-call retries without folding siblings", () => {
    const first = snapshot("one", {
      requestId: "earlier",
      assistantNodeIds: ["a1"],
    });
    const sibling = snapshot("sibling", {
      requestId: "sibling",
      assistantNodeIds: ["other"],
    });
    const current = snapshot("two", { startedAt: 2 });
    const retry = snapshot("retry", {
      startedAt: 3,
      attemptIndex: 2,
      status: "error",
    });
    const detail = {
      nodes: {
        user: { id: "user", parentId: "a1" },
        a1: { id: "a1", parentId: null },
      },
    } as unknown as ChatSessionDetail;
    expect(
      defaultSnapshot([first, sibling, current, retry], "assistant")?.attemptId
    ).toBe("two");
    expect(
      defaultSnapshotBaseline([first, sibling, current, retry], retry, detail)
        ?.attemptId
    ).toBe("one");
    expect(defaultSnapshot([retry], "assistant")?.attemptId).toBe("retry");
  });
  it("computes service read ratio from reported input only, retaining zero and unknown", () => {
    const usage = {
      promptTokens: 1200,
      completionTokens: 20,
      totalTokens: 1220,
      reportedUsageFields: { input_tokens: 100 },
      promptTokensDetails: { cachedTokens: 900 },
    };
    expect(usageReadRatio(usage)).toBe(0.75);
    expect(usageReadRatio({ ...usage, promptTokens: 0 })).toBeUndefined();
    expect(
      usageReadRatio({ ...usage, isLocalEstimated: true })
    ).toBeUndefined();
    expect(
      usageReadRatio({ ...usage, promptTokensDetails: {} })
    ).toBeUndefined();
    expect(
      usageReadRatio({ ...usage, promptTokensDetails: { cachedTokens: 0 } })
    ).toBe(0);
  });
});
describe("bounded serial snapshot persistence", () => {
  it("preserves concurrent completion order by actual send order and retains the latest sends", async () => {
    const io = memoryIO();
    const repository = new RequestSnapshotRepository(io);
    await Promise.all(
      Array.from({ length: SNAPSHOT_LIMITS.attempts + 2 }, (_, index) =>
        repository.save(
          snapshot(String(SNAPSHOT_LIMITS.attempts + 1 - index), {
            startedAt: SNAPSHOT_LIMITS.attempts + 1 - index,
            attemptIndex: SNAPSHOT_LIMITS.attempts + 2 - index,
          }),
          0
        )
      )
    );
    expect(
      (await repository.list("session")).map((attempt) => attempt.startedAt)
    ).toEqual(
      Array.from({ length: SNAPSHOT_LIMITS.attempts }, (_, i) => i + 2)
    );
    expect(io.write).toHaveBeenCalledTimes(SNAPSHOT_LIMITS.attempts + 2);
  });
  it("bounds final UTF-8 JSON across previews, sources and all messages", async () => {
    const io = memoryIO();
    const repository = new RequestSnapshotRepository(io);
    const huge = snapshot("huge", {
      messages: [
        {
          role: "user",
          wireHash: "wire",
          sourceKeys: [],
          parts: [
            {
              kind: "text",
              contentHash: "hash",
              sourceKeys: [],
              textState: "full",
              textPreview: "汉".repeat(SNAPSHOT_LIMITS.attemptBytes),
            },
          ],
        },
      ],
    });
    expect(boundAttempt(huge).messages[0].parts[0]).toMatchObject({
      textState: "omitted",
    });
    const large = snapshot("summary", {
      sources: Array.from({ length: 50000 }, (_, index) => ({
        sourceKey: String(index),
        occurrence: index,
        contentHash: "x".repeat(64),
        charLength: 0,
      })),
      messages: Array.from({ length: 50000 }, () => ({
        role: "user",
        wireHash: "x".repeat(64),
        sourceKeys: [],
        parts: [],
      })),
    });
    const bounded = boundAttempt(large);
    expect(bounded.captureQuality).toBe("summaryOnly");
    expect(bounded.inputHash).toBe("same");
    expect(snapshotBytes(bounded)).toBeLessThanOrEqual(
      SNAPSHOT_LIMITS.attemptBytes
    );
    const largeAttempt = (index: number) =>
      snapshot(String(index), {
        startedAt: index,
        messages: [
          {
            role: "user",
            wireHash: "wire",
            sourceKeys: [],
            parts: [
              {
                kind: "text",
                contentHash: "hash",
                sourceKeys: [],
                textPreview: "汉".repeat(1024 * 1024),
              },
            ],
          },
        ],
      });
    // Start with a valid near-full file so this regression only performs one append.
    await io.write({
      schemaVersion: 1,
      sessionId: "session",
      updatedAt: 0,
      attempts: Array.from({ length: 21 }, (_, index) => largeAttempt(index)),
    });
    await repository.save(largeAttempt(21), 0);
    expect(
      new TextEncoder().encode(io.files.get("session")!).byteLength
    ).toBeLessThanOrEqual(SNAPSHOT_LIMITS.sessionBytes);
    const retained = await repository.list("session");
    expect(retained).toHaveLength(21);
    expect(retained[0].attemptId).toBe("1");
    expect(retained[retained.length - 1]?.attemptId).toBe("21");
  });
  it("rejects late writes after clear and deletion while permitting new post-clear attempts", async () => {
    const repository = new RequestSnapshotRepository(memoryIO());
    const oldEpoch = await repository.prepare("session");
    await repository.save(snapshot(), oldEpoch);
    await repository.clear("session");
    await repository.save(snapshot("late"), oldEpoch);
    expect(await repository.list("session")).toEqual([]);
    await repository.save(snapshot("new"), repository.epoch("session"));
    expect(await repository.list("session")).toHaveLength(1);
    repository.invalidateDeleted("session");
    await repository.save(snapshot("deleted"), repository.epoch("session"));
    expect(
      (await repository.list("session")).map((attempt) => attempt.attemptId)
    ).toEqual(["new"]);
    const deletedEpoch = repository.epoch("session");
    repository.invalidateRestored("session");
    await repository.save(snapshot("late-deleted"), deletedEpoch);
    await repository.save(snapshot("restored"), repository.epoch("session"));
    expect(
      (await repository.list("session")).map((attempt) => attempt.attemptId)
    ).toEqual(["new", "restored"]);
  });
  it("allows clear to recover unreadable JSON", async () => {
    const io = memoryIO();
    io.files.set("session", "invalid json");
    const repository = new RequestSnapshotRepository(io);
    await repository.clear("session");
    expect(await repository.list("session")).toEqual([]);
  });
});
