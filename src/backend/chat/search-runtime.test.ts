// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ChatSearchRuntime } from "./search-runtime";
import { SessionRepository } from "./repository";
import { openSessionDatabase } from "./database";
import { AgentRepository } from "../agents/repository";
import { RepositoryAccessScope } from "../repository-archive/access";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
  type ChatAgent,
} from "../../shared/agents/types";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type {
  ChatSearchEvent,
  ChatSearchCommand,
  ChatSearchOutcome,
} from "../../shared/runtime/chat-search";
let root: string,
  agents: AgentRepository,
  sessions: SessionRepository,
  service: ChatSearchRuntime,
  access: RepositoryAccessScope,
  events: ChatSearchEvent[];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-chat-search-"));
  agents = new AgentRepository(root);
  sessions = new SessionRepository(root);
  access = new RepositoryAccessScope();
  events = [];
  service = new ChatSearchRuntime(
    { agents, sessions, withRepositoryAccess: (action) => access.run(action) },
    (event) => events.push(event)
  );
});
afterEach(async () => {
  await service.shutdown();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await sessions.close();
  await fs.rm(root, { recursive: true, force: true });
});
const agent = (id = "helper", name = "Needle"): ChatAgent => ({
  id,
  name,
  displayName: "needle 助手",
  description: "needle 描述",
  profileId: "p",
  modelId: "m",
  createdAt: "2026-11-11",
  parameters: {},
  greetings: [],
  presetMessages: [
    {
      id: "p1",
      name: "needle 预设",
      content: textMessageParts("needle"),
      role: "system",
      parentId: null,
      childrenIds: [],
      status: "complete",
    },
    {
      id: "p2",
      content: textMessageParts("needle 正文"),
      role: "user",
      parentId: null,
      childrenIds: [],
      status: "complete",
    },
  ],
  toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
  extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
});
const session = (id = "conversation", content = "needle"): SessionDocument => ({
  id,
  name: id,
  createdAt: "2026-11-11",
  updatedAt: "2026-11-11",
  messageCount: 1,
  rootNodeId: "root",
  activeLeafId: "assistant",
  history: [],
  historyIndex: -1,
  nodes: {
    root: {
      id: "root",
      content: textMessageParts(content),
      role: "user",
      parentId: null,
      childrenIds: ["assistant"],
      status: "complete",
    },
    assistant: {
      id: "assistant",
      content: [{ id: "thought", type: "reasoning", text: "推理 needle" }],
      role: "assistant",
      parentId: "root",
      childrenIds: [],
      status: "complete",
    },
  },
});
const saveAgent = (value: ChatAgent) =>
  agents.save({
    agent: value,
    operationId: crypto.randomUUID(),
    expectedRevision: value.repositoryRevision ?? null,
  });
const saveSession = (value: SessionDocument) =>
  sessions.save({
    session: value,
    operationId: crypto.randomUUID(),
    expectedRevision: null,
  });
const search = (params: Partial<ChatSearchCommand> = {}) =>
  service.call("chat.search", {
    requestId: crypto.randomUUID(),
    query: "needle",
    ...params,
  }) as Promise<ChatSearchOutcome>;
