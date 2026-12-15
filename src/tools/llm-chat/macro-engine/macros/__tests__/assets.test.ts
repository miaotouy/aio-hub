// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { registerAssetMacros } from "@/backend/chat/macro-engine/macros/assets";
import type { AgentAsset, ChatAgent } from "@/shared/agents/types";
import { createMacroContext } from "@/shared/chat/macros/context";
import { MacroProcessor } from "../../MacroProcessor";
import { getMacroRegistry } from "../../MacroRegistry";

it("uses only the current role's matching image when a greeting is adopted separately", async () => {
  registerAssetMacros(getMacroRegistry());
  const processor = new MacroProcessor();
  const expand = async (assets: AgentAsset[]) => {
    const context = createMacroContext({ agent: { assets } as ChatAgent });
    return (
      await processor.process("{{asset_image::scenes::club}}正文", context, {
        silent: true,
      })
    ).output;
  };
  const image: AgentAsset = {
    id: "club",
    group: "scenes",
    type: "image",
    path: "assets/room.webp",
    filename: "room.webp",
    description: '放学后的"文艺部"',
  };
  expect(await expand([])).toBe("正文");
  expect(
    await expand([
      { ...image, group: "other" },
      { ...image, type: "audio" },
    ])
  ).toBe("正文");
  const output = await expand([image]);
  expect(output).toContain('src="agent-asset://scenes/club.webp"');
  expect(output).toContain('alt="放学后的&quot;文艺部&quot;"');
});
