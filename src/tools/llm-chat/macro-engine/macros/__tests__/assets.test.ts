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
      {
        id: "新表情",
        group: "handmade",
        type: "image",
        description: "收藏图片的详细说明",
      },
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

it("lists collection names by default and keeps descriptions available by group", async () => {
  registerAssetMacros(getMacroRegistry());
  const processor = new MacroProcessor();
  const context = createMacroContext({ agent: role });
  const expand = async (text: string) =>
    (await processor.process(text, context, { silent: true })).output;
  const compact = await expand("{{assets}}");
  expect(compact).toContain("[self/handmade · 图片]\n新表情");
  expect(compact).not.toContain("收藏图片的详细说明");
  const all = await expand("{{assets::::full}}");
  expect(all).toContain("agent-asset://self/default/遗失分组");
  expect(all).toContain("agent-asset://self/full/雨夜.v2");
  expect(all).toContain(
    "agent-asset://self/handmade/新表情：收藏图片的详细说明"
  );
  const descriptions = await expand("{{assets::::desc}}");
  expect(descriptions).toContain(
    "[self/handmade · 图片]\n- 新表情：收藏图片的详细说明"
  );
  expect(await expand("{{assets::handmade}}")).toContain(
    "agent-asset://self/handmade/新表情"
  );
  expect(await expand("{{assets::handmade::desc}}")).toContain(
    "新表情：收藏图片的详细说明"
  );
  expect(await expand("{{assets::full::desc}}")).toContain("雨夜.v2：夜景");
  const batch = await processor.processBatch(
    ["{{assets}}", "{{assets::default}}"],
    context
  );
  expect(batch.outputs.join("\n").match(/agent-asset:\/\//g)).toHaveLength(1);
  expect(batch.outputs[1]).toContain("遗失分组");
});

it("lists and expands external groups within their grants", async () => {
  const library: ChatAgent = {
    ...role,
    id: "library",
    shortId: "abc12345",
    name: "外库",
    assets: role.assets!.map((asset) => ({ ...asset, id: `外库${asset.id}` })),
  };
  const viewer = {
    ...role,
    assetLibraries: [{ agentId: library.id, groupIds: ["handmade", "full"] }],
  };
  const agents = new Map([viewer, library].map((agent) => [agent.id, agent]));
  registerAssetMacros(getMacroRegistry(), async (id) => agents.get(id));
  const processor = new MacroProcessor();
  const context = createMacroContext({ agent: viewer });
  const expand = async (text: string) =>
    (await processor.process(text, context, { silent: true })).output;
  const compact = await expand("{{assets}}");
  expect(compact).toContain("[abc12345/full · 图片]\n外库雨夜.v2");
  expect(compact).toContain("可查询：abc12345/handmade");
  expect(compact).not.toContain("外库笑声");
  const descriptions = await expand("{{assets::handmade::desc}}");
  expect(descriptions).toContain(
    "[abc12345/handmade · 图片]\n- 外库新表情：收藏图片的详细说明"
  );
});
