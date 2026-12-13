// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import {
  buildDiaryDirective,
  createVcpMemoryAnchor,
  planVcpMemoryMigration,
  scanDiaryDirectives,
} from "./memory";
import { getMessageText, textMessageParts } from "../chat/content";
import { mergeAgentModuleConfig } from "../agents/module-contributions";
import { PRESET_SOURCE_ANCHORS } from "../chat/anchors";

it("edits recognized diary syntax without dropping advanced modifiers", () => {
  const raw =
    "before\n《《{{agent}}日记本::RiverMemo::Time::Group::Truncate0.7::TimeDecay(30,0.2):1.5》》\n[[研究知识库::Rerank]]\n<<工作日记本::Last5>>\n{{{{agent}}的知识日记本::Last10}}\nafter";
  const entries = scanDiaryDirectives(raw);
  expect(
    entries.map((entry) =>
      buildDiaryDirective(
        entry.name,
        entry.mode,
        entry.multiplier,
        entry.modifiers
      )
    )
  ).toEqual(entries.map((entry) => entry.raw));
  expect(entries).toHaveLength(4);
});
it("migrates directive spans while preserving placement, conditions and surrounding role dividers", () => {
  const original = {
    ...createVcpMemoryAnchor(),
    type: "message",
    role: "system" as const,
    modelMatch: { enabled: true, patterns: [], profilePatterns: ["vcp"] },
    content: textMessageParts(
      "<<<[ROLE_DIVIDE_USER]>>>\n[系统通知]\n《《工作日记本::RiverMemo》》\n[[研究知识库::Time]]\n[系统通知结束]\n<<<[END_ROLE_DIVIDE_USER]>>>"
    ),
  };
  const plan = planVcpMemoryMigration(original)!;
  expect(plan.message.injectionStrategy).toEqual(original.injectionStrategy);
  expect(plan.message.modelMatch).toEqual(original.modelMatch);
  expect(plan.message.role).toBe("system");
  expect(
    getMessageText(plan.message).replace("{{vcp_memory}}", plan.directiveText)
  ).toBe(getMessageText(original));
  expect(original.type).toBe("message");
});
it("keeps existing source templates out of memory migration", () => {
  for (const type of [
    ...Object.values(PRESET_SOURCE_ANCHORS),
    "future:memory",
    "user_profile",
  ]) {
    const message = {
      ...createVcpMemoryAnchor(),
      type,
      role: "system" as const,
      content: textMessageParts("{{worldbook_entries}} 《《工作日记本》》"),
    };
    const before = structuredClone(message);
    expect(planVcpMemoryMigration(message)).toBeUndefined();
    expect(message).toEqual(before);
  }
  const legacy = {
    ...createVcpMemoryAnchor(),
    type: undefined,
    role: "system" as const,
    content: textMessageParts("《《工作日记本》》"),
  };
  expect(planVcpMemoryMigration(legacy)?.directiveText).toBe(
    "《《工作日记本》》"
  );
});
it("overrides complete module namespaces and retains disabled settings and unknown modules", () => {
  expect(
    mergeAgentModuleConfig(
      {
        "vcp-connector": { memory: { enabled: true, directiveText: "old" } },
        other: { future: [1, 2] },
      },
      { "vcp-connector": { memory: { enabled: false, directiveText: "new" } } }
    )
  ).toEqual({
    "vcp-connector": { memory: { enabled: false, directiveText: "new" } },
    other: { future: [1, 2] },
  });
});
