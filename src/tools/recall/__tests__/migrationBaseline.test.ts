// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { beforeEach, describe, expect, it } from "vitest";
import baseline from "../__fixtures__/recall-migration-baseline-v1.json";
import { MacroRegistry } from "@/tools/llm-chat/macro-engine/MacroRegistry";
import { registerRecallMacros } from "@/backend/chat/macro-engine/macros/recall";
import { createRecallProcessors } from "@/backend/chat/pipeline/processors/recall-processor";

const bindings = baseline.agentBehavior.bindings.map((binding) => ({
  recallId: binding.kbId,
  recallName: binding.kbName,
  enabled: binding.enabled,
  when: binding.mode,
  whenParams: binding.modeParams,
  limit: binding.limit,
  minScore: binding.minScore,
}));

describe("Recall migration baseline - Agent and Chat behavior", () => {
  beforeEach(() => {
    MacroRegistry.getInstance().clear();
    registerRecallMacros(MacroRegistry.getInstance());
  });

  it("generates canonical Recall macros with stable collection IDs", async () => {
    const registry = MacroRegistry.getInstance();
    expect(registry.hasMacro("kb")).toBe(false);
    const output = await registry
      .getMacro("recall")!
      .execute(
        { agent: { recallConfig: { enabled: true, bindings } } } as any,
        []
      );
    expect(output).toContain(
      `collection=${encodeURIComponent(bindings[0].recallId)}`
    );
    expect(output).toContain("when=gate");
  });

  it("injects each migrated collection without a handwritten macro", async () => {
    const { recallProcessor } = createRecallProcessors({
      resolvePlaceholderRetrieval: async ({ recallId }) => ({
        activated: true,
        content: `Retrieved ${recallId}`,
        resultCount: 1,
      }),
    });
    const context = {
      agentConfig: {
        recallConfig: {
          enabled: true,
          autoInjectIfMacroMissing: true,
          bindings,
        },
        recallSettings: { defaultProfile: "semantic", enableCache: false },
      },
      messages: [
        {
          role: "system",
          content: "System prompt",
          sourceType: "agent_preset",
        },
        {
          role: "user",
          content: "Tell me about Rust migrations",
          sourceType: "session_history",
        },
      ],
      logs: [],
    } as any;
    await recallProcessor.execute(context);
    for (const binding of bindings) {
      expect(context.messages[0].content).toContain(
        `Retrieved ${binding.recallId}`
      );
    }
  });
});
