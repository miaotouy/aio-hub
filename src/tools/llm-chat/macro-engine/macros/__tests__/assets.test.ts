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
    const context = createMacroContext({
      agent: {
        assets,
        assetGroups: [{ id: "scenes", displayName: "场景" }],
      } as ChatAgent,
    });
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
  expect(output).toContain('src="agent-asset://self/scenes/club"');
  expect(output).toContain('alt="放学后的&quot;文艺部&quot;"');
});

const role: ChatAgent = {
  id: "agent-1",
  name: "Agent",
  profileId: "profile",
  modelId: "model",
  createdAt: "2026-12-01",
  assetGroups: ["full", "faces", "handmade"].map((id) => ({
    id,
    displayName: id,
  })),
  assetCollection: { enabled: true, group: "handmade" },
  assets: (
    [
      { id: "雨夜.v2", group: "full", type: "image", description: "夜景" },
      { id: "笑、眨眼", group: "faces", type: "image" },
      { id: "笑声", group: "faces", type: "audio" },
      { id: "遗失分组", group: "deleted", type: "image" },
      { id: "新表情", group: "handmade", type: "image" },
    ] as const
  ).map((item) => ({ ...item, path: "assets/a.png", filename: "a.png" })),
};

it("preserves each list location and emits one real example per expansion including repeated macros", async () => {
  registerAssetMacros(getMacroRegistry());
  const processor = new MacroProcessor();
  const context = createMacroContext({ agent: role });
  const expand = async () =>
    (
      await processor.process(
        "{{assets::missing}}|{{assets::full}}|{{assets::faces::compact}}|{{assets::full}}",
        context,
        { silent: true }
      )
    ).output;
  const output = await expand();
  const [, first, second, third] = output.split("|");
  expect(first).toContain("![雨夜.v2](agent-asset://self/full/雨夜.v2)");
  expect(second).toContain('[self/faces · 图片]\n["笑、眨眼"]');
  expect(second).toContain("[self/faces · 音频]\n笑声");
  expect(third).toBe("Agent\n\n[self/full · 图片]\n雨夜.v2");
  expect(output.match(/agent-asset:\/\//g)).toHaveLength(1);
  expect(await expand()).toBe(output);
});

it("distinguishes format and group arguments and lists collection contents only on demand", async () => {
  registerAssetMacros(getMacroRegistry());
  const processor = new MacroProcessor();
  const context = createMacroContext({ agent: role });
  const expand = async (text: string) =>
    (await processor.process(text, context, { silent: true })).output;
  const all = await expand("{{assets::::full}}");
  expect(all).toContain("agent-asset://self/default/遗失分组");
  expect(all).toContain("agent-asset://self/full/雨夜.v2");
  expect(all).toContain("self/handmade");
  expect(all).not.toContain("新表情");
  expect(await expand("{{assets::handmade}}")).toContain(
    "agent-asset://self/handmade/新表情"
  );
  expect(await expand("{{assets::full::desc}}")).toContain("雨夜.v2：夜景");
  const batch = await processor.processBatch(
    ["{{assets}}", "{{assets::default}}"],
    context
  );
  expect(batch.outputs.join("\n").match(/agent-asset:\/\//g)).toHaveLength(1);
  expect(batch.outputs[1]).toContain("遗失分组");
});
