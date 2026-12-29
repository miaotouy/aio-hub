// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { relayCommand } from "../../shared/runtime/relay";
import { generationCommand } from "./generation-command";

it("pins a relay to one branch and sender across retries without expanding macros", () => {
  const args = {
    sessionId: "session",
    agentId: "agent",
    anchor: "leaf",
    revision: 7,
    eventId: "boot-1",
    profileId: "relay-test",
  };
  const send = () =>
    generationCommand(relayCommand({ op: "wake", args, text: "{{user}}" }));
  const command = send();
  expect(command).toMatchObject({
    operationId: "wake-boot-1",
    sessionId: "session",
    agent: { id: "agent" },
    targetNodeId: "leaf",
    expectedSessionRevision: 7,
    mode: "send",
    queueMode: "chained",
    relayProfileId: "relay-test",
    input: {
      enableMacroParsing: false,
      text: "【本机自动接力 · relay-test】\n{{user}}",
    },
  });
  expect(send()).toEqual(command);
  expect(() => generationCommand({ ...command, branchQueue: true })).toThrow();
  expect(() =>
    generationCommand({ ...command, relayProfileId: "personal" })
  ).toThrow();
  args.profileId = "personal";
  expect(send).toThrow();
});
