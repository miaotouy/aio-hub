// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from "vitest";
import {
  GenerationSubmissionQueue,
  type GenerationSubmission,
} from "../generationSubmissionQueue";
import type {
  ChatGenerationCommand,
  ChatGenerationReceipt,
} from "@/shared/runtime/chat-generation";
const entry = (): GenerationSubmission => ({
  intent: "send",
  readingLeaf: "user",
  command: {
    operationId: "op",
    sessionId: "session",
    expectedSessionRevision: 2,
    targetNodeId: "user",
    mode: "send",
    input: { text: "question" },
    agent: { id: "agent" },
  },
});
const receipt: ChatGenerationReceipt = {
  id: "run",
  operationId: "op",
  sessionId: "session",
  assistantNodeId: "answer",
  userNodeId: "new-user",
  acceptedSessionRevision: 3,
  acceptedAt: 1,
};
function fixture() {
  let saved: GenerationSubmission[] = [];
  const ports = {
    load: vi.fn(async () => structuredClone(saved)),
    save: vi.fn(async (entries: GenerationSubmission[]) => {
      saved = structuredClone(entries);
    }),
    submit: vi.fn(async (_command: ChatGenerationCommand) => receipt),
    accepted: vi.fn(async () => {}),
  };
  return {
    ports,
    pending: () => saved,
    queue: new GenerationSubmissionQueue(ports),
  };
}
it("persists the immutable command before sending and replays an uncertain receipt across a new window instance", async () => {
  const f = fixture();
  f.ports.submit.mockImplementationOnce(async () => {
    expect(f.pending()).toEqual([entry()]);
    throw new Error("transport lost after acceptance");
  });
  await expect(
    f.queue.submit("session", "send", async () => entry())
  ).rejects.toThrow("transport lost");
  const restarted = new GenerationSubmissionQueue(f.ports);
  await restarted.recover();
  expect(f.ports.submit.mock.calls.map((call) => call[0])).toEqual([
    entry().command,
    entry().command,
  ]);
  expect(f.ports.accepted).toHaveBeenCalledWith(entry(), receipt);
  expect(f.pending()).toEqual([]);
});
it("keeps acknowledgement effects recoverable and never sends when the outbox cannot be saved", async () => {
  const f = fixture();
  f.ports.save.mockRejectedValueOnce(new Error("disk full"));
  await expect(
    f.queue.submit("session", "send", async () => entry())
  ).rejects.toThrow("disk full");
  expect(f.ports.submit).not.toHaveBeenCalled();
  f.ports.accepted.mockRejectedValueOnce(new Error("draft save failed"));
  await expect(
    f.queue.submit("session", "send", async () => entry())
  ).rejects.toThrow("draft save failed");
  expect(f.pending()).toEqual([entry()]);
  await f.queue.recover();
  expect(f.ports.submit.mock.calls.map((call) => call[0].operationId)).toEqual([
    "op",
    "op",
  ]);
  expect(f.pending()).toEqual([]);
});
it("keeps the original composer command recoverable if the retry loses its receipt", async () => {
  const f = fixture();
  const submitted = entry();
  submitted.command.branchQueue = true;
  f.ports.submit
    .mockRejectedValueOnce(
      Object.assign(new Error("changed"), { code: "SESSION_REVISION_CONFLICT" })
    )
    .mockRejectedValueOnce(new Error("transport lost"));
  await expect(
    f.queue.submit("session", "send", async () => submitted)
  ).rejects.toThrow("transport lost");
  expect(f.pending()).toEqual([submitted]);
  await new GenerationSubmissionQueue(f.ports).recover();
  expect(f.ports.submit.mock.calls.map(([command]) => command)).toEqual([
    submitted.command,
    submitted.command,
    submitted.command,
  ]);
  expect(f.ports.accepted).toHaveBeenCalledOnce();
  expect(f.pending()).toEqual([]);
});
it("discards a definite domain rejection so a corrected input can be submitted", async () => {
  const f = fixture();
  f.ports.submit.mockRejectedValueOnce(
    Object.assign(new Error("deleted"), { code: "SESSION_NODE_NOT_FOUND" })
  );
  await expect(
    f.queue.submit("session", "send", async () => entry())
  ).rejects.toMatchObject({ code: "SESSION_NODE_NOT_FOUND" });
  expect(f.pending()).toEqual([]);
  const corrected = entry();
  corrected.command.operationId = "corrected";
  corrected.command.targetNodeId = "surviving-message";
  await f.queue.submit("session", "send", async () => corrected);
  expect(f.ports.submit.mock.calls[1][0]).toEqual(corrected.command);
});
it("coalesces overlapping identical UI submissions while allowing a later deliberate repeat", async () => {
  const f = fixture();
  let finish!: (value: ChatGenerationReceipt) => void;
  f.ports.submit.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const prepare = vi.fn(async () => entry());
  const first = f.queue.submit("session", "send", prepare);
  const duplicate = f.queue.submit("session", "send", prepare);
  await vi.waitFor(() => expect(f.ports.submit).toHaveBeenCalledOnce());
  finish(receipt);
  await Promise.all([first, duplicate]);
  expect(prepare).toHaveBeenCalledOnce();
  await f.queue.submit("session", "send", prepare);
  expect(prepare).toHaveBeenCalledTimes(2);
});
