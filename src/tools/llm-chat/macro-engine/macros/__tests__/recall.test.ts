// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

import { afterEach, describe, expect, it } from "vitest";
import { createMacroContext } from "../../../../../shared/chat/macros/context";
import { getMacroRegistry } from "../../MacroRegistry";
import { registerRecallMacros } from "../../../../../backend/chat/macro-engine/macros/recall";
import type { ChatAgent } from "@/shared/agents/types";

function context() {
  const agent = {
    recallConfig: {
      enabled: true,
      bindings: [
        {
          recallId: "collection/1",
          recallName: "Engineering",
          enabled: true,
          presetId: "algorithmic",
          profile: "semantic",
          limit: 4,
        },
      ],
    },
  } as ChatAgent;
  return createMacroContext({ agent });
}

describe("Recall macros", () => {
  const registry = getMacroRegistry();

  afterEach(() => registry.clear());

  it("uses named arguments and emits canonical placeholders", async () => {
    registerRecallMacros(registry);
    const macro = registry.getMacro("recall");

    expect(
      macro?.execute(context(), [
        "limit=8",
        "collection=collection%2F1",
        "profile=associative",
      ])
    ).toBe(
      "【recall::collection=collection%2F1::preset=algorithmic::profile=associative::limit=8】"
    );
  });

  it("rejects positional arguments instead of reviving the legacy protocol", () => {
    registerRecallMacros(registry);
    const macro = registry.getMacro("recall");

    expect(() => macro?.execute(context(), ["collection/1", "8"])).toThrow();
  });

  it("preserves the binding preset and reports it in the binding list", () => {
    registerRecallMacros(registry);

    expect(registry.getMacro("recall")?.execute(context(), undefined)).toBe(
      "【recall::collection=collection%2F1::preset=algorithmic::profile=semantic::limit=4】"
    );
    expect(registry.getMacro("recall_list")?.execute(context())).toContain(
      "preset=algorithmic"
    );
  });

  it("only inherits parameters from the selected trigger mode", () => {
    registerRecallMacros(registry);
    const macro = registry.getMacro("recall");
    const ctx = context();
    const [binding] = ctx.agent!.recallConfig!.bindings;
    binding.when = "static";
    binding.whenParams = ["all"];

    expect(macro?.execute(ctx, ["when=gate"])).toBe("");
    expect(macro?.execute(ctx, ["when=gate", "gate-tags=rust"])).toContain(
      "::when=gate::gate-tags=rust】"
    );
    expect(macro?.execute(ctx, ["when=turn"])).toContain(
      "::when=turn::every-turns=1】"
    );
    expect(macro?.execute(ctx, ["when=static"])).toContain(
      "::when=static::entries=all】"
    );
    const chosen = crypto.randomUUID();
    expect(macro?.execute(ctx, ["when=static", "entries=" + chosen])).toContain(
      "::when=static::entries=" + chosen + "】"
    );
  });
});