// Protect saved-state search, portable match offsets and independent read scopes across hosts.
it("streams supported saved fields with paths, dates, scope and a reconcilable final snapshot", async () => {
  await saveAgent(agent());
  await saveSession(session());
  const outcome = await search();
  expect(outcome.results.map((r) => r.kind)).toEqual(["agent", "session"]);
  expect(outcome.results[0]).toMatchObject({
    title: "needle 助手",
    updatedAt: "2026-11-11",
    path: "agent-manager/agents/helper/agent.json",
  });
  expect(outcome.results[0].matches.map((m) => m.field)).toEqual([
    "name",
    "displayName",
    "description",
    "presetMessageName",
    "presetMessage",
  ]);
  expect(outcome.results[1]).toMatchObject({
    path: "llm-chat/sessions/conversation.json",
    matches: [
      { field: "content", role: "user" },
      { field: "reasoningContent", role: "assistant" },
    ],
  });
  expect(
    events.flatMap((e) =>
      e.payload.type === "resultBatch" ? e.payload.data : []
    )
  ).toEqual(outcome.results);
  expect(events[events.length - 2]?.payload).toEqual({
    type: "progress",
    data: { filesScanned: 2, filesMatched: 2 },
  });
  expect(events[events.length - 1]?.payload.type).toBe("done");
  expect((await search({ scope: "session" })).results.map((r) => r.id)).toEqual(
    ["conversation"]
  );
  expect((await search({ scope: "agent" })).results.map((r) => r.id)).toEqual([
    "helper",
  ]);
});
it("searches literal phrases and case-insensitive AND/OR within the same field", async () => {
  await saveSession(session("phrase", "Red blue a+b? [x]"));
  await saveSession(session("split", "red"));
  expect(
    (await search({ query: "red blue" })).results.map((r) => r.id)
  ).toEqual(["phrase"]);
  expect(
    (await search({ query: "blue RED", matchMode: "and" })).results.map(
      (r) => r.id
    )
  ).toEqual(["phrase"]);
  expect(
    new Set(
      (await search({ query: "BLUE red", matchMode: "or" })).results.map(
        (r) => r.id
      )
    )
  ).toEqual(new Set(["phrase", "split"]));
  expect(
    (await search({ query: "a+b? [x]" })).results.map((r) => r.id)
  ).toEqual(["phrase"]);
  expect((await search({ query: "a.*b" })).results).toEqual([]);
});
it("highlights decoded JSON, Chinese, emoji and combining characters using UTF-16 offsets", async () => {
  await saveSession(
    session("unicode", '前缀😀 e\u0301 "quoted"\n中文😀 needle')
  );
  for (const query of ['"quoted"', "中文😀", "e\u0301"]) {
    const match = (await search({ query })).results[0].matches[0];
    expect(
      match.match_offsets.map(([start, end]) =>
        match.context.substring(start, end)
      )
    ).toEqual([query]);
    expect(match.context).toContain('"quoted" 中文😀');
  }
});
it("narrows warm candidates while preserving short Chinese, OR and Unicode case folds", async () => {
  await saveSession(session("hit", "needle 中文短词 ſun KELVIN"));
  const other = session("other", "unrelated sentence");
  other.nodes.assistant.content = [];
  await saveSession(other);
  await search({ query: "warmup" });
  expect((await search({ query: "needle" })).filesScanned).toBe(1);
  for (const [query, matchMode] of [
    ["中文", "exact"],
    ["中文短", "exact"],
    ["sun", "exact"],
    ["kelvin", "exact"],
    ["missing 中文", "or"],
    ["needle 中文", "and"],
  ] as const)
    expect(
      (await search({ query, matchMode })).results.map((r) => r.id)
    ).toEqual(["hit"]);
  const saved = (await sessions.get("other"))!;
  await sessions.updateIndex({
    id: "other",
    expectedRevision: saved.index.repositoryRevision!,
    operationId: "rename-search",
    index: { ...saved.index, name: "new needle title" },
  });
  expect(new Set((await search()).results.map((r) => r.id))).toEqual(
    new Set(["hit", "other"])
  );
  expect((await search({ query: "sentence" })).results[0].title).toBe(
    "new needle title"
  );
});

