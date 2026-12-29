// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  appendFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  CodexDesktop,
  parseCodexEvent,
  type CodexEvent,
} from "./codex-desktop";
import { ExternalAgentRuntime, observeExternalTask } from "./external-runtime";
import { createSubAgentTool } from "./tool";
import type { SubAgentRuntime } from "./runtime";
import { ClaudeCode } from "./claude-code";
import { AcpAgent } from "./acp";
import * as processRunner from "../../background-runtime/host/process-runner";
import { openDatabase } from "../sqlite";
import { DEFAULT_EXTERNAL_APPROVAL_SETTINGS } from "../../shared/runtime/external-agents";
import type { BackendServices } from "../services";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import type {
  ExternalAgentLink,
  ExternalAgentRpc,
} from "../../shared/runtime/external-agents";

const taskId = "4ca20b10-7064-44e0-9af5-f1af367322b9";
const message = "检查 README";
const at = "2026-12-19T00:00:00.000Z";
const input = `${message}\n\n[AIO Hub delivery ${taskId}]`;
const task = (): Parameters<typeof observeExternalTask>[0] => ({
  linkId: "selected-link",
  operationId: "operation",
  requestHash: "request",
  position: 20,
  source: {
    sourceSessionId: "source",
    dispatchNodeId: "dispatch",
    agentId: "agent",
  },
  receipt: {
    taskId,
    message,
    origin: "chat",
    createdAt: at,
    status: "queued",
    needsNativeOpen: true,
  },
});
let position = 20;
const event = (
  turnId: string,
  kind: CodexEvent["kind"],
  text = "",
  outcome?: string
): CodexEvent => ({
  position: ++position,
  at,
  turnId,
  kind,
  text,
  outcome,
});

