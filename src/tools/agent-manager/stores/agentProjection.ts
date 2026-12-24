// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { mergeAgentConfig } from "@/shared/agents/config-merge";
import type { ChatAgent } from "../../../shared/agents/types";
import type { AgentRepositorySnapshot } from "@/shared/runtime/agents";
import { stableJson } from "@/shared/runtime/json";
import type { JsonValue } from "@/shared/runtime/tools";
export type AgentRepositoryUpdate = "updated" | "deleted";
const clone = (agent: ChatAgent): ChatAgent =>
  JSON.parse(JSON.stringify(agent));
const same = (a: ChatAgent, b: ChatAgent) =>
  stableJson(clone(a) as unknown as JsonValue) ===
  stableJson(clone(b) as unknown as JsonValue);
/** A saved baseline belongs to the projection, never to an open editor's independent draft. */
export class AgentProjection {
  private saved = new Map<string, ChatAgent>();
  initialized = false;
  baseline(id: string) {
    return this.saved.get(id);
  }
  remember(agent: ChatAgent) {
    this.saved.set(agent.id, clone(agent));
  }
  forget(id: string) {
    this.saved.delete(id);
  }
  reset(agents: ChatAgent[]) {
    this.initialized = true;
    this.saved.clear();
    agents.forEach((agent) => this.remember(agent));
  }
  reconcile(
    current: ChatAgent[],
    snapshot: AgentRepositorySnapshot,
    previousUpdates: Record<string, AgentRepositoryUpdate> = {}
  ) {
    this.initialized = true;
    const incoming = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
    const complete =
      snapshot.indexedCount === snapshot.agents.length &&
      !snapshot.issues?.length;
    const changed: string[] = [];
    const agents: ChatAgent[] = [],
      updates: Record<string, AgentRepositoryUpdate> = {};
    for (const local of current) {
      const remote = incoming.get(local.id),
        baseline = this.saved.get(local.id);
      incoming.delete(local.id);
      if (!remote && !complete) {
        if (previousUpdates[local.id])
          updates[local.id] = previousUpdates[local.id];
        agents.push(local);
        continue;
      }
      if (remote && same(local, remote)) {
        this.remember(remote);
        agents.push(local);
        continue;
      }
      const clean = baseline && same(local, baseline);
      if (clean) {
        changed.push(local.id);
        if (remote) {
          agents.push(clone(remote));
          this.remember(remote);
        } else this.forget(local.id);
      } else {
        if (
          baseline &&
          remote &&
          (remote.repositoryRevision ?? 0) > (baseline.repositoryRevision ?? 0)
        ) {
          const { merged, overlaps } = mergeAgentConfig(
            baseline,
            local,
            remote
          );
          if (!overlaps) {
            this.remember(remote);
            changed.push(local.id);
            agents.push(clone(merged));
            continue;
          }
        }
        // Keep the old revision too: a dirty projection cannot silently overwrite another window's edit.
        agents.push(local);
        if (remote ? !baseline || !same(remote, baseline) : !!baseline)
          updates[local.id] = remote ? "updated" : "deleted";
      }
    }
    for (const remote of incoming.values()) {
      agents.push(clone(remote));
      this.remember(remote);
    }
    return { agents, updates, changed };
  }
}
