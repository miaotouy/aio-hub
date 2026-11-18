// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { MessagePart } from "../types/content";
import type { LlmStreamEvent } from "../types/provider";
import { responsePartProjection } from "./response-part-projection";

/** For protocols without stable content indexes. Only the active tail can grow. */
export class ContinuousResponseParts {
  private readonly parts: MessagePart[] = [];
  private active: MessagePart | undefined;

  append(
    type: MessagePart["type"],
    delta: string,
    events?: LlmStreamEvent[]
  ): void {
    if (!delta) return;
    if (this.active?.type !== type) {
      this.end(events);
      const part = { id: `part-${this.parts.length}`, type, text: "" };
      events?.push({
        type: "part-start",
        part: { ...part },
        index: this.parts.length,
      });
      this.parts.push(part);
      this.active = part;
    }
    this.active.text += delta;
    events?.push(
      { type: "part-delta", partId: this.active.id, delta },
      { type: type === "text" ? "text-delta" : "reasoning-delta", delta }
    );
  }

  end(events?: LlmStreamEvent[]): void {
    if (!this.active) return;
    events?.push({ type: "part-end", partId: this.active.id });
    this.active = undefined;
  }

  result(): ReturnType<typeof responsePartProjection> {
    return responsePartProjection(this.parts);
  }
}