it("accepts a pending answer only for its live Antigravity turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "aio-agy-question-"));
  const agy = new AcpAgent("antigravity");
  vi.spyOn(agy, "executable").mockResolvedValue("agy");
  vi.spyOn(agy, "prompt").mockImplementation(async (input) => {
    input.onReady();
    const answers = await input.ask(
      {
        title: "Choose a color",
        fields: [
          {
            id: "color",
            label: "Color",
            required: true,
            multiple: false,
            options: [{ value: "blue", label: "Blue" }],
          },
        ],
      },
      input.signal
    );
    input.signal.throwIfAborted();
    return answers?.color === "blue" ? "Color received" : "Question skipped";
  });
  const owner = new ExternalAgentRuntime(
    root,
    {} as BackendServices,
    undefined,
    undefined,
    undefined,
    agy
  );
  owner.start();
  const call = <K extends keyof ExternalAgentRpc>(
    method: K,
    params: ExternalAgentRpc[K]["params"]
  ) => owner.call(method, params) as Promise<ExternalAgentRpc[K]["result"]>;
  try {
    const newLink = () =>
      call("externalAgents.link", {
        project: root,
        runtime: "agy-acp",
        executor: "Antigravity",
      });
    const link = await newLink();
    const neighbor = await newLink();
    const send = () =>
      call("externalAgents.send", {
        linkId: link.id,
        operationId: crypto.randomUUID(),
        message: "Ask about the color",
      });
    const read = () => call("externalAgents.read", { linkId: link.id });
    const demand = async () =>
      vi.waitFor(async () => {
        const page = await read();
        expect(page.questions).toHaveLength(1);
        return page.questions![0];
      });
    const receipt = await send();
    const question = await demand();
    expect(
      await call("externalAgents.statuses", { taskIds: [receipt.taskId] })
    ).toMatchObject({ [receipt.taskId]: "awaiting_input" });
    const answer = (linkId: string, color: string) =>
      call("externalAgents.answer", {
        linkId,
        questionId: question.id,
        answers: { color },
      });
    await expect(answer(neighbor.id, "blue")).rejects.toThrow("属于其他会话");
    await expect(answer(link.id, "green")).rejects.toThrow("按问题要求");
    await answer(link.id, "blue");
    await expect(answer(link.id, "blue")).rejects.toThrow("问题已结束");
    await vi.waitFor(async () =>
      expect((await read()).events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "assistant",
            text: "Color received",
          }),
        ])
      )
    );
    const stopped = await send();
    const pending = await demand();
    await call("externalAgents.stop", {
      linkId: link.id,
      taskId: stopped.taskId,
    });
    expect((await read()).questions).toEqual([]);
    await expect(
      call("externalAgents.answer", {
        linkId: link.id,
        questionId: pending.id,
        answers: { color: "blue" },
      })
    ).rejects.toThrow("问题已结束");
  } finally {
    await owner.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it("links saved Antigravity sessions only within their own project", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "aio-agy-link-")));
  const project = join(root, "project");
  const other = join(root, "project-other");
  await Promise.all([mkdir(project), mkdir(other)]);
  const id = crypto.randomUUID();
  const foreignId = crypto.randomUUID();
  const agy = new AcpAgent("antigravity");
  vi.spyOn(agy, "executable").mockResolvedValue("agy");
  const transport = vi.spyOn(processRunner, "runCapturedProcess");
  transport.mockImplementation(async (_executable, _args, options) => {
    const stdin = new Writable({
      write(bytes, _encoding, complete) {
        const request = JSON.parse(bytes.toString());
        const result =
          request.method === "initialize"
            ? {
                protocolVersion: 1,
                agentCapabilities: { sessionCapabilities: { list: {} } },
              }
            : request.params.cursor
              ? {
                  sessions: [
                    {
                      sessionId: id,
                      cwd: project,
                      title: "同名会话",
                      updatedAt: at,
                    },
                  ],
                }
              : {
                  sessions: [
                    {
                      sessionId: foreignId,
                      cwd: other,
                      title: "同名会话",
                      updatedAt: at,
                    },
                  ],
                  nextCursor: "older",
                };
        options.onStdoutChunk?.(
          Buffer.from(
            JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n"
          )
        );
        complete();
      },
    });
    return new Promise((resolve, reject) => {
      stdin.once("finish", () =>
        resolve({ exitCode: 0, stdout: "", stderr: "" })
      );
      stdin.once("error", reject);
      options.onStdin?.(stdin);
    });
  });
  const owner = new ExternalAgentRuntime(
    root,
    {} as BackendServices,
    undefined,
    undefined,
    undefined,
    agy
  );
  try {
    const find = (sessionId?: string) =>
      owner.call("externalAgents.discover", {
        project,
        ...(sessionId ? { sessionId } : {}),
        runtime: "agy-acp",
      });
    const link = (sessionId: string) =>
      owner.call("externalAgents.link", {
        project,
        sessionId,
        runtime: "agy-acp",
        executor: "Antigravity",
      }) as Promise<ExternalAgentLink>;
    expect(await find()).toEqual({
      sessions: [{ id, title: "同名会话", updatedAt: at }],
    });
    expect(await find(id)).toEqual({
      sessions: [{ id, title: "同名会话", updatedAt: at }],
    });
    expect(await find(foreignId)).toEqual({ sessions: [] });
    await expect(link(foreignId)).rejects.toThrow("找不到该 Antigravity 会话");
    const linked = await link(id);
    expect((await link(id)).id).toBe(linked.id);
    expect(
      await owner.call("externalAgents.read", { linkId: linked.id })
    ).toMatchObject({
      terminalResumeCommand: `agy --no-server --resume ${id}`,
    });
  } finally {
    await owner.shutdown();
    transport.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it("reads a Codex rollout across a long record that is still being written", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "aio-codex-log-")));
  try {
    const directory = join(home, "sessions");
    await mkdir(directory);
    const rollout = join(directory, `rollout-${taskId}.jsonl`);
    const codex = new CodexDesktop(home);
    const session = { id: taskId, rollout, title: "Codex", updatedAt: at };
    const record = (payload: Record<string, unknown>) =>
      JSON.stringify({
        type: "event_msg",
        payload: { turn_id: taskId, ...payload },
      });
    const start = record({ type: "task_started" }) + "\n";
    const large = record({
      type: "item_completed",
      item: { type: "AgentMessage", content: [{ type: "text", text: "A" }] },
      extra: "x".repeat(4 * 1024 * 1024),
    });
    await writeFile(rollout, start + large);
    const after = await codex.end(session);
    expect(after).toBe(Buffer.byteLength(start));
    expect(await codex.read(session, after)).toEqual({
      events: [],
      next: after,
    });

    await appendFile(rollout, "\n" + record({ type: "task_complete" }) + "\n");
    const reply = await codex.read(session, after);
    expect(reply.events).toMatchObject([{ kind: "assistant", text: "A" }]);
    expect((await codex.read(session, reply.next)).events).toMatchObject([
      { kind: "end" },
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("continues reading Claude messages after a record beyond the parse limit", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "aio-claude-log-")));
  try {
    const project = join(home, "project");
    const directory = join(
      home,
      "projects",
      project.replace(/[^a-zA-Z0-9]/g, "-")
    );
    await mkdir(directory, { recursive: true });
    const record = (content: string) =>
      JSON.stringify({
        sessionId: taskId,
        type: "assistant",
        message: { role: "assistant", content },
      }) + "\n";
    await writeFile(
      join(directory, `${taskId}.jsonl`),
      record("x".repeat(16 * 1024 * 1024)) + record("下一条消息")
    );
    const claude = new ClaudeCode(home);
    const skipped = await claude.read(project, taskId, 0);
    expect(
      (await claude.read(project, taskId, skipped.next)).events
    ).toMatchObject([{ kind: "assistant", text: "下一条消息" }]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

describe("Codex Desktop task settlement", () => {
  it("keeps the result in the workbench if a record in the matched turn could not be read", () => {
    const dispatched = task();
    observeExternalTask(dispatched, [
      event("turn", "start"),
      event("turn", "user", input),
    ]);
    observeExternalTask(dispatched, [], true);
    observeExternalTask(dispatched, [event("turn", "end", "", "结果")]);
    expect(dispatched.receipt.status).toBe("uncertain");
    expect(dispatched.delivery).toBeUndefined();
  });

  it.runIf(process.platform === "win32")(
    "discovers Desktop sessions with extended Windows paths and resumes observation of the same log",
    async () => {
      const home = await mkdtemp(join(tmpdir(), "aio-codex-discovery-"));
      const project = join(home, "project");
      const rollout = join(home, "sessions", `rollout-${taskId}.jsonl`);
      const indexedRollout = `\\\\?\\${rollout}`;
      try {
        const db = await openDatabase(join(home, "state_5.sqlite"));
        try {
          db.exec(`CREATE TABLE threads(id TEXT, title TEXT, name TEXT, cwd TEXT,
            rollout_path TEXT, updated_at INTEGER, archived INTEGER, originator TEXT)`);
          const insert = db.prepare(
            "INSERT INTO threads VALUES(?, 'Project', '', ?, ?, 1, 0, ?)"
          );
          insert.run(
            taskId,
            `\\\\?\\${project}`,
            indexedRollout,
            "Codex Desktop"
          );
          insert.run(crypto.randomUUID(), project, "", "CLI");
          insert.run(
            crypto.randomUUID(),
            join(home, "project-copy"),
            "",
            "Codex Desktop"
          );
        } finally {
          db.close(true);
        }
        const adapter = new CodexDesktop(home);
        expect(
          (await adapter.find(project)).map((session) => session.id)
        ).toEqual([taskId]);
        await expect(
          adapter.session(project, taskId, rollout)
        ).resolves.toMatchObject({
          id: taskId,
          rollout: indexedRollout,
        });
        await expect(
          adapter.session(project, taskId, join(home, "other.jsonl"))
        ).rejects.toMatchObject({ code: "CODEX_OBSERVATION_UNAVAILABLE" });
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    }
  );

  it("keeps the queue receipt until the explicitly matched new turn finishes", () => {
    const record = task();
    observeExternalTask(record, [
      event("old", "end", "", "旧结果"),
      event("new", "start"),
    ]);
    expect(record.receipt).toMatchObject({
      status: "queued",
      needsNativeOpen: true,
    });
    observeExternalTask(record, [
      event("new", "user", input),
      event("native", "end", "", "其他结果"),
    ]);
    expect(record.receipt).toMatchObject({ status: "running", turnId: "new" });
    expect(record.delivery).toBeUndefined();
    observeExternalTask(record, [event("new", "end", "", "本次结果")]);
    expect(record).toMatchObject({
      delivery: "pending",
      outcome: "本次结果",
      receipt: { status: "completed" },
    });
  });

  it.each([true, false])(
    "holds back a mixed turn even when the foreign input comes first (%s)",
    (foreignFirst) => {
      const record = task();
      const nativeMessage = event("shared", "user", "原生端的其他要求");
      const dispatched = event("shared", "user", input);
      observeExternalTask(record, [
        event("shared", "start"),
        ...(foreignFirst
          ? [nativeMessage, dispatched]
          : [dispatched, nativeMessage]),
        event("shared", "end", "", "混合结果"),
      ]);
      expect(record.receipt.status).toBe("uncertain");
      expect(record.delivery).toBeUndefined();
      expect(record.outcome).toBeUndefined();
    }
  );

  it("reads public text from completed items and ties it to the explicit turn", () => {
    const line = (item: object) =>
      JSON.stringify({
        timestamp: at,
        type: "event_msg",
        payload: { type: "item_completed", turn_id: "turn", item },
      });
    expect(
      parseCodexEvent(
        line({ type: "UserMessage", content: [{ type: "text", text: input }] }),
        40
      )
    ).toMatchObject({
      kind: "user",
      position: 40,
      turnId: "turn",
      text: input,
    });
    expect(
      parseCodexEvent(line({ type: "Reasoning", raw_content: "private" }), 41)
    ).toBeUndefined();
  });

  it("queues a Codex follow-up only after the selected turn is confirmed interrupted", async () => {
    const root = await mkdtemp(join(tmpdir(), "aio-codex-interrupt-"));
    const codex = new CodexDesktop(root);
    vi.spyOn(codex, "session").mockResolvedValue({
      id: taskId,
      title: "测试会话",
      updatedAt: at,
      rollout: "fixture.jsonl",
    });
    vi.spyOn(codex, "end").mockResolvedValue(20);
    const queue = vi.spyOn(codex, "queue").mockResolvedValue({
      queueItemId: crypto.randomUUID(),
      needsNativeOpen: false,
    });
    let confirmStop!: () => void;
    const confirmation = new Promise<void>((resolve) => {
      confirmStop = resolve;
    });
    const stop = vi
      .spyOn(codex, "controlTurn")
      .mockRejectedValueOnce(
        new ToolRuntimeError("EXTERNAL_TURN_CHANGED", "本轮已结束")
      )
      .mockReturnValueOnce(confirmation);
    const owner = new ExternalAgentRuntime(root, {} as BackendServices, codex);
    try {
      const link = (await owner.call("externalAgents.link", {
        project: root,
        sessionId: taskId,
        executor: "Codex",
      })) as ExternalAgentLink;
      const operation = {
        linkId: link.id,
        operationId: crypto.randomUUID(),
        message: "补充要求",
        afterStopping: crypto.randomUUID(),
      };
      const send = () => owner.call("externalAgents.send", operation);
      await expect(send()).rejects.toMatchObject({
        code: "EXTERNAL_TURN_CHANGED",
      });
      expect(queue).not.toHaveBeenCalled();
      const pending = send();
      await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
      expect(stop).toHaveBeenLastCalledWith(
        link.project,
        taskId,
        operation.afterStopping,
        { waitForInterrupt: true }
      );
      expect(queue).not.toHaveBeenCalled();
      confirmStop();
      const receipt = await pending;
      expect(receipt).toMatchObject({
        status: "queued",
        message: operation.message,
      });
      await expect(send()).resolves.toEqual(receipt);
      expect(queue).toHaveBeenCalledTimes(1);
    } finally {
      confirmStop();
      await owner.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the Codex queue receipt until an edit or withdrawal is confirmed", async () => {
    const root = await mkdtemp(join(tmpdir(), "aio-codex-queue-"));
    const codex = new CodexDesktop(root);
    const queueItemId = crypto.randomUUID();
    vi.spyOn(codex, "session").mockResolvedValue({
      id: taskId,
      title: "测试会话",
      updatedAt: at,
      rollout: "fixture.jsonl",
    });
    vi.spyOn(codex, "end").mockResolvedValue(20);
    vi.spyOn(codex, "queue").mockResolvedValue({
      queueItemId,
      needsNativeOpen: false,
    });
    let page: CodexEvent[] = [];
    let logUnavailable = true;
    vi.spyOn(codex, "read").mockImplementation(async (_session, after) => {
      if (logUnavailable)
        throw new ToolRuntimeError(
          "CODEX_OBSERVATION_UNAVAILABLE",
          "观察暂时中断"
        );
      return {
        events: page.filter((item) => item.position > after),
        next: page[page.length - 1]?.position ?? after,
      };
    });
    const changeQueue = vi
      .spyOn(codex, "changeQueue")
      .mockResolvedValueOnce()
      .mockImplementationOnce(
        async (_sessionId, _project, _queueItemId, update) => {
          page = [
            event("new", "start"),
            event("new", "user", update),
            event("new", "end", "已处理"),
          ];
          throw new ToolRuntimeError(
            "CODEX_QUEUE_CHANGE_UNCERTAIN",
            "连接已断开"
          );
        }
      )
      .mockResolvedValueOnce();
    const owner = new ExternalAgentRuntime(root, {} as BackendServices, codex);
    try {
      const link = (await owner.call("externalAgents.link", {
        project: root,
        sessionId: taskId,
        executor: "Codex",
      })) as ExternalAgentLink;
      const send = async (message: string) =>
        (await owner.call("externalAgents.send", {
          linkId: link.id,
          operationId: crypto.randomUUID(),
          message,
        })) as ExternalAgentRpc["externalAgents.send"]["result"];
      const read = async () =>
        (await owner.call("externalAgents.read", {
          linkId: link.id,
        })) as ExternalAgentRpc["externalAgents.read"]["result"];
      const first = await send("旧消息");
      owner.start();
      await vi.waitFor(
        async () =>
          expect(await read()).toMatchObject({
            receipts: [{ status: "queued", observationError: "观察暂时中断" }],
          }),
        { timeout: 3_500 }
      );
      logUnavailable = false;
      await vi.waitFor(
        async () => {
          const current = await read();
          expect(current.receipts[0]).toMatchObject({ status: "queued" });
          expect(current.receipts[0].observationError).toBeUndefined();
        },
        { timeout: 3_500 }
      );
      const update = (message: string) =>
        owner.call("externalAgents.editQueued", {
          linkId: link.id,
          taskId: first.taskId,
          message,
        });
      await expect(update("已修改")).resolves.toMatchObject({
        status: "queued",
        message: "已修改",
        queueItemId,
      });
      expect(changeQueue).toHaveBeenNthCalledWith(
        1,
        taskId,
        link.project,
        queueItemId,
        `已修改\n\n[AIO Hub delivery ${first.taskId}]`
      );
      await expect(update("回执丢失的修改")).rejects.toMatchObject({
        code: "CODEX_QUEUE_CHANGE_UNCERTAIN",
      });
      await vi.waitFor(async () =>
        expect(await read()).toMatchObject({
          receipts: [
            { status: "completed", turnId: "new", message: "回执丢失的修改" },
          ],
          events: expect.arrayContaining([
            expect.objectContaining({
              kind: "user",
              origin: "workbench",
              text: "回执丢失的修改",
            }),
          ]),
        })
      );
      const second = await send("要撤回的消息");
      const stop = (taskId: string) =>
        owner.call("externalAgents.stop", {
          linkId: link.id,
          taskId,
          queuedOnly: true,
        });
      await expect(stop(first.taskId)).rejects.toMatchObject({
        code: "EXTERNAL_STOP_UNAVAILABLE",
      });
      await expect(stop(second.taskId)).resolves.toEqual({
        status: "cancelled",
      });
      expect(changeQueue).toHaveBeenNthCalledWith(
        3,
        taskId,
        link.project,
        queueItemId,
        undefined
      );
      expect(await read()).toMatchObject({
        receipts: expect.arrayContaining([
          expect.objectContaining({
            taskId: second.taskId,
            status: "cancelled",
          }),
        ]),
      });
    } finally {
      await owner.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("replays a dispatch receipt without resending and delivers only the matched result to the source Chat", async () => {
    const root = await mkdtemp(join(tmpdir(), "aio-external-agents-"));
    const codex = new CodexDesktop(root);
    const session = {
      id: taskId,
      title: "测试会话",
      updatedAt: at,
      rollout: "fixture.jsonl",
    };
    vi.spyOn(codex, "session").mockResolvedValue(session);
    vi.spyOn(codex, "end").mockResolvedValue(20);
    const queue = vi.spyOn(codex, "queue").mockResolvedValue({
      queueItemId: "queue-receipt",
      needsNativeOpen: true,
    });
    let page: CodexEvent[] = [];
    vi.spyOn(codex, "read").mockImplementation(async (_session, after) => {
      const events = page.filter((event) => event.position > after);
      return { events, next: events[events.length - 1]?.position ?? after };
    });
    const deliverExternal = vi.fn(async () => true);
    const backend = {
      agents: { get: async () => ({ id: "agent" }) },
      sessions: {
        get: async () => ({ index: { id: "source" } }),
        generations: {
          get: async () => ({
            id: "generation",
            operationId: "generation-op",
            sessionId: "source",
            nodeIds: ["dispatch"],
          }),
        },
        subAgents: {
          ownerOfGeneration: async () => undefined,
          deliverExternal,
        },
      },
      chatSessions: { resourceRuns: () => [], reconcile: async () => {} },
      withRepositoryAccess: async (run: () => Promise<unknown>) => run(),
    } as unknown as BackendServices;
    const owner = new ExternalAgentRuntime(root, backend, codex);
    try {
      const link = (await owner.call("externalAgents.link", {
        project: root,
        sessionId: session.id,
        executor: "Codex",
      })) as ExternalAgentLink;
      const context = {
        agent: { id: "agent" },
        chatSessionId: "source",
        chatGenerationId: "generation",
        taskId: "tool-task",
        signal: new AbortController().signal,
      } as ToolCallContext;
      const args = { agentId: `codex-${link.id}`, message, mode: "background" };
      await expect(owner.ask(args, context)).rejects.toMatchObject({
        code: "EXTERNAL_DISPATCH_DENIED",
      });
      await owner.call("externalAgents.permission", {
        linkId: link.id,
        permission: { sourceSessionId: "source", agentId: "agent" },
      });
      expect(
        await owner.available({ ...context, chatSessionId: "another-chat" })
      ).toEqual([]);
      const accepted = await owner.ask(args, context);
      expect(await owner.ask(args, context)).toEqual(accepted);
      expect(queue).toHaveBeenCalledTimes(1);
      const id = JSON.parse(accepted.result).taskId as string;
      const tool = createSubAgentTool(
        () => ({ external: owner }) as SubAgentRuntime
      );
      const inspect = async (
        name: string,
        options: { activity?: number } = {}
      ) => {
        const method = tool.methods.find(
          ({ metadata }) => metadata.name === name
        )!;
        const output = await method.invoke({ taskId: id, ...options }, context);
        return JSON.parse(output as string);
      };
      expect(await inspect("get_task_status", { activity: 2 })).toEqual({
        status: expect.objectContaining({ taskId: id, status: "queued" }),
        count: 0,
        activities: [],
      });
      const sent = queue.mock.calls[0][2];
      page = [
        event("older", "end", "", "旧结果"),
        event("correct", "start"),
        event("correct", "user", sent),
      ];
      const activityEvents = Array.from({ length: 9 }, (_, index) =>
        event("correct", "tool", `步骤 ${index + 1}`)
      );
      page.push(
        ...activityEvents,
        event("correct", "end", "", "本次结果"),
        event("unrelated", "end", "", "之后的原生轮次")
      );
      owner.start();
      await vi.waitFor(() => expect(deliverExternal).toHaveBeenCalledTimes(1), {
        timeout: 4500,
        interval: 50,
      });
      expect(deliverExternal).toHaveBeenCalledWith({
        taskId: JSON.parse(accepted.result).taskId,
        sessionId: "source",
        dispatchNodeId: "dispatch",
        executor: "Codex Desktop",
        status: "completed",
        text: "Codex 下游任务已完成\n本次结果",
      });
      expect(
        await owner.call("externalAgents.read", { linkId: link.id })
      ).toMatchObject({
        receipts: [{ status: "completed", resultDelivery: "delivered" }],
      });
      const status = expect.objectContaining({
        taskId: id,
        status: "completed",
      });
      const summary = "本次结果";
      const activities = activityEvents.map(({ text }) =>
        expect.objectContaining({ kind: "tool", text })
      );
      expect(await inspect("get_task_status")).toEqual({ status, summary });
      expect(await inspect("get_task_status", { activity: 20 })).toEqual({
        status,
        summary,
        count: 8,
        activities: activities.slice(-8),
      });
      expect(await inspect("get_task_activity")).toEqual({
        taskId: id,
        state: "completed",
        summary,
        count: 5,
        activities: activities.slice(-5),
      });

      const pending = await owner.ask(args, {
        ...context,
        taskId: "cancel-op",
      });
      const pendingId = JSON.parse(pending.result).taskId;
      const pendingInput = queue.mock.calls[1][2];
      page.push(
        event("active", "start"),
        event("active", "user", pendingInput)
      );
      await vi.waitFor(
        async () => {
          expect(
            (await owner.ownedTask(pendingId, context))?.receipt.status
          ).toBe("running");
        },
        { timeout: 3_500 }
      );
      const control = vi.spyOn(codex, "controlTurn");
      await expect(
        owner.cancel(pendingId, { ...context, chatSessionId: "another-chat" })
      ).rejects.toMatchObject({ code: "EXTERNAL_TASK_ACCESS_DENIED" });
      expect(control).not.toHaveBeenCalled();
      control.mockRejectedValueOnce(
        new ToolRuntimeError("EXTERNAL_STOP_UNCONFIRMED", "未收到停止确认")
      );
      await expect(owner.cancel(pendingId, context)).rejects.toMatchObject({
        code: "EXTERNAL_STOP_UNCONFIRMED",
      });
      expect((await owner.ownedTask(pendingId, context))?.receipt.status).toBe(
        "running"
      );
      control.mockImplementationOnce(async () => {
        page.push(event("active", "cancel", "本轮已停止"));
      });
      await expect(owner.cancel(pendingId, context)).resolves.toEqual({
        taskId: pendingId,
        cancelled: true,
        state: "cancelled",
      });
      expect(control).toHaveBeenLastCalledWith(
        link.project,
        session.id,
        "active",
        { waitForInterrupt: true, expectedInput: pendingInput }
      );
      await vi.waitFor(() => expect(deliverExternal).toHaveBeenCalledTimes(2), {
        timeout: 3_500,
      });
      expect(deliverExternal).toHaveBeenLastCalledWith(
        expect.objectContaining({ taskId: pendingId, status: "cancelled" })
      );
    } finally {
      await owner.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });
});

it("edits queued work and only sends an interrupt follow-up after cancellation", async () => {
  const root = await mkdtemp(join(tmpdir(), "aio-claude-managed-"));
  const claude = new ClaudeCode(root);
  vi.spyOn(claude, "executable").mockResolvedValue("claude");
  const history = vi.spyOn(claude, "hasHistory").mockResolvedValue(false);
  const prompt = vi
    .spyOn(claude, "prompt")
    .mockImplementationOnce(({ signal, onReady, onText }) => {
      onReady();
      onText("正在回复");
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        })
      );
    })
    .mockImplementationOnce(async ({ onReady }) => {
      onReady();
      return "后续结果";
    })
    .mockImplementationOnce(({ signal, onReady }) => {
      onReady();
      return new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve("已自行完成"), {
          once: true,
        })
      );
    });
  const owner = new ExternalAgentRuntime(
    root,
    {} as BackendServices,
    undefined,
    claude
  );
  owner.start();
  try {
    const call = <K extends keyof ExternalAgentRpc>(
      method: K,
      params: ExternalAgentRpc[K]["params"]
    ) => owner.call(method, params) as Promise<ExternalAgentRpc[K]["result"]>;
    const link = await call("externalAgents.link", {
      project: root,
      executor: "Claude",
      runtime: "claude-managed",
    });
    const send = (message: string, operationId = crypto.randomUUID()) =>
      call("externalAgents.send", { linkId: link.id, message, operationId });
    const read = () => call("externalAgents.read", { linkId: link.id });
    const withdraw = (taskId: string) =>
      call("externalAgents.stop", {
        linkId: link.id,
        taskId,
        queuedOnly: true,
      });
    const interrupt = (afterStopping: string) =>
      call("externalAgents.send", {
        linkId: link.id,
        message: "中断后发这条",
        operationId: crypto.randomUUID(),
        afterStopping,
      });
    const first = await send("第一轮");
    await vi.waitFor(async () =>
      expect(await read()).toMatchObject({
        preview: { taskId: first.taskId, text: "正在回复" },
      })
    );
    const removed = await send("这条先撤回");
    const operationId = crypto.randomUUID();
    const next = await send("原稿", operationId);
    expect((await read()).receipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskId: removed.taskId, queuePosition: 1 }),
        expect.objectContaining({ taskId: next.taskId, queuePosition: 2 }),
      ])
    );
    await call("externalAgents.editQueued", {
      linkId: link.id,
      taskId: next.taskId,
      message: "编辑后的下一轮",
    });
    expect(await send("原稿", operationId)).toMatchObject({
      taskId: next.taskId,
      message: "编辑后的下一轮",
    });
    expect(await withdraw(removed.taskId)).toEqual({ status: "cancelled" });
    expect((await read()).receipts).toContainEqual(
      expect.objectContaining({ taskId: next.taskId, queuePosition: 1 })
    );
    await expect(withdraw(first.taskId)).rejects.toMatchObject({
      code: "INVALID_ARGUMENTS",
    });
    expect(prompt).toHaveBeenCalledTimes(1);
    history.mockResolvedValue(true);
    const followup = await interrupt(first.taskId);
    await vi.waitFor(
      async () => {
        expect((await read()).receipts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              taskId: first.taskId,
              status: "cancelled",
            }),
            expect.objectContaining({
              taskId: next.taskId,
              status: "completed",
            }),
            expect.objectContaining({
              taskId: followup.taskId,
              status: "running",
            }),
          ])
        );
      },
      { timeout: 4500 }
    );
    expect(prompt).toHaveBeenCalledTimes(3);
    expect(prompt.mock.calls[1][0]).toMatchObject({
      id: link.session.id,
      resume: true,
      message: "编辑后的下一轮",
    });
    expect((await read()).events).toContainEqual(
      expect.objectContaining({
        taskId: next.taskId,
        kind: "assistant",
        text: "后续结果",
      })
    );
    await expect(interrupt(followup.taskId)).rejects.toMatchObject({
      code: "EXTERNAL_STOP_UNCONFIRMED",
    });
    expect((await read()).receipts).toHaveLength(4);
    expect((await read()).receipts).toContainEqual(
      expect.objectContaining({ taskId: followup.taskId, status: "completed" })
    );
  } finally {
    await owner.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  ["claude-acp", "claude", "claude-agent-acp"],
  ["agy-acp", "antigravity", "agy"],
  ["dsh-acp", "dsh", "dsh"],
] as const)(
  "routes an escalated %s request only through the owning workbench session",
  async (runtime, provider, executable) => {
    const root = await mkdtemp(join(tmpdir(), "aio-acp-approval-"));
    const acp = new AcpAgent(provider);
    vi.spyOn(acp, "executable").mockResolvedValue(executable);
    const reviewContext = vi.fn(async () => {
      if (provider === "dsh") throw new Error("Approval model unavailable");
      return {
        action: "escalate",
        reason: "请确认是否覆盖现有文件。",
      };
    });
    const backend = {
      toolApprovalPolicy: { reviewContext },
    } as unknown as BackendServices;
    vi.spyOn(acp, "prompt").mockImplementation(
      async ({ onSession, onReady, decide, signal }) => {
        onSession("native-session");
        onReady();
        const option = await decide(
          {
            title: "Edit note.txt",
            kind: "edit",
            paths: [join(root, "note.txt")],
            completePaths: true,
            completeDetails: true,
            change: "new content",
            approve: "allow-once",
            deny: "reject-once",
          },
          signal
        );
        return option === "allow-once" ? "approved" : "declined";
      }
    );
    const owner = new ExternalAgentRuntime(
      root,
      backend,
      undefined,
      undefined,
      provider === "claude" ? acp : undefined,
      provider === "antigravity" ? acp : undefined,
      provider === "dsh" ? acp : undefined
    );
    owner.start();
    try {
      const call = <K extends keyof ExternalAgentRpc>(
        method: K,
        params: ExternalAgentRpc[K]["params"]
      ) => owner.call(method, params) as Promise<ExternalAgentRpc[K]["result"]>;
      const config = {
        ...DEFAULT_EXTERNAL_APPROVAL_SETTINGS,
        policy: "model" as const,
        autoRiskThreshold: 0.31,
      };
      await call("externalAgents.approvalPolicy", { settings: config });
      expect(await call("externalAgents.approvalPolicy", {})).toEqual(config);
      const create = () =>
        call("externalAgents.link", {
          project: root,
          executor: provider === "dsh" ? "DSH" : "ACP",
          runtime,
        });
      const [link, otherLink] = await Promise.all([create(), create()]);
      const receipt = await call("externalAgents.send", {
        linkId: link.id,
        operationId: crypto.randomUUID(),
        message: "Update note.txt",
      });
      const read = () => call("externalAgents.read", { linkId: link.id });
      const approvalId = await vi.waitFor(async () => {
        const page = await read();
        expect(page.receipts).toMatchObject([
          { taskId: receipt.taskId, status: "awaiting_approval" },
        ]);
        expect(page.approvals?.[0].taskId).toBe(receipt.taskId);
        expect(page.approvals?.[0].reviewReason).toBe(
          provider === "dsh"
            ? "审批模型暂时不可用，请人工确认。"
            : "请确认是否覆盖现有文件。"
        );
        return page.approvals![0].id;
      });
      await expect(
        call("externalAgents.decide", {
          linkId: otherLink.id,
          approvalId,
          decision: "approve",
        })
      ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
      expect(reviewContext).toHaveBeenCalledWith(
        expect.objectContaining({
          source: "external-agent",
          recentUserMessage: "Update note.txt",
        }),
        expect.objectContaining({
          forceApprovalRiskThreshold: 0.31,
          autoApproveExternalSources: false,
        }),
        receipt.taskId,
        expect.any(AbortSignal)
      );
      await call("externalAgents.decide", {
        linkId: link.id,
        approvalId,
        decision: "approve",
      });
      await vi.waitFor(async () => {
        const page = await read();
        expect(page.approvals).toEqual([]);
        expect(page.events).toContainEqual(
          expect.objectContaining({ kind: "assistant", text: "approved" })
        );
      });
    } finally {
      await owner.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  }
);

it.each([
  {
    type: "license",
    warning: "⚠ You do not have a valid license of this product. (#3501)",
    hint: "#3501",
    restoreMethod: "session/load",
    stopReason: "end_turn",
  },
  {
    type: "API key",
    warning:
      "\n⚠ agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: []\n",
    hint: "GEMINI_API_KEY",
    restoreMethod: "session/resume",
    stopReason: "end_turn",
  },
  {
    type: "token limit",
    warning: "AIO-PARTIAL-RESULT",
    hint: "token 上限",
    restoreMethod: "session/resume",
    stopReason: "max_tokens",
    partialReply: "AIO-PARTIAL-RESULT",
  },
  {
    type: "discarded Gemini retry output",
    warning:
      "⚠ agent executor error: generating and executing: A response attempt was discarded because its combined reasoning and output exceeded the output token limit\nOutput retries exhausted after 4 attempts",
    hint: "输出 token 上限",
    restoreMethod: "session/resume",
    stopReason: "end_turn",
    discardedPreview: "AIO-DISCARDED-REPLY",
  },
  {
    type: "refusal",
    warning: "AIO-REFUSAL-DETAILS",
    hint: "下游拒绝继续本轮",
    restoreMethod: "session/resume",
    stopReason: "refusal",
    partialReply: "AIO-REFUSAL-DETAILS",
  },
])(
  "reports the AGY $type failure and resumes the same ACP session",
  async ({
    warning,
    hint,
    restoreMethod,
    stopReason,
    partialReply,
    discardedPreview,
  }) => {
    const root = await mkdtemp(join(tmpdir(), "aio-agy-acp-"));
    const nativeId = "agy-native-session";
    const recovered = "AIO-AGY-RECOVERED";
    const restored: Array<{ method: string; sessionId: string }> = [];
    const agy = new AcpAgent("antigravity");
    vi.spyOn(agy, "executable").mockResolvedValue("agy");
    const runProcess = vi
      .spyOn(processRunner, "runCapturedProcess")
      .mockImplementation(async (executable, args, options) => {
        expect(executable).toBe("agy");
        expect(args).toEqual(["acp", "--stdio"]);
        let resuming = false;
        const deliver = (frame: object) =>
          options.onStdoutChunk?.(
            Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n")
          );
        const update = (value: object) =>
          deliver({
            method: "session/update",
            params: { sessionId: nativeId, update: value },
          });
        const stdin = new Writable({
          write(bytes, _encoding, complete) {
            const { id, method, params } = JSON.parse(bytes.toString());
            switch (method) {
              case "initialize":
                deliver({
                  id,
                  result: {
                    protocolVersion: 1,
                    agentCapabilities: {
                      loadSession: true,
                      sessionCapabilities:
                        restoreMethod === "session/resume"
                          ? { resume: {} }
                          : {},
                    },
                  },
                });
                break;
              case "session/new":
                deliver({ id, result: { sessionId: nativeId } });
                break;
              case "session/load":
              case "session/resume":
                restored.push({ method, sessionId: params.sessionId });
                resuming = true;
                if (method === "session/load")
                  update({
                    sessionUpdate: "plan",
                    entries: [
                      { content: "Previous plan", status: "completed" },
                    ],
                  });
                deliver({ id, result: {} });
                break;
              case "session/set_mode":
                deliver({ id, result: {} });
                break;
              case "session/prompt":
                if (resuming) {
                  const plan = {
                    sessionUpdate: "plan",
                    entries: [
                      { content: "Review the result", status: "pending" },
                    ],
                  };
                  update(plan);
                  update(plan);
                }
                if (!resuming && discardedPreview)
                  update({
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: discardedPreview },
                  });
                deliver({
                  method: "session/update",
                  params: {
                    sessionId: nativeId,
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: {
                        type: "text",
                        text: resuming ? recovered : warning,
                      },
                    },
                  },
                });
                deliver({
                  id,
                  result: { stopReason: resuming ? "end_turn" : stopReason },
                });
                break;
              case "session/cancel":
                break;
              default:
                complete(new Error(`Unexpected ACP request ${method}`));
                return;
            }
            complete();
          },
        });
        return new Promise((resolve, reject) => {
          stdin.once("finish", () =>
            resolve({ exitCode: 0, stdout: "", stderr: "" })
          );
          stdin.once("error", reject);
          options.onStdin?.(stdin);
        });
      });
    const owner = new ExternalAgentRuntime(
      root,
      {} as BackendServices,
      undefined,
      undefined,
      undefined,
      agy
    );
    owner.start();
    try {
      const call = <K extends keyof ExternalAgentRpc>(
        method: K,
        params: ExternalAgentRpc[K]["params"]
      ) => owner.call(method, params) as Promise<ExternalAgentRpc[K]["result"]>;
      const { id } = await call("externalAgents.link", {
        project: root,
        executor: "Antigravity",
        runtime: "agy-acp",
      });
      const send = () =>
        call("externalAgents.send", {
          linkId: id,
          operationId: crypto.randomUUID(),
          message: "Reply with the probe result",
        });
      const first = await send();
      await vi.waitFor(async () => {
        const page = await call("externalAgents.read", { linkId: id });
        expect(
          page.receipts.find((item) => item.taskId === first.taskId)
        ).toMatchObject({
          status: "failed",
          observationError: expect.stringContaining(hint),
        });
        expect(page.events).toContainEqual(
          expect.objectContaining({
            taskId: first.taskId,
            kind: "error",
            text: expect.stringContaining(hint),
          })
        );
      });
      const second = await send();
      await vi.waitFor(async () => {
        const page = await call("externalAgents.read", { linkId: id });
        expect(
          page.events
            .filter((event) => event.kind === "assistant")
            .map(({ taskId, text }) => ({ taskId, text }))
        ).toEqual([
          ...(partialReply
            ? [{ taskId: first.taskId, text: partialReply }]
            : []),
          { taskId: second.taskId, text: recovered },
        ]);
        expect(
          page.events.filter((event) => event.kind === "plan")
        ).toMatchObject([
          { taskId: second.taskId, text: "待执行 · Review the result" },
        ]);
      });
      expect(restored).toEqual([
        { method: restoreMethod, sessionId: nativeId },
      ]);
    } finally {
      await owner.shutdown();
      runProcess.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  }
);

function fakeDshProcess(
  nativeId: string,
  onPrompt: (
    id: number,
    params: Record<string, unknown>,
    deliver: (frame: object) => void,
    onResponse: (id: number, handler: () => void) => void
  ) => void
) {
  const requests: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  const responses: Array<{ id: number; result?: unknown }> = [];
  const handlers = new Map<number, () => void>();
  const runProcess = vi
    .spyOn(processRunner, "runCapturedProcess")
    .mockImplementation(async (_executable, _args, options) => {
      const deliver = (frame: object) =>
        options.onStdoutChunk?.(
          Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n")
        );
      const stdin = new Writable({
        write(bytes, _encoding, complete) {
          const message = JSON.parse(bytes.toString()) as {
            id?: number;
            method?: string;
            params?: Record<string, unknown>;
            result?: unknown;
          };
          if (message.method) {
            const params = message.params ?? {};
            requests.push({ method: message.method, params });
            if (message.method === "initialize")
              deliver({
                id: message.id,
                result: {
                  protocolVersion: 1,
                  agentCapabilities: {
                    sessionCapabilities: { list: {}, resume: {} },
                  },
                },
              });
            else if (message.method === "session/new")
              deliver({ id: message.id, result: { sessionId: nativeId } });
            else if (message.method === "session/set_mode")
              deliver({
                id: message.id,
                error: { code: -32601, message: "Method not found" },
              });
            else if (message.method === "session/prompt")
              onPrompt(message.id!, params, deliver, (id, handler) =>
                handlers.set(id, handler)
              );
          } else if (typeof message.id === "number") {
            responses.push({ id: message.id, result: message.result });
            handlers.get(message.id)?.();
            handlers.delete(message.id);
          }
          complete();
        },
      });
      return new Promise((resolve, reject) => {
        stdin.once("finish", () =>
          resolve({ exitCode: 0, stdout: "", stderr: "" })
        );
        stdin.once("error", reject);
        options.onStdin?.(stdin);
      });
    });
  return { runProcess, requests, responses };
}

it.each([
  ["end_turn", "completed"],
  ["refusal", "failed"],
  ["cancelled", "cancelled"],
] as const)("delivers DSH %s to the source Chat once as %s", checkDshDispatch);

async function checkDshDispatch(stopReason: string, status: string) {
  const root = await mkdtemp(join(tmpdir(), "aio-dsh-dispatch-"));
  const nativeId = "dsh-source-session";
  const dsh = new AcpAgent("dsh");
  vi.spyOn(dsh, "executable").mockResolvedValue("dsh");
  const fake = fakeDshProcess(nativeId, (id, params, deliver) => {
    const prompt = params.prompt as Array<{ text: string }>;
    deliver({
      method: "session/update",
      params: {
        sessionId: nativeId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `收到：${prompt[0].text}` },
        },
      },
    });
    deliver({ id, result: { stopReason } });
  });
  const deliverExternal = vi.fn(async () => true);
  const backend = {
    agents: { get: async () => ({ id: "agent" }) },
    sessions: {
      get: async () => ({ index: { id: "source" } }),
      generations: {
        get: async () => ({
          id: "generation",
          operationId: "generation-op",
          sessionId: "source",
          nodeIds: ["dispatch"],
        }),
      },
      subAgents: {
        ownerOfGeneration: async () => undefined,
        deliverExternal,
      },
    },
    chatSessions: { resourceRuns: () => [], reconcile: async () => {} },
    withRepositoryAccess: async (run: () => Promise<unknown>) => run(),
  } as unknown as BackendServices;
  const owner = new ExternalAgentRuntime(
    root,
    backend,
    undefined,
    undefined,
    undefined,
    undefined,
    dsh
  );
  owner.start();
  try {
    const call = <K extends keyof ExternalAgentRpc>(
      method: K,
      params: ExternalAgentRpc[K]["params"]
    ) => owner.call(method, params) as Promise<ExternalAgentRpc[K]["result"]>;
    const link = (await call("externalAgents.link", {
      project: root,
      executor: "DSH",
      runtime: "dsh-acp",
    })) as ExternalAgentLink;
    const context = {
      agent: { id: "agent" },
      chatSessionId: "source",
      chatGenerationId: "generation",
      taskId: "tool-task",
      signal: new AbortController().signal,
    } as ToolCallContext;
    const args = { agentId: `dsh-acp-${link.id}`, message, mode: "background" };
    await expect(owner.ask(args, context)).rejects.toMatchObject({
      code: "EXTERNAL_DISPATCH_DENIED",
    });
    await call("externalAgents.permission", {
      linkId: link.id,
      permission: { sourceSessionId: "source", agentId: "agent" },
    });
    expect(await owner.available(context)).toEqual([
      expect.objectContaining({ id: `dsh-acp-${link.id}`, name: "DSH" }),
    ]);
    const accepted = await owner.ask(args, context);
    expect(accepted.executionMetadata).toMatchObject({
      externalAgentTask: {
        linkId: link.id,
        executor: "DSH",
        runtime: "dsh-acp",
      },
    });
    const taskId = (JSON.parse(accepted.result) as { taskId: string }).taskId;
    expect(JSON.parse((await owner.ask(args, context)).result).taskId).toBe(
      taskId
    );
    await vi.waitFor(() => expect(deliverExternal).toHaveBeenCalledTimes(1), {
      timeout: 4500,
      interval: 50,
    });
    expect(deliverExternal).toHaveBeenCalledWith({
      taskId,
      sessionId: "source",
      dispatchNodeId: "dispatch",
      executor: "DSH",
      status,
      text:
        status === "completed"
          ? `DSH 下游任务已完成\n收到：${message}`
          : expect.stringContaining(`收到：${message}`),
    });
    expect(
      await call("externalAgents.read", { linkId: link.id })
    ).toMatchObject({
      receipts: [{ taskId, status, resultDelivery: "delivered" }],
    });
    expect(
      fake.requests.filter((item) => item.method === "session/prompt")
    ).toHaveLength(1);
  } finally {
    await owner.shutdown();
    fake.runProcess.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}

