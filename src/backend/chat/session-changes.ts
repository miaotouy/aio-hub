// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import type {
  SessionChanges,
  SessionSnapshot,
} from "../../shared/runtime/sessions";

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function describe({ detail }: SessionSnapshot) {
  const nodes = new Map(
    Object.entries(detail.nodes).map(([id, node]) => [id, digest(node)])
  );
  const history = detail.history.map((entry) => {
    if (!entry.isSnapshot) return { hash: digest(entry) };
    const { snapshot, ...header } = entry;
    const tree = digest(snapshot);
    return { hash: digest({ ...header, tree }), tree };
  });
  return { nodes, tree: digest(detail.nodes), history };
}

/** Per Bun owner, shared by readers. Eviction or restart costs one full response.
 * Keep signatures only, so a dormant window cannot pin message bodies in memory. */
export class SessionChangesEncoder {
  private readonly recent = new Map<string, ReturnType<typeof describe>>();
  private nodeCount = 0;

  encode(
    value: SessionSnapshot | null,
    baseHash?: string
  ): SessionSnapshot | SessionChanges | null {
    if (!value) return null;
    const { index, contentHash } = value;
    const key = (hash: string) => index.id + ":" + hash;
    const base = baseHash && this.recent.get(key(baseHash));
    const current = this.recent.get(key(contentHash)) ?? describe(value);
    if (!this.recent.delete(key(contentHash)))
      this.nodeCount += current.nodes.size;
    this.recent.set(key(contentHash), current);
    while (this.recent.size > 32 || this.nodeCount > 32768) {
      const oldest = this.recent.keys().next().value!;
      this.nodeCount -= this.recent.get(oldest)!.nodes.size;
      this.recent.delete(oldest);
    }
    if (!base || !baseHash) return value;
    const { nodes, history, ...detail } = value.detail;
    return {
      index,
      contentHash,
      baseHash,
      detail,
      changed: Object.fromEntries(
        Object.entries(nodes).filter(
          ([id]) => current.nodes.get(id) !== base.nodes.get(id)
        )
      ),
      removed: [...base.nodes.keys()].filter((id) => !current.nodes.has(id)),
      history: history.map((entry, i) => {
        const signature = current.history[i];
        if (signature.hash === base.history[i]?.hash) return { reuse: i };
        if (entry.isSnapshot) {
          const { snapshot: _nodes, ...header } = entry;
          if (signature.tree === base.tree)
            return { tree: "before", entry: header };
          if (signature.tree === current.tree)
            return { tree: "after", entry: header };
        }
        return { entry };
      }),
    };
  }
}
