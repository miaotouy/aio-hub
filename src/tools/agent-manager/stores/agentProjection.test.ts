// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import { AgentProjection } from "./agentProjection";
import type { ChatAgent } from "../../../shared/agents/types";
const agent = (id = "a", revision = 1, name = "Saved"): ChatAgent => ({
  id,
  name,
  profileId: "p",
  modelId: "m",
  createdAt: "2026-11-11",
  repositoryRevision: revision,
});
const snapshot = (
  agents: ChatAgent[],
  indexedCount = agents.length,
  issues: { id: string; message: string }[] = []
) => ({ agents, indexedCount, issues });
// Public reconciliation contract: automatic reads replace clean projections and retain dirty content with its old CAS version.
it("updates clean records, admits new Agents and removes deleted clean records", () => {
  const p = new AgentProjection(),
    a = agent(),
    gone = agent("gone");
  p.reset([a, gone]);
  const next = p.reconcile(
    [a, gone],
    snapshot([agent("a", 2, "Remote"), agent("new")])
  );
  expect(next.agents.map((a) => [a.id, a.name, a.repositoryRevision])).toEqual([
    ["a", "Remote", 2],
    ["new", "Saved", 1],
  ]);
  expect(next.updates).toEqual({});
});
it.each(["updated", "deleted"] as const)(
  "retains dirty configuration and its old saved version when %s",
  (kind) => {
    const p = new AgentProjection(),
      a = agent();
    p.remember(a);
    const draft = { ...a, name: "Window draft" };
    const next = p.reconcile(
      [draft],
      snapshot(kind === "updated" ? [agent("a", 2, "Remote")] : [])
    );
    expect(next.agents[0]).toBe(draft);
    expect(next.agents[0].repositoryRevision).toBe(1);
    expect(next.updates).toEqual({ a: kind });
  }
);
it("preserves unreadable or new unsaved projections and accepts an authoritative restore with a lower version", () => {
  const p = new AgentProjection(),
    a = agent("a", 8);
  p.remember(a);
  const local = agent("new");
  delete local.repositoryRevision;
  expect(
    p.reconcile(
      [a, local],
      snapshot([], 1, [{ id: "a", message: "unreadable" }])
    ).agents
  ).toEqual([a, local]);
  const restored = p.reconcile(
    [a, local],
    snapshot([agent("a", 2, "Restored")])
  );
  expect(restored.agents).toEqual([agent("a", 2, "Restored"), local]);
  expect(restored.updates).toEqual({});
});
it("uses detached stable baselines and clears a dirty conflict when the saved value returns", () => {
  const p = new AgentProjection(),
    a = agent();
  p.remember(a);
  a.name = "Draft";
  expect(p.reconcile([a], snapshot([agent("a", 2, "Remote")])).updates).toEqual(
    { a: "updated" }
  );
  expect(p.reconcile([a], snapshot([agent()])).updates).toEqual({});
  expect(a.repositoryRevision).toBe(1);
});

it("compares JSON configuration semantics rather than insertion order or omitted optional fields", () => {
  const p = new AgentProjection(),
    a = {
      ...agent(),
      description: undefined,
      parameters: { temperature: 0.7, maxTokens: 500 },
    };
  p.remember(a);
  const local = {
    ...agent(),
    parameters: { maxTokens: 500, temperature: 0.7 },
  };
  const next = p.reconcile([local], snapshot([agent("a", 2, "Remote")]));
  expect(next.agents[0].name).toBe("Remote");
  expect(next.updates).toEqual({});
});