it.each([
  [8000, "manual"],
  [8001, "model"],
] as const)(
  "reviews a %i-character DSH command and a long patch under %s approval",
  checkDshApprovalPreview
);

async function checkDshApprovalPreview(
  length: number,
  policy: "manual" | "model"
) {
  const command = "x".repeat(length - 1) + "!";
  const patch = "y".repeat(8000) + "!";
  const root = await mkdtemp(join(tmpdir(), "aio-dsh-permission-"));
  const nativeId = "dsh-permission-session";
  const dsh = new AcpAgent("dsh");
  vi.spyOn(dsh, "executable").mockResolvedValue("dsh");
  const options = [
    { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject-once", name: "Reject", kind: "reject_once" },
  ];
  const fake = fakeDshProcess(nativeId, (id, _params, deliver, onResponse) => {
    const request = (
      callId: string,
      title: string,
      rawInput: object,
      permissionId: number
    ) => {
      deliver({
        method: "session/update",
        params: {
          sessionId: nativeId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: callId,
            title,
            kind: "other",
            status: "in_progress",
            rawInput,
          },
        },
      });
      deliver({
        id: permissionId,
        method: "session/request_permission",
        params: {
          sessionId: nativeId,
          toolCall: { toolCallId: callId },
          options,
        },
      });
    };
    const requestCommand = () =>
      request("call-allow", "pwsh", { command }, 401);
    if (policy === "model") {
      // Same preview, but only the first command is complete and can run automatically.
      onResponse(400, requestCommand);
      request(
        "call-complete",
        "pwsh",
        { command: command.slice(0, 8000) },
        400
      );
    } else requestCommand();
    onResponse(401, () =>
      request("call-reject", "apply_patch", { input: patch }, 402)
    );
    onResponse(402, () => {
      deliver({
        method: "session/update",
        params: {
          sessionId: nativeId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "DSH 决策完成" },
          },
        },
      });
      deliver({ id, result: { stopReason: "end_turn" } });
    });
  });
  const owner = new ExternalAgentRuntime(
    root,
    {
      toolApprovalPolicy: {
        reviewContext: async () => ({ action: "approve" }),
      },
    } as unknown as BackendServices,
    undefined,
    undefined,
    undefined,
    undefined,
    dsh
  );
  owner.start();
  try {
    const call = <K extends keyof ExternalAgentRpc>(
      method: K,
      params: ExternalAgentRpc[K]["params"]
    ) => owner.call(method, params) as Promise<ExternalAgentRpc[K]["result"]>;
    const link = (await call("externalAgents.link", {
      project: root,
      executor: "DSH",
      runtime: "dsh-acp",
    })) as ExternalAgentLink;
    if (policy === "model")
      await call("externalAgents.approvalPolicy", {
        settings: {
          ...DEFAULT_EXTERNAL_APPROVAL_SETTINGS,
          policy,
          autoApprove: true,
        },
      });
    const receipt = await call("externalAgents.send", {
      linkId: link.id,
      operationId: crypto.randomUUID(),
      message: "Update note.txt",
    });
    const read = () => call("externalAgents.read", { linkId: link.id });
    const automatic =
      policy === "model"
        ? [[400, { outcome: { outcome: "selected", optionId: "allow-once" } }]]
        : [];
    const decisions = () =>
      fake.responses.map(({ id, result }) => [id, result]);
    const firstApproval = await vi.waitFor(async () => {
      const page = await read();
      expect(page.receipts).toMatchObject([
        { taskId: receipt.taskId, status: "awaiting_approval" },
      ]);
      expect(page.approvals).toHaveLength(1);
      expect(decisions()).toEqual(automatic);
      expect(page.approvals![0]).toMatchObject({
        command: command.slice(0, 8000),
        truncatedFields: length > 8000 ? ["command"] : undefined,
        canApprove: true,
      });
      return page.approvals![0].id;
    });
    const request = { linkId: link.id, approvalId: firstApproval };
    if (length > 8000) {
      await expect(
        call("externalAgents.decide", { ...request, decision: "approve" })
      ).rejects.toThrow("请先查看完整请求");
      const other = await call("externalAgents.link", {
        project: root,
        executor: "Other DSH",
        runtime: "dsh-acp",
      });
      await expect(
        call("externalAgents.approvalDetails", {
          ...request,
          linkId: other.id,
        })
      ).rejects.toThrow("属于其他会话");
      await expect(
        call("externalAgents.approvalDetails", request)
      ).resolves.toEqual({ command, change: undefined });
    }
    expect(decisions()).toEqual(automatic);
    await call("externalAgents.decide", {
      linkId: link.id,
      approvalId: firstApproval,
      decision: "approve",
    });
    const secondApproval = await vi.waitFor(async () => {
      const page = await read();
      expect(page.approvals).toHaveLength(1);
      expect(page.approvals![0]).toMatchObject({
        change: patch.slice(0, 8000),
        truncatedFields: ["change"],
        canApprove: true,
      });
      return page.approvals![0].id;
    });
    await expect(
      call("externalAgents.approvalDetails", request)
    ).rejects.toThrow("该审批已结束");
    await expect(
      call("externalAgents.decide", {
        linkId: link.id,
        approvalId: secondApproval,
        decision: "approve",
      })
    ).rejects.toThrow("请先查看完整请求");
    if (length === 8000) {
      await expect(
        call("externalAgents.approvalDetails", {
          linkId: link.id,
          approvalId: secondApproval,
        })
      ).resolves.toEqual({ command: undefined, change: patch });
    }
    await call("externalAgents.decide", {
      linkId: link.id,
      approvalId: secondApproval,
      decision: "deny",
    });
    await vi.waitFor(async () => {
      const page = await read();
      expect(page.approvals).toEqual([]);
      expect(
        page.receipts.find((item) => item.taskId === receipt.taskId)
      ).toMatchObject({ status: "completed" });
      expect(page.events).toContainEqual(
        expect.objectContaining({
          taskId: receipt.taskId,
          kind: "assistant",
          text: "DSH 决策完成",
        })
      );
    });
    expect(decisions()).toEqual([
      ...automatic,
      [401, { outcome: { outcome: "selected", optionId: "allow-once" } }],
      [402, { outcome: { outcome: "selected", optionId: "reject-once" } }],
    ]);
  } finally {
    await owner.shutdown();
    fake.runProcess.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}

