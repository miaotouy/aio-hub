// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { createModelMatchResolver } from "./model-match";
const matches = createModelMatchResolver({ logger: { warn: vi.fn() } as any });
describe("preset model and channel conditions", () => {
  it.each(["any", "all"] as const)(
    "matches only configured dimensions in %s mode",
    (mode) => {
      const channelOnly = {
        enabled: true,
        patterns: [],
        profilePatterns: ["vcp"],
        matchProfileName: true,
        mode,
      };
      expect(
        matches(channelOnly, { modelId: "gpt-5", profileName: "VCP" })
      ).toBe(true);
      expect(
        matches(channelOnly, {
          modelId: "gpt-5",
          profileName: "ordinary-direct",
        })
      ).toBe(false);
      expect(
        matches(
          { enabled: true, patterns: ["claude"], mode },
          { modelId: "gpt-5" }
        )
      ).toBe(false);
      expect(matches({ enabled: true, patterns: [], mode }, {})).toBe(true);
    }
  );
  it("combines populated dimensions and applies exclusions after matching", () => {
    const config = {
      enabled: true,
      patterns: ["claude"],
      profilePatterns: ["vcp"],
    };
    expect(
      matches(
        { ...config, mode: "any" },
        { modelId: "gpt-5", profileName: "VCP" }
      )
    ).toBe(true);
    expect(
      matches(
        { ...config, mode: "all" },
        { modelId: "gpt-5", profileName: "VCP" }
      )
    ).toBe(false);
    expect(
      matches(
        { ...config, mode: "any", exclude: true },
        { modelId: "gpt-5", profileName: "VCP" }
      )
    ).toBe(false);
    expect(
      matches(
        { enabled: true, patterns: ["vcp"], matchProfileName: true },
        { modelId: "gpt-5", profileName: "VCP" }
      )
    ).toBe(true);
  });
});