it("reads authoritative records instead of external projections and honors repository tombstones", async () => {
  const a = await saveAgent(agent()),
    s = await saveSession(session());
  await fs.writeFile(
    path.join(root, "agent-manager/agents/helper/agent.json"),
    '{"id":"helper","name":"external-only"}'
  );
  await fs.mkdir(path.join(root, "llm-chat/sessions"), { recursive: true });
  await fs.writeFile(
    path.join(root, "llm-chat/sessions/conversation.json"),
    '{"id":"conversation","name":"external-only"}'
  );
  expect((await search({ query: "external-only" })).results).toEqual([]);
  expect((await search()).results).toHaveLength(2);
  await agents.delete({
    id: a.id,
    expectedRevision: a.revision,
    operationId: crypto.randomUUID(),
  });
  await sessions.delete({
    id: s.id,
    expectedRevision: s.revision,
    operationId: crypto.randomUUID(),
  });
  expect((await search()).results).toEqual([]);
});
// Protect saved-field semantics when the derived index is warm, invalidated or rebuilt.
it("refreshes saved search fields after edits and reuses them after restart without searching undo snapshots", async () => {
  const value = session("indexed", "旧正文😀");
  const historical = structuredClone(value.nodes);
  historical.root.content = textMessageParts("仅撤销历史");
  value.history = [
    {
      isSnapshot: true,
      actionTag: "INITIAL_STATE",
      timestamp: 1,
      context: {},
      snapshot: historical,
    },
  ];
  value.historyIndex = 0;
  const first = await saveSession(value);
  expect((await search({ query: "仅撤销历史" })).results).toEqual([]);
  expect((await search({ query: "旧正文😀" })).results).toHaveLength(1);
  value.name = "新名称";
  value.nodes.root.content = textMessageParts('前缀😀 "新正文"\n中文');
  value.nodes.assistant.content = [
    { id: "thought", type: "reasoning", text: "新推理😀" },
  ];
  await sessions.save({
    session: value,
    expectedRevision: first.revision,
    operationId: crypto.randomUUID(),
  });
  expect((await search({ query: "旧正文😀" })).results).toEqual([]);
  const expected = await search({ query: "新正文" });
  expect(expected.results[0]).toMatchObject({
    title: "新名称",
    matches: [{ field: "content", role: "user" }],
  });
  const match = expected.results[0].matches[0];
  expect(
    match.match_offsets.map(([a, b]) => match.context.slice(a, b))
  ).toEqual(["新正文"]);
  expect(
    (await search({ query: "新推理😀" })).results[0].matches[0].field
  ).toBe("reasoningContent");
  await service.shutdown();
  await sessions.close();
  sessions = new SessionRepository(root);
  service = new ChatSearchRuntime({
    agents,
    sessions,
    withRepositoryAccess: (action) => access.run(action),
  });
  expect((await search({ query: "新正文" })).results).toEqual(expected.results);
});

it("rebuilds search fields through archive merge and replacement while discarding removed sessions", async () => {
  const value = session("archived", "备份正文😀");
  const first = await saveSession(value);
  expect((await search({ query: "备份正文😀" })).results).toHaveLength(1);
  const filename = await sessions.exportRepository();
  const relative = "llm-chat/session-transfer/search-restore.sqlite";
  await fs.copyFile(filename, path.join(root, relative));
  value.nodes.root.content = textMessageParts("当前正文😀");
  await sessions.save({
    session: value,
    expectedRevision: first.revision,
    operationId: crypto.randomUUID(),
  });
  await saveSession(session("local", "本地独有"));
  expect((await search({ query: "当前正文😀" })).results).toHaveLength(1);
  expect((await search({ query: "本地独有" })).results).toHaveLength(1);
  await sessions.importRepository({
    relative,
    merge: true,
    operationId: "search-merge",
  });
  expect((await search({ query: "备份正文😀" })).results).toEqual([]);
  expect((await search({ query: "当前正文😀" })).results).toHaveLength(1);
  await sessions.importRepository({
    relative,
    merge: false,
    operationId: "search-replace",
  });
  expect((await search({ query: "备份正文😀" })).results).toHaveLength(1);
  expect((await search({ query: "当前正文😀" })).results).toEqual([]);
  expect((await search({ query: "本地独有" })).results).toEqual([]);
});