it("cancels a pending DSH permission request with the managed turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "aio-dsh-cancel-"));
  const nativeId = "dsh-cancel-session";
  const command = "x".repeat(8001);
  const dsh = new AcpAgent("dsh");
  vi.spyOn(dsh, "executable").mockResolvedValue("dsh");
  const fake = fakeDshProcess(nativeId, (id, _params, deliver, onResponse) => {
    deliver({
      method: "session/update",
      params: {
        sessionId: nativeId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call-cancel",
          title: "pwsh",
          kind: "other",
          status: "in_progress",
          rawInput: { command },
        },
      },
    });
    deliver({
      id: 601,
      method: "session/request_permission",
      params: {
        sessionId: nativeId,
        toolCall: { toolCallId: "call-cancel" },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject-once", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    onResponse(601, () => deliver({ id, result: { stopReason: "cancelled" } }));
  });
  const owner = new ExternalAgentRuntime(
    root,
    {} as BackendServices,
    undefined,
    undefined,
    undefined,
    undefined,
    dsh
  );
  owner.start();
  try {
    const call = <K extends keyof ExternalAgentRpc>(
      method: K,
      params: ExternalAgentRpc[K]["params"]
    ) => owner.call(method, params) as Promise<ExternalAgentRpc[K]["result"]>;
    const link = (await call("externalAgents.link", {
      project: root,
      executor: "DSH",
      runtime: "dsh-acp",
    })) as ExternalAgentLink;
    const receipt = await call("externalAgents.send", {
      linkId: link.id,
      operationId: crypto.randomUUID(),
      message: "Remove important.txt",
    });
    const read = () => call("externalAgents.read", { linkId: link.id });
    const approvalId = await vi.waitFor(async () => {
      const page = await read();
      expect(page.receipts).toMatchObject([
        { taskId: receipt.taskId, status: "awaiting_approval" },
      ]);
      expect(page.approvals).toHaveLength(1);
      expect(page.approvals![0]).toMatchObject({
        command: command.slice(0, 8000),
        truncatedFields: ["command"],
      });
      return page.approvals![0].id;
    });
    const request = { linkId: link.id, approvalId };
    await expect(
      call("externalAgents.approvalDetails", request)
    ).resolves.toMatchObject({ command });
    expect(
      await call("externalAgents.stop", {
        linkId: link.id,
        taskId: receipt.taskId,
      })
    ).toEqual({ status: "cancelled" });
    expect(fake.requests.map((item) => item.method)).toContain(
      "session/cancel"
    );
    expect(fake.responses).toEqual([
      { id: 601, result: { outcome: { outcome: "cancelled" } } },
    ]);
    const page = await read();
    expect(page.approvals).toEqual([]);
    expect(
      page.receipts.find((item) => item.taskId === receipt.taskId)
    ).toMatchObject({ status: "cancelled" });
    await expect(
      call("externalAgents.approvalDetails", request)
    ).rejects.toThrow("该审批已结束");
    await expect(
      call("externalAgents.decide", {
        linkId: link.id,
        approvalId,
        decision: "approve",
      })
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  } finally {
    await owner.shutdown();
    fake.runProcess.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
