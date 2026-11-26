// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import {
  speedReadings,
  type SpeedAttempt,
} from "../../shared/runtime/speed-statistics";

const sample: SpeedAttempt = {
  status: "succeeded",
  target: { profileId: "fixture" },
  streaming: true,
  startedAt: 0,
  durationMs: 2500,
  firstOutputMs: 2000,
  usage: { input: 0, output: 32, reasoning: null, cacheRead: 0 },
  speed: { offsetMs: 0, mayHideReasoning: false, reasoningObserved: false },
};
it("uses the unrounded duration and output count to decide which generation rates enter the median", () => {
  expect(speedReadings(sample)).toMatchObject({
    generation: 64,
    exclusion: null,
  });
  expect(speedReadings({ ...sample, durationMs: 2499 })).toMatchObject({
    exclusion: "short-duration",
  });
  expect(
    speedReadings({ ...sample, usage: { ...sample.usage!, output: 31 } })
  ).toMatchObject({ exclusion: "few-tokens" });
});
it("keeps non-streaming, missing and independently reported reasoning usage distinct", () => {
  expect(speedReadings({ ...sample, streaming: false })).toMatchObject({
    firstOutputMs: null,
    generation: null,
    requestRate: 12.8,
  });
  expect(speedReadings({ ...sample, usage: undefined })).toMatchObject({
    firstOutputMs: 2000,
    generation: null,
    requestRate: null,
  });
  expect(
    speedReadings({
      ...sample,
      speed: { ...sample.speed!, mayHideReasoning: true },
    })
  ).toMatchObject({ generation: null });
  const separate = {
    ...sample,
    usage: {
      ...sample.usage!,
      output: 32,
      reasoning: 100,
      reportedFields: { candidatesTokenCount: 32 },
    },
  };
  expect(speedReadings(separate)).toMatchObject({
    generation: 64,
    totalOutput: 132,
  });
  expect(
    speedReadings({
      ...separate,
      speed: { ...sample.speed!, reasoningObserved: true },
    })
  ).toMatchObject({ generation: 264 });
});
