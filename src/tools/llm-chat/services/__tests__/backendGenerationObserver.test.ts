// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import type { ChatSessionDetail } from "@/shared/chat/session";
import { responseFixture } from "../../core/execution/__tests__/execution-fixture";
import {
  BackendGenerationObserver,
  generationControlNode,
  type GenerationOutput,
} from "../backendGenerationObserver";
import type {
  ChatGenerationRead,
  ChatGenerationSnapshot,
} from "@/shared/runtime/chat-generation";
const run = (
  status: ChatGenerationSnapshot["status"] = "running"
): ChatGenerationSnapshot => ({
  id: "run",
  operationId: "op",
  sessionId: "session",
  assistantNodeId: "assistant",
  acceptedSessionRevision: 2,
  acceptedAt: 1,
  revision: 2,
  status,
  binding: {
    agentId: "agent",
    agentRevision: 1,
    profileId: "profile",
    modelId: "model",
  },
  sessionRevision: 2,
  ownerId: "owner",
  sequence: 1,
  updatedAt: 1,
  nodeIds: ["assistant"],
  streamBytes: 0,
});
const projection = (text: string): GenerationOutput => ({
  nodeId: "assistant",
  parts: [
    { id: "r", type: "reasoning", text: "reason" },
    { id: "t", type: "text", text },
  ],
  activePartIds: ["t"],
});
const read = (
  status: ChatGenerationSnapshot["status"] = "running",
  extra: Partial<ChatGenerationRead> = {}
): ChatGenerationRead => ({
  snapshot: run(status),
  reconcile: true,
  projection: [projection("prefix ")],
  events: [],
  cursor: { ownerId: "owner", sequence: 1 },
  hasMore: false,
  ...extra,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}
const owners: BackendGenerationObserver[] = [];
function fixture() {
  const client = {
    list: vi.fn(async () => [run()]),
    read: vi.fn<(...args: any[]) => Promise<ChatGenerationRead>>(),
    cancel: vi.fn(async () => run("cancelled")),
  };
  const ports = {
    loaded: () => true,
    sessionNodes: () => undefined,
    needsProjection: vi.fn(() => false),
    ownership: vi.fn(),
    nativeToolPreview: vi.fn(),
    contextUsage: vi.fn(),
    preparation: vi.fn(),
    usage: vi.fn(),
    project: vi.fn(
      async (_run: ChatGenerationSnapshot, _output: GenerationOutput[]) => {}
    ),
    settled: vi.fn(),
    error: vi.fn(),
  };
  const observer = new BackendGenerationObserver(client, ports, 10);
  owners.push(observer);
  return { client, ports, observer };
}
afterEach(() => {
  for (const owner of owners.splice(0)) owner.stop();
  vi.useRealTimers();
});
it("delivers parameter progress without text events and clears it at completion", async () => {
  const { client, ports, observer } = fixture();
  const samples = ["write", "create"].map(
    (name) =>
      `{"Content":"首-${name}`.padEnd(8191, "文") +
      '🪶中\\n\\"'.padEnd(8300, "字") +
      `尾-${name}"}`
  );
  const frames = [8191, 8192, 8193, 8195, 8197, Infinity].map((end) => ({
    nodeId: "assistant",
    calls: samples.map((sample, index) => ({
      index,
      name: index ? "create" : "write",
      text: sample.slice(0, end),
      length: Math.min(end, sample.length),
    })),
  }));
  for (const [i, nativeToolPreview] of frames.entries())
    client.read.mockResolvedValueOnce(
      read("running", {
        ...(i && { reconcile: false, projection: undefined }),
        nativeToolPreview,
      })
    );
  client.read.mockResolvedValueOnce(read("completed"));
  await observer.watch("run");
  expect(ports.nativeToolPreview.mock.calls.map((call) => call[1])).toEqual([
    ...frames,
    undefined,
  ]);
});

it("projects fresh usage when a stream reports counts without changing its text revision", async () => {
  const { client, ports, observer } = fixture();
  const usage = (completionTokens: number) => [
    {
      nodeId: "assistant",
      providerUsage: {
        promptTokens: 100,
        completionTokens,
        totalTokens: 100 + completionTokens,
      },
      incomplete: true,
    },
  ];
  client.read
    .mockResolvedValueOnce(read("running", { usage: usage(2) }))
    .mockResolvedValueOnce(
      read("running", {
        reconcile: false,
        projection: undefined,
        usage: usage(5),
      })
    )
    .mockResolvedValueOnce(read("completed"));
  await observer.watch("run");
  expect(ports.usage.mock.calls.slice(0, 2).map((call) => call[1])).toEqual([
    usage(2),
    usage(5),
  ]);
});
it("replays interleaved response parts across reads while preserving the existing prefix", async () => {
  vi.useFakeTimers();
  const { client, ports, observer } = fixture();
  const prefix = { id: "base", type: "text" as const, text: "prefix " };
  const detail = {
    id: "session",
    nodes: {
      assistant: {
        id: "assistant",
        role: "assistant",
        status: "waiting",
        content: [prefix],
      },
    },
  } as unknown as ChatSessionDetail;
  let sequence = 1;
  const events: ChatGenerationRead["events"] = [];
  const handler = responseFixture({
    publishDelta: ({ nodeId, update }) => {
      events.push({ ...update, nodeId, sequence: ++sequence, at: Date.now() });
    },
  });
  client.read.mockResolvedValueOnce(
    read("running", {
      projection: [{ nodeId: "assistant", parts: [prefix], activePartIds: [] }],
    })
  );
  const publish = () =>
    client.read.mockResolvedValueOnce(
      read("running", {
        snapshot: { ...run(), sequence, revision: sequence },
        reconcile: false,
        projection: undefined,
        events: events.splice(0),
        cursor: { ownerId: "owner", sequence },
      })
    );
  handler.handleStreamUpdate(detail, "assistant", "A😀");
  await vi.advanceTimersByTimeAsync(20);
  publish();
  handler.handleStreamUpdate(detail, "assistant", "!");
  handler.handleStreamUpdate(detail, "assistant", "thought", true);
  handler.handleStreamUpdate(detail, "assistant", "B");
  handler.completeStreamSegment(detail, "assistant");
  publish();
  client.read.mockResolvedValueOnce(
    read("completed", {
      snapshot: { ...run("completed"), revision: sequence + 1, sequence },
      reconcile: false,
      projection: undefined,
      cursor: { ownerId: "owner", sequence },
    })
  );
  const done = observer.watch("run");
  await vi.advanceTimersByTimeAsync(100);
  await done;
  const [first] = ports.project.mock.calls[1][1];
  expect(first.parts.map((part) => part.text)).toEqual(["prefix ", "A😀"]);
  expect(first.activePartIds).toEqual([first.parts[1].id]);
  const [last] = ports.project.mock.calls[2][1];
  expect(last.parts.map(({ type, text }) => [type, text])).toEqual([
    ["text", "prefix "],
    ["text", "A😀!"],
    ["reasoning", "thought"],
    ["text", "B"],
  ]);
  expect(last.activePartIds).toEqual([]);
  expect(ports.error).not.toHaveBeenCalled();
});
it("reconciles replayed offsets and requests a new projection after a gap before accepting a terminal result", async () => {
  const { client, ports, observer } = fixture();
  client.read
    .mockResolvedValueOnce(read())
    .mockResolvedValueOnce(
      read("running", {
        reconcile: false,
        projection: undefined,
        events: [
          {
            sequence: 2,
            at: 1,
            type: "part-delta",
            partId: "t",
            nodeId: "assistant",
            offset: 4,
            delta: "ix next",
          },
        ],
        cursor: { ownerId: "owner", sequence: 2 },
        hasMore: true,
      })
    )
    .mockResolvedValueOnce(
      read("running", {
        reconcile: false,
        projection: undefined,
        events: [
          {
            sequence: 3,
            at: 1,
            type: "part-delta",
            partId: "t",
            nodeId: "assistant",
            offset: 40,
            delta: "gap",
          },
        ],
        hasMore: true,
      })
    )
    .mockResolvedValueOnce(
      read("completed", {
        snapshot: { ...run("completed"), revision: 5 },
        projection: [projection("prefix next final")],
      })
    );
  await observer.watch("run");
  expect(ports.project.mock.calls[1][1]).toEqual([projection("prefix next")]);
  expect(client.read.mock.lastCall?.[1]).toBeUndefined();
  expect(ports.project.mock.lastCall?.[1][0].parts[1].text).toBe(
    "prefix next final"
  );
  expect(ports.settled).toHaveBeenCalledOnce();
  expect(client.cancel).not.toHaveBeenCalled();
});
it("detaches an in-flight observation without cancelling accepted work or applying its late response", async () => {
  const { client, ports, observer } = fixture(),
    response = deferred<ChatGenerationRead>();
  client.read.mockReturnValue(response.promise);
  const task = observer.watch("run"),
    stopped = expect(task).rejects.toMatchObject({ name: "AbortError" });
  observer.stop();
  response.resolve(read());
  await stopped;
  expect(ports.project).not.toHaveBeenCalled();
  expect(ports.settled).not.toHaveBeenCalled();
  expect(client.cancel).not.toHaveBeenCalled();
});
it("observes request context counts and preparation that arrive between stream checkpoints", async () => {
  vi.useFakeTimers();
  const { client, ports, observer } = fixture();
  client.read
    .mockResolvedValueOnce(
      read("running", {
        contextUsage: { input: 100, output: 0, breakdown: {} },
        preparation: "recalling",
      })
    )
    .mockResolvedValueOnce(
      read("running", {
        reconcile: false,
        contextUsage: { input: 100, output: 100, breakdown: {} },
        preparation: "assembling",
      })
    )
    .mockResolvedValueOnce(read("completed"));
  const task = observer.watch("run");
  await vi.advanceTimersByTimeAsync(20);
  await task;
  expect(
    ports.contextUsage.mock.calls.map(
      ([, usage]) => usage && usage.input + usage.output
    )
  ).toEqual([100, 200, undefined]);
  expect(ports.preparation.mock.calls.map(([, message]) => message)).toEqual([
    "recalling",
    "assembling",
    undefined,
  ]);
});
it("reconnects after a transport error using the existing task identity", async () => {
  vi.useFakeTimers();
  const { client, ports, observer } = fixture();
  client.read
    .mockRejectedValueOnce(Error("transport unavailable"))
    .mockResolvedValueOnce(read("completed"));
  const task = observer.watch("run");
  await vi.advanceTimersByTimeAsync(800);
  expect((await task).status).toBe("completed");
  expect(client.read.mock.calls.map((args) => args[0])).toEqual(["run", "run"]);
  expect(ports.error).toHaveBeenCalledOnce();
  expect(client.cancel).not.toHaveBeenCalled();
});
it("retries a terminal snapshot until its session projection can be applied", async () => {
  vi.useFakeTimers();
  const { client, ports } = fixture();
  client.read.mockResolvedValue(read("completed"));
  const project = vi
    .fn<() => Promise<void | false>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValue(undefined);
  const observer = new BackendGenerationObserver(
    client,
    { ...ports, project },
    10
  );
  owners.push(observer);
  const task = observer.watch("run");
  await vi.advanceTimersByTimeAsync(0);
  expect(ports.settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10);
  expect((await task).status).toBe("completed");
  expect(project).toHaveBeenCalledTimes(2);
  expect(ports.settled).toHaveBeenCalledOnce();
});
it("shares observers across rediscovery and keeps cancellation separate from observed settlement", async () => {
  const { client, ports, observer } = fixture(),
    response = deferred<ChatGenerationRead>();
  client.read.mockReturnValue(response.promise);
  expect(await observer.attach("session")).toEqual(new Set(["assistant"]));
  await observer.scan();
  expect(client.list).toHaveBeenCalledWith("session");
  expect(client.read).toHaveBeenCalledOnce();
  await observer.cancelNode("assistant");
  expect(client.cancel).toHaveBeenCalledWith("run");
  expect(ports.settled).not.toHaveBeenCalled();
  response.resolve(read("cancelled"));
  await observer.watch("run");
  expect(ports.settled).toHaveBeenCalledWith(
    expect.objectContaining({ status: "cancelled" })
  );
});

it("moves stop from an executing Knowledge tool to the reply, and removes it after settlement", () => {
  const task = {
    ...run(),
    nodeIds: ["knowledge", "assistant"],
    preparationNodeIds: ["knowledge"],
  };
  const knowledge = {
    id: "knowledge",
    parentId: "question",
    childrenIds: ["assistant"],
    role: "tool" as const,
    status: "generating" as const,
    content: [],
  };
  expect(generationControlNode(task, { knowledge })).toBe("knowledge");
  expect(
    generationControlNode(task, {
      knowledge: { ...knowledge, status: "complete" },
    })
  ).toBe("assistant");
  expect(
    generationControlNode({ ...task, status: "completed" })
  ).toBeUndefined();
  expect(
    generationControlNode({ ...task, status: "queued", awaitingStart: true })
  ).toBeUndefined();
});

it("cancels preparation through the accepted input before the reply is published", async () => {
  const { client, ports, observer } = fixture();
  const task = {
    ...run(),
    nodeIds: [],
    deferredAssistant: true,
    preparationSourceId: "question",
    branchAnchorId: "assistant",
  };
  const pending = deferred<ChatGenerationRead>();
  client.list.mockResolvedValue([task]);
  client.read.mockReturnValue(pending.promise);
  await observer.attach("session");
  expect(generationControlNode(task)).toBe("question");
  expect(observer.ownsNode("question")).toBe(true);
  await observer.cancelNode("question");
  expect(client.cancel).toHaveBeenCalledExactlyOnceWith(task.id);
  expect(ports.settled).not.toHaveBeenCalled();
  observer.stop();
  pending.resolve({
    ...read("cancelled"),
    snapshot: { ...task, status: "cancelled" },
  });
});

it("keeps durable ownership and refreshes an older waiting node when its run has just finished", async () => {
  const { client, ports, observer } = fixture(),
    response = deferred<ChatGenerationRead>();
  ports.needsProjection.mockReturnValue(true);
  client.read.mockReturnValue(response.promise);
  client.list.mockResolvedValueOnce([run("completed")]);
  expect(await observer.attach("session")).toEqual(new Set(["assistant"]));
  expect(observer.ownsNode("assistant")).toBe(true);
  const watched = observer.watch("run");
  response.resolve(read("completed"));
  await watched;
  expect(ports.project).toHaveBeenCalledWith(
    expect.objectContaining({ status: "completed" }),
    expect.any(Array),
    expect.any(AbortSignal)
  );
  expect(ports.settled).toHaveBeenCalledOnce();
});

it("ignores a completed loop segment on stop and keeps the parallel branch running", async () => {
  const { client, observer } = fixture();
  const loop = { ...run(), nodeIds: ["assistant", "tool", "follow-up"] };
  const sibling = { ...run(), id: "sibling-run", nodeIds: ["sibling"] };
  client.list.mockResolvedValue([loop, sibling]);
  const pending = deferred<ChatGenerationRead>();
  client.read.mockReturnValue(pending.promise);
  await observer.attach("session");
  expect(observer.ownsNode("tool")).toBe(true);
  await observer.cancelNode("tool");
  expect(client.cancel).not.toHaveBeenCalled();
  await observer.cancelNode("follow-up");
  expect(client.cancel).toHaveBeenCalledExactlyOnceWith(loop.id);
  observer.stop();
  pending.resolve(read("completed"));
});

it("coalesces burst hints at the read cadence and retains a hint received during an in-flight read", async () => {
  vi.useFakeTimers();
  const { client, ports } = fixture();
  let hint!: (ids: string[]) => void;
  const stop = vi.fn();
  const observer = new BackendGenerationObserver(client, {
    ...ports,
    subscribeChanges: async (cb) => {
      hint = cb;
      return stop;
    },
  });
  owners.push(observer);
  const pending = deferred<ChatGenerationRead>();
  client.read
    .mockResolvedValueOnce(read())
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(read("completed"));
  observer.start();
  const done = observer.watch("run");
  await vi.advanceTimersByTimeAsync(0);
  expect(ports.project).toHaveBeenCalledTimes(1);
  hint(["run"]);
  await vi.advanceTimersByTimeAsync(0);
  hint(["run"]);
  await vi.advanceTimersByTimeAsync(47);
  expect(client.read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(client.read).toHaveBeenCalledTimes(2);
  hint(["run"]);
  pending.resolve(
    read("running", { reconcile: false, events: [], projection: undefined })
  );
  await vi.advanceTimersByTimeAsync(48);
  expect((await done).status).toBe("completed");
  expect(ports.project).toHaveBeenCalledTimes(2);
  observer.stop();
  expect(stop).toHaveBeenCalledOnce();
});
