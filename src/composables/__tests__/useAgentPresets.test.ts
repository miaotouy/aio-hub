// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { builtinPresets } from "@/config/agent-presets";
import { useAgentPresets } from "../useAgentPresets";

afterEach(() => vi.unstubAllGlobals());

it("orders loaded presets by priority and preserves index order for ties", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      text: async () =>
        JSON.stringify({
          name: url,
          description: "fixture",
          priority: url === builtinPresets[2].configUrl ? 50 : 0,
          presetMessages: [],
          parameters: {},
        }),
    }))
  );
  const state = useAgentPresets();
  await vi.waitFor(() => expect(state.isLoaded.value).toBe(true));
  expect(state.presets.value.map(({ id }) => id)).toEqual([
    "agent-config-wizard",
    builtinPresets[2].id,
    ...builtinPresets.filter((_, index) => index !== 2).map(({ id }) => id),
  ]);
});
