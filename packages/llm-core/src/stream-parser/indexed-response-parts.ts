// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { MessagePart } from "../types/content";
import type { LlmStreamEvent } from "../types/provider";
import { responsePartProjection } from "./response-part-projection";

type IndexedPart = {
  part: MessagePart;
  order: readonly number[];
  ended: boolean;
};

function compareOrder(
  left: readonly number[],
  right: readonly number[]
): number {
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return left.length - right.length;
}

/** Protocol order is independent of the order in which deltas arrive. */
export class IndexedResponseParts {
  private readonly parts: IndexedPart[] = [];
  private readonly byId = new Map<string, IndexedPart>();

  constructor(private readonly emitTextProjection = true) {}

  start(
    id: string,
    type: MessagePart["type"],
    order: readonly number[],
    events?: LlmStreamEvent[]
  ): void {
    if (this.byId.has(id)) return;
    const part: MessagePart = { id, type, text: "" };
    const entry: IndexedPart = { part, order, ended: false };
    const after = this.parts.findIndex(
      (other) => compareOrder(order, other.order) < 0
    );
    const index = after < 0 ? this.parts.length : after;
    this.parts.splice(index, 0, entry);
    this.byId.set(id, entry);
    events?.push({ type: "part-start", part: { ...part }, index });
  }

  append(id: string, delta: string, events?: LlmStreamEvent[]): void {
    const entry = this.byId.get(id);
    if (!entry || !delta) return;
    entry.part.text += delta;
    events?.push({ type: "part-delta", partId: id, delta });
    if (this.emitTextProjection) {
      events?.push({
        type: entry.part.type === "text" ? "text-delta" : "reasoning-delta",
        delta,
      });
    }
  }

  /** Done payloads may contain text omitted by the live stream. */
  reconcile(id: string, text: string, events: LlmStreamEvent[]): void {
    const entry = this.byId.get(id);
    if (!entry) return;
    if (!entry.ended && text.startsWith(entry.part.text)) {
      this.append(id, text.slice(entry.part.text.length), events);
    } else {
      // The completed snapshot is authoritative if a provider corrects a delta.
      entry.part.text = text;
    }
  }

  end(id: string, events?: LlmStreamEvent[]): void {
    const entry = this.byId.get(id);
    if (!entry || entry.ended) return;
    entry.ended = true;
    events?.push({ type: "part-end", partId: id });
  }

  endAll(events: LlmStreamEvent[]): void {
    for (const { part } of this.parts) this.end(part.id, events);
  }

  result(): ReturnType<typeof responsePartProjection> {
    return responsePartProjection(this.parts.map(({ part }) => part));
  }
}