it("keeps search available when an optional projection cannot be saved and rebuilds damaged rows", async () => {
  const first = await saveSession(session());
  const db = await openSessionDatabase(
    path.join(root, "llm-chat/session-repository.sqlite")
  );
  try {
    db.exec(
      "CREATE TRIGGER refuse_search_projection BEFORE INSERT ON session_search_documents BEGIN SELECT RAISE(ABORT, 'search projection unavailable'); END;"
    );
    const original = await sessions.get(first.id);
    expect((await search()).results).toHaveLength(1);
    expect(await sessions.get(first.id)).toEqual(original);
    db.exec("DROP TRIGGER refuse_search_projection;");
    const value = session();
    value.nodes.root.content = textMessageParts("更新正文");
    value.nodes.assistant.content = [
      { id: "thought", type: "reasoning", text: "更新推理" },
    ];
    await sessions.save({
      session: value,
      expectedRevision: first.revision,
      operationId: crypto.randomUUID(),
    });
    expect((await search()).results).toEqual([]);
    expect((await search({ query: "更新正文" })).results).toHaveLength(1);
    await service.shutdown();
    await sessions.close();
    sessions = new SessionRepository(root);
    service = new ChatSearchRuntime({
      agents,
      sessions,
      withRepositoryAccess: (action) => access.run(action),
    });
    const expected = await search({ query: "更新正文" });
    for (const damaged of ["{invalid", "null", "{}"]) {
      db.prepare(
        "UPDATE session_search_documents SET body_json=? WHERE id=?"
      ).run(damaged, first.id);
      expect((await search({ query: "更新正文" })).results).toEqual(
        expected.results
      );
    }
  } finally {
    db.close();
  }
});

it("indexes materialized preset choices and retains the selected composition", async () => {
  const value = agent();
  value.presetMessages = [
    {
      ...value.presetMessages![0],
      name: "composed",
      content: [],
      presetComposition: {
        version: 1,
        separator: "",
        parts: [
          {
            id: "part",
            kind: "choice",
            selectedOptionId: "selected",
            options: [
              { id: "selected", content: "组合检索" },
              { id: "other", content: "未选内容" },
            ],
          },
        ],
      },
    },
  ];
  await saveAgent(value);
  expect(
    (await search({ query: "组合检索" })).results[0].matches[0]
  ).toMatchObject({ field: "presetMessage", context: "组合检索" });
  expect((await search({ query: "未选内容" })).results).toEqual([]);
  expect((await agents.get(value.id))?.presetMessages?.[0].content).toEqual([]);
});
it("flushes every result at the exact cap, bounds field matches and accepts empty searches", async () => {
  for (let i = 0; i < 23; i++) {
    const value = session("s" + i);
    value.nodes.root.childrenIds = Array.from({ length: 8 }, (_, n) => "n" + n);
    delete value.nodes.assistant;
    for (const id of value.nodes.root.childrenIds)
      value.nodes[id] = {
        id,
        parentId: "root",
        childrenIds: [],
        role: "assistant",
        content: [
          ...textMessageParts("needle"),
          { id: "thought", type: "reasoning", text: "needle" },
        ],
        status: "complete",
      };
    value.activeLeafId = "n7";
    await saveSession(value);
  }
  const result = await search({ limit: 13, scope: "session" });
  expect(result.results).toHaveLength(13);
  expect(result.filesMatched).toBe(13);
  expect(
    events.flatMap((e) =>
      e.payload.type === "resultBatch" ? e.payload.data : []
    )
  ).toEqual(result.results);
  expect(result.results.every((r) => r.matches.length === 5)).toBe(true);
  expect((await search({ limit: 0 })).results).toEqual([]);
  expect((await search({ query: " " })).filesScanned).toBe(0);
});
it("cancels only the requested search and acknowledges after its repository read settles", async () => {
  await saveSession(session());
  await saveAgent(agent());
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    started = new Promise<void>((r) => (entered = r)),
    get = sessions.getSearchDocument.bind(sessions);
  vi.spyOn(sessions, "getSearchDocument").mockImplementationOnce(async (id) => {
    entered();
    await gate;
    return get(id);
  });
  const requestId = crypto.randomUUID(),
    first = search({ requestId, scope: "session" });
  await started;
  let acknowledged = false;
  const cancel = service.call("chat.cancelSearch", { requestId }).then((v) => {
    acknowledged = true;
    return v;
  });
  expect((await search({ scope: "agent" })).results).toHaveLength(1);
  expect(acknowledged).toBe(false);
  await expect(access.restore(async () => {})).rejects.toMatchObject({
    code: "REPOSITORY_REQUESTS_ACTIVE",
  });
  release();
  expect((await first).canceled).toBe(true);
  await expect(cancel).resolves.toBe(true);
  await expect(access.restore(async () => true)).resolves.toBe(true);
  await expect(
    service.call("chat.cancelSearch", { requestId: "unknown" })
  ).resolves.toBe(false);
});
it("isolates a detached progress consumer and rejects searches after shutdown", async () => {
  await saveAgent(agent());
  const detached = new ChatSearchRuntime(
    { agents, sessions, withRepositoryAccess: (action) => access.run(action) },
    () => {
      throw Error("detached view");
    }
  );
  expect(
    (
      (await detached.call("chat.search", {
        requestId: "observer",
        query: "needle",
      })) as ChatSearchOutcome
    ).results
  ).toHaveLength(1);
  await detached.shutdown();
  await service.shutdown();
  expect(() => search()).toThrow("搜索服务正在退出");
});
it.each([
  { requestId: "../bad", query: "needle" },
  { requestId: "a", query: "x".repeat(4097) },
  { requestId: "a", query: "x", scope: "disk" },
  { requestId: "a", query: "x", limit: -1 },
  { requestId: "a", query: "x", limit: 10001 },
  { requestId: "a", query: "x", path: "outside" },
])("rejects invalid public requests: %j", (input) => {
  expect(() => service.call("chat.search", input)).toThrow("搜索参数无效");
});

