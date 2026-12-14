// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { registerCoreMacros } from "@/backend/chat/macro-engine/macros/core";
import { buildMacroContext } from "../../core/context-utils/macro";
import { MacroProcessor } from "../MacroProcessor";
import { getMacroRegistry } from "../MacroRegistry";

it("resolves each user fallback independently and preserves explicit names, including User", async () => {
  registerCoreMacros(getMacroRegistry());
  const processor = new MacroProcessor();
  const expand = async (name?: string) => {
    const context = buildMacroContext({
      userProfile:
        name === undefined
          ? undefined
          : {
              id: "profile",
              name,
              content: "",
              createdAt: "2026-12-15",
            },
    });
    return (
      await processor.process(
        "{{user}} / {{user::主人}} / {{ user :: 朋友 }}",
        context,
        { silent: true }
      )
    ).output;
  };
  expect(await expand()).toBe("User / 主人 / 朋友");
  expect(await expand("  ")).toBe("User / 主人 / 朋友");
  expect(await expand("阿青")).toBe("阿青 / 阿青 / 阿青");
  expect(await expand("User")).toBe("User / User / User");
  expect(MacroProcessor.validateMacro("user").valid).toBe(true);
  expect(MacroProcessor.validateMacro("user::主人").valid).toBe(true);
  expect(MacroProcessor.validateMacro("user::主人::朋友").valid).toBe(false);
});
