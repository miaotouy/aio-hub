// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { expect, it } from "vitest";
import { createMessageTokenCalculator } from "@/shared/tokenizers/message-token-calculator";

it("prices resized images while preserving text tokenizer provenance and calibration", async () => {
  const calculate = createMessageTokenCalculator(
    {
      getModel: () => undefined,
      media: {
        calculateImageTokens: (width) => width,
        calculateVideoTokens: () => 0,
        calculateAudioTokens: () => 0,
      },
    },
    async () => ({
      count: 7,
      rawCount: 3,
      isEstimated: true,
      tokenizerName: "gpt4o",
      tokenizerProfileId: "gpt4o",
      tokenizerConfidence: "estimated",
      appliedCalibration: { multiplier: 2, fixedOverhead: 1 },
    })
  );

  const image = [
    { type: "image" as const, metadata: { width: 2048, height: 1024 } },
  ];
  const [small, large] = await Promise.all([
    calculate("hello", "claude", image, { maxImageDimension: 512 }),
    calculate("hello", "claude", image, { maxImageDimension: 1024 }),
  ]);

  expect(small).toMatchObject({
    count: 519,
    textTokenCount: 7,
    imageTokenCount: 512,
    rawCount: 3,
    isEstimated: true,
    tokenizerProfileId: "gpt4o",
    tokenizerConfidence: "estimated",
    appliedCalibration: { multiplier: 2, fixedOverhead: 1 },
  });
  expect(large).toMatchObject({
    count: 1031,
    textTokenCount: 7,
    imageTokenCount: 1024,
  });
});