it("bounds concurrent scopes, rejects duplicate active identities and drains held reads on shutdown", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  vi.spyOn(agents, "list").mockImplementation(async () => {
    await gate;
    return { agents: [], indexedCount: 0, issues: [] };
  });
  const pending = Array.from({ length: 8 }, (_, i) =>
    search({ requestId: "held-" + i, scope: "agent" })
  );
  expect(() => search({ requestId: "held-0" })).toThrow("该搜索仍在处理中");
  expect(() => search()).toThrow("正在处理的搜索较多");
  let drained = false;
  const stop = service.shutdown().then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  release();
  expect((await Promise.all(pending)).every((result) => result.canceled)).toBe(
    true
  );
  await stop;
});
it("returns a timeout error after a slow accepted read settles", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  vi.spyOn(agents, "list").mockImplementation(async () => {
    await gate;
    return { agents: [], indexedCount: 0, issues: [] };
  });
  const pending = search({ scope: "agent" });
  const failure = expect(pending).rejects.toMatchObject({
    code: "CHAT_SEARCH_TIMEOUT",
  });
  await vi.advanceTimersByTimeAsync(90000);
  release();
  await failure;
});
it("bounds the aggregate result payload and reports truncated results for refining the query", async () => {
  const query = "a".repeat(4096),
    value = agent("bounded", query);
  value.displayName = query;
  value.description = query;
  value.presetMessages = Array.from({ length: 3 }, (_, i) => ({
    ...value.presetMessages![0],
    id: "p" + i,
    name: query,
    content: textMessageParts(query),
  }));
  vi.spyOn(agents, "list").mockResolvedValue({
    agents: Array.from({ length: 1500 }, (_, i) => ({ ...value, id: "a" + i })),
    indexedCount: 1500,
    issues: [],
  });
  const outcome = await search({ query, scope: "agent", limit: 10000 });
  expect(outcome.truncated).toBe(true);
  expect(outcome.results.length).toBeGreaterThan(0);
  expect(outcome.results.length).toBeLessThan(1500);
  expect(Buffer.byteLength(JSON.stringify(outcome))).toBeLessThan(
    25 * 1024 ** 2
  );
});
