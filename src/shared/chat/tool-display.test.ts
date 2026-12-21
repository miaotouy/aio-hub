// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import {
  resolveToolDisplay,
  toolDisplayPreferences,
  type ToolDisplayContext,
} from "./tool-display";

const diary = {
  kind: "record",
  toolId: "vcp:DailyNote",
  methodName: "create",
} as const;
const tool = { kind: "tool", toolId: "reader", methodName: "read" } as const;

describe("tool and record display defaults", () => {
  it.each([true, false])(
    "keeps the legacy value %s local to ordinary details",
    (defaultToolCallCollapsed) => {
      const context = {
        agent: toolDisplayPreferences({ defaultToolCallCollapsed }),
      };
      expect(resolveToolDisplay(context, tool).collapsed).toBe(
        defaultToolCallCollapsed
      );
      expect(
        resolveToolDisplay(context, { ...diary, writing: true }).collapsed
      ).toBe(false);
      expect(resolveToolDisplay(context, diary).collapsed).toBe(false);
    }
  );
  it("uses exact method, tool and category choices independently in one batch", () => {
    const context: ToolDisplayContext = {
      global: { tool: "expanded", record: "expanded" },
      agent: {
        record: "collapsed",
        tools: {
          "vcp:DailyNote": { mode: "expanded", methods: { create: "writing" } },
          "recall-basic": { mode: "writing" },
        },
      },
    };
    expect(
      resolveToolDisplay(context, { ...diary, writing: true }).collapsed
    ).toBe(false);
    expect(resolveToolDisplay(context, diary).collapsed).toBe(true);
    expect(
      resolveToolDisplay(context, { ...diary, methodName: "update" }).collapsed
    ).toBe(false);
    expect(
      resolveToolDisplay(context, { ...diary, toolId: "other" }).collapsed
    ).toBe(true);
    expect(
      resolveToolDisplay(context, { ...tool, toolId: "recall-basic" }).collapsed
    ).toBe(false);
    expect(
      resolveToolDisplay({ global: context.global }, diary).collapsed
    ).toBe(false);
  });
  it("shows a failure reason by default and honors an explicit failure policy", () => {
    for (const target of [diary, tool]) {
      const failed = { ...target, failed: true };
      expect(resolveToolDisplay(undefined, failed)).toEqual({
        showError: true,
        collapsed: true,
      });
      expect(
        resolveToolDisplay({ global: { failure: "expanded" } }, failed)
          .collapsed
      ).toBe(false);
      expect(
        resolveToolDisplay(
          { global: { failure: "expanded" }, agent: { failure: "collapsed" } },
          failed
        )
      ).toEqual({ collapsed: true, showError: false });
    }
  });
});
