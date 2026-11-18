// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { tokenLimiter } from "../token-limiter";
import type { PipelineContext } from "../../../../../shared/chat/pipeline/types";
import type { ProcessableMessage } from "../../../../../shared/chat/context";
import { getAttachmentBuffer } from "../../context-utils/attachment-binary";
import { loadImageFromBuffer } from "@/utils/imageProcessor";
import { planImageSlices } from "@/tools/smart-ocr/utils/imageSlicing";
import type { PipelineAttachment } from "../../../../../shared/chat/pipeline-attachment";
import type { LlmReasoningArtifact } from "@/llm-apis/common";
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ debug() {}, info() {}, warn() {} }),
}));
vi.mock("@/tools/token-calculator/token-calculator.registry", () => ({
  tokenCalculatorService: {
    createScope: () => ({
      calculateMessageTokens: async (
        text: string,
        _model: string,
        attachments: PipelineAttachment[] = []
      ) => ({
        count: text.length + attachments.length * 100,
      }),
    }),
  },
}));
vi.mock("../../context-utils/attachment-binary", () => ({
  getAttachmentBuffer: vi.fn(),
}));
vi.mock("@/utils/imageProcessor", async (original) => ({
  ...(await original<typeof import("@/utils/imageProcessor")>()),
  loadImageFromBuffer: vi.fn(),
}));
vi.mock("@/tools/smart-ocr/utils/imageSlicing", async (original) => ({
  ...(await original<typeof import("@/tools/smart-ocr/utils/imageSlicing")>()),
  planImageSlices: vi.fn(),
}));

const artifact: LlmReasoningArtifact = {
  provider: "openai",
  kind: "response.output_item",
  replayPolicy: "always",
  payload: { id: "reasoning" },
};
const history = (
  id: string,
  content: string,
  replay = false
): ProcessableMessage => ({
  role: "user",
  content,
  sourceType: "session_history",
  sourceId: id,
  ...(replay ? { reasoningArtifacts: [artifact] } : {}),
});
const preset = (id: string, content: string): ProcessableMessage => ({
  role: "system",
  content,
  sourceType: "agent_preset",
  sourceId: id,
});
function context(
  messages: ProcessableMessage[],
  budget: number,
  retainedCharacters = 0
) {
  return {
    messages,
    agentConfig: {
      modelId: "model",
      parameters: {
        contextManagement: {
          enabled: true,
          maxContextTokens: budget,
          retainedCharacters,
        },
      },
    },
    sharedData: new Map(),
    logs: [],
  } as unknown as PipelineContext;
}
describe("token limiter selection", () => {
  it("优先保留预设与最新历史，保持交错顺序和节省量", async () => {
    const ctx = context(
      [
        history("old", "12345"),
        preset("p1", "p"),
        history("latest", "1234"),
        preset("p2", "q"),
      ],
      10
    );
    await tokenLimiter.execute(ctx);
    expect(ctx.messages.map((m) => m.sourceId)).toEqual(["p1", "latest", "p2"]);
    expect(ctx.sharedData.get("tokenLimiterStats")).toMatchObject({
      finalHistoryCount: 1,
      presetTokens: 2,
      historyTokens: 4,
      savedTokens: 5,
      savedChars: 5,
      originalTotalChars: 11,
    });
  });
  it("truncates ordered content within a body block and drops an oversized native replay item as a unit", async () => {
    const suffix = "\n...(已截断)";
    const prior = history("old", "x".repeat(40), true);
    const candidate = history("partial", "");
    candidate.content = [
      { id: "a", type: "text", text: "ab" },
      { id: "r", type: "reasoning", text: "r" },
      { id: "b", type: "text", text: "c".repeat(30) },
      { id: "end", type: "reasoning", text: "after cutoff" },
    ];
    const ctx = context(
      [prior, candidate, preset("p", "p"), history("latest", "new")],
      8 + suffix.length,
      3
    );
    await tokenLimiter.execute(ctx);
    expect(ctx.messages.map((m) => m.sourceId)).toEqual([
      "partial",
      "p",
      "latest",
    ]);
    expect(ctx.messages[0].content).toEqual([
      { id: "a", type: "text", text: "ab" },
      { id: "r", type: "reasoning", text: "r" },
      { id: "b", type: "text", text: "c" + suffix },
    ]);
    expect(ctx.messages[0].reasoningContent).toBe("r");
    expect(prior.reasoningArtifacts).toEqual([artifact]);
    expect(ctx.sharedData.get("reasoningArtifactsDropped")).toEqual([
      expect.objectContaining({ sourceId: "old" }),
    ]);
  });
  it("预设耗尽预算时保留预设并记录历史回放丢弃", async () => {
    const p = preset("p", "long");
    const ctx = context([history("old", "xx", true), p], 2);
    await tokenLimiter.execute(ctx);
    expect(ctx.messages).toEqual([p]);
    expect(ctx.messages[0]).toBe(p);
    expect(ctx.sharedData.get("reasoningArtifactsDropped")).toEqual([
      expect.objectContaining({ sourceId: "old", artifactCount: 1 }),
    ]);
  });
});

// Two slices incur two media costs; counting the original as one would retain an over-budget message.
it("uses all long-image slices when selecting history under the token budget", async () => {
  const latest = history("latest", "new");
  latest._attachments = [
    {
      id: "budget-image",
      type: "image",
      name: "long.png",
      mimeType: "image/png",
      metadata: { width: 100, height: 1000 },
      source: { kind: "inline", base64: "", mimeType: "image/png" },
    },
  ];
  vi.mocked(getAttachmentBuffer).mockResolvedValue(new ArrayBuffer(1));
  vi.mocked(loadImageFromBuffer).mockResolvedValue({
    img: { naturalWidth: 100, naturalHeight: 1000 } as HTMLImageElement,
    cleanup: vi.fn(),
  });
  vi.mocked(planImageSlices).mockReturnValue({
    width: 100,
    height: 1000,
    lines: [],
    regions: [
      { startY: 0, endY: 500 },
      { startY: 500, endY: 1000 },
    ],
  });
  const ctx = context([history("old", "12345"), latest], 205);
  Object.assign(ctx, {
    settings: {
      requestSettings: {
        longImageSlicing: {
          enabled: true,
          aspectRatioThreshold: 3,
          minCutHeight: 200,
        },
      },
    },
  });
  await tokenLimiter.execute(ctx);
  expect(ctx.messages.map((message) => message.sourceId)).toEqual(["latest"]);
  expect(ctx.sharedData.get("tokenLimiterStats")).toMatchObject({
    historyTokens: 203,
    savedTokens: 5,
  });
  expect(latest._attachments).toHaveLength(1);
});
