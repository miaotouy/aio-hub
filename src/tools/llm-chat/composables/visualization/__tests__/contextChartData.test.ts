// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import type { ContextPreviewData } from "@/shared/chat/context";
import { buildContextChartGroups } from "../contextChartData";
import { layoutContextChart } from "../useContextChart";

function fixture(): ContextPreviewData {
  return {
    presetMessages: [
      {
        role: "system",
        content: "a",
        name: "身份",
        charCount: 60,
        tokenCount: 30,
        source: "agent_preset",
        index: 0,
      },
      {
        role: "user",
        content: "b",
        name: "指令",
        charCount: 40,
        tokenCount: 10,
        source: "agent_preset",
        index: 1,
      },
    ],
    chatHistory: [],
    finalMessages: [],
    statistics: {
      totalCharCount: 210,
      totalTokenCount: 100,
      presetMessagesCharCount: 100,
      presetMessagesTokenCount: 40,
      chatHistoryCharCount: 80,
      chatHistoryTokenCount: 50,
      nativeToolCharCount: 30,
      nativeToolTokenCount: 10,
      nativeToolTokenIsEstimated: true,
      messageCount: 3,
    },
    agentInfo: { id: "agent", profileId: "profile", modelId: "model" },
  };
}

describe("context chart data", () => {
  it("subdivides tools and individual history messages while preserving both units and content", () => {
    const data = fixture();
    data.nativeToolDeclarations = ["read", "write"].map((name) => ({
      type: "function" as const,
      function: {
        name,
        description: `${name}文件`,
        parameters: { type: "object", properties: {} },
      },
    }));
    data.nativeToolDetails = [
      { name: "read", tokenCount: 6, charCount: 18 },
      { name: "write", tokenCount: 4, charCount: 12 },
    ];
    data.chatHistory = [
      {
        role: "user",
        content: "问题正文",
        tokenCount: 20,
        charCount: 30,
        nodeId: "u",
        index: 0,
        source: "session_history",
      },
      {
        role: "assistant",
        content: "回复正文",
        tokenCount: 30,
        charCount: 50,
        nodeId: "a",
        index: 1,
        source: "session_history",
      },
    ];
    for (const mode of ["token", "char"] as const) {
      const groups = buildContextChartGroups(data, mode);
      for (const category of ["tools", "history"] as const) {
        const group = groups.find((group) => group.category === category)!;
        expect(group.children).toHaveLength(2);
        expect(group.children!.reduce((sum, item) => sum + item.value, 0)).toBe(
          group.value
        );
      }
      const history = groups.find((group) => group.category === "history")!;
      expect(
        history.details?.map((item) => [item.tokens, item.chars, item.content])
      ).toEqual([
        [20, 30, "问题正文"],
        [30, 50, "回复正文"],
      ]);
      expect(
        groups.find((group) => group.category === "tools")!.details![0]
      ).toMatchObject({ estimated: true, tokens: 6, chars: 18 });
    }
  });
  it.each([
    [1045, 220],
    [559, 220],
  ])(
    "keeps small tiles usable at %s × %s while preserving their actual counts",
    (width, height) => {
      const data = fixture();
      data.presetMessages = [
        28200, 3400, 1900, 1800, 1400, 1200, 850, 650, 360, 190, 50,
      ].map((value, index) => ({
        role: "system",
        content: "",
        source: "agent_preset",
        index,
        name: `预设 ${index}`,
        tokenCount: value,
        charCount: value * 2,
      }));
      Object.assign(data.statistics, {
        presetMessagesTokenCount: 40000,
        chatHistoryTokenCount: 50500,
        nativeToolTokenCount: 6300,
        postProcessingTokenCount: 1300,
        totalTokenCount: 98100,
      });
      const result = layoutContextChart(
        buildContextChartGroups(data, "token"),
        width,
        height
      );
      expect(result.enlarged).toBe(true);
      expect(
        result.tiles.every((tile) => tile.width >= 63.5 && tile.height >= 39.5)
      ).toBe(true);
      expect(result.tiles.reduce((sum, tile) => sum + tile.value, 0)).toBe(
        98100
      );
      const combined = result.tiles.find((tile) => tile.members);
      expect(combined?.members?.some((member) => member.value === 50)).toBe(
        true
      );
      expect(combined?.value).toBe(
        combined?.members?.reduce((sum, member) => sum + member.value, 0)
      );
      const processing = result.tiles.find(
        (tile) => tile.category === "processing"
      )!;
      expect(processing.percent).toBeCloseTo((1300 / 98100) * 100);
      expect(
        result.tiles.every(
          (tile) =>
            tile.x >= 0 &&
            tile.y >= 0 &&
            tile.x + tile.width <= width + 0.01 &&
            tile.y + tile.height <= height + 0.01
        )
      ).toBe(true);
    }
  );

  it("preserves category and leaf totals in each unit, including native declarations", () => {
    const data = fixture();
    const tokens = buildContextChartGroups(data, "token");
    const chars = buildContextChartGroups(data, "char");
    expect(tokens.reduce((sum, group) => sum + group.value, 0)).toBe(100);
    expect(chars.reduce((sum, group) => sum + group.value, 0)).toBe(210);
    expect(
      tokens
        .find((group) => group.category === "preset")
        ?.children?.map((item) => [item.name, item.value])
    ).toEqual([
      ["身份", 30],
      ["指令", 10],
    ]);
    expect(
      chars
        .find((group) => group.category === "preset")
        ?.children?.map((item) => item.value)
    ).toEqual([60, 40]);
    expect(tokens.find((group) => group.category === "tools")).toMatchObject({
      value: 10,
      estimated: true,
      chars: 30,
    });
  });

  it("keeps the category total when individual counts are incomplete", () => {
    const data = fixture();
    data.presetMessages[1].tokenCount = undefined;
    const group = buildContextChartGroups(data, "token").find(
      (item) => item.category === "preset"
    );
    expect(group?.value).toBe(40);
    expect(group?.children).toBeUndefined();
    expect(group?.details).toHaveLength(2);
    expect(group?.details?.[1].tokens).toBeUndefined();
    expect(
      buildContextChartGroups(data, "char").find(
        (item) => item.category === "preset"
      )?.children
    ).toHaveLength(2);
  });

  it("retains signed post-processing changes and distinguishes zero from unavailable counts", () => {
    const data = fixture();
    data.statistics.postProcessingTokenCount = -10;
    data.statistics.postProcessingCharCount = -20;
    data.statistics.nativeToolTokenCount = 0;
    data.statistics.chatHistoryTokenCount = undefined;
    const groups = buildContextChartGroups(data, "token");
    expect(groups.find((group) => group.category === "processing")?.value).toBe(
      -10
    );
    expect(groups.find((group) => group.category === "tools")?.tokens).toBe(0);
    expect(
      groups.find((group) => group.category === "history")?.tokens
    ).toBeUndefined();
    expect(
      buildContextChartGroups(
        {
          ...data,
          statistics: {
            totalCharCount: 0,
            presetMessagesCharCount: 0,
            chatHistoryCharCount: 0,
            messageCount: 0,
          },
        },
        "char"
      )
    ).toEqual([]);
  });
});
