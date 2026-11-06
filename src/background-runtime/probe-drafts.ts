// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { normalizeLlmProfile } from "../llm-apis/configuration/profiles";
import type { LlmProfile } from "../types/llm-profiles";
import { ChannelTaskError } from "./channel-tasks";

/** Sensitive configuration ingress. Ordinary task submissions contain only its single-use reference. */
export class ChannelProbeDrafts {
  private drafts = new Map<
    string,
    { profile: LlmProfile; expiresAt: number }
  >();
  constructor(private now = Date.now) {}
  private prune() {
    for (const [id, entry] of this.drafts)
      if (entry.expiresAt <= this.now()) this.drafts.delete(id);
  }
  prepare(value: unknown) {
    this.prune();
    if (this.drafts.size >= 32)
      throw new ChannelTaskError(
        "TASK_CAPACITY_REACHED",
        "待检查配置数量已达上限，请稍后重试"
      );
    let profile: LlmProfile;
    try {
      const json = JSON.stringify(value);
      if (Buffer.byteLength(json, "utf8") > 1024 * 1024) throw Error();
      const input = JSON.parse(json);
      if (
        !input ||
        typeof input.id !== "string" ||
        !input.id ||
        typeof input.type !== "string" ||
        input.type === "virtual" ||
        !Array.isArray(input.models) ||
        !input.models.length ||
        input.models.some(
          (m: { id?: unknown } | null) =>
            !m || typeof m.id !== "string" || !m.id
        )
      )
        throw Error();
      profile = normalizeLlmProfile(input);
    } catch {
      throw new ChannelTaskError(
        "INVALID_REQUEST",
        "检查配置格式无效，请检查渠道与模型后重试"
      );
    }
    const probeId = randomUUID(),
      expiresAt = this.now() + 60_000;
    this.drafts.set(probeId, { profile, expiresAt });
    return { probeId, expiresAt };
  }
  take(id: string): LlmProfile {
    this.prune();
    const entry = this.drafts.get(id);
    if (!entry)
      throw new ChannelTaskError(
        "PROBE_DRAFT_EXPIRED",
        "检查配置已过期，请重新发起检查"
      );
    this.drafts.delete(id);
    return entry.profile;
  }
  release(id: string) {
    this.drafts.delete(id);
  }
  clear() {
    this.drafts.clear();
  }
}
