// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

import { expect, it } from "vitest";
import {
  RECALL_PIPELINE_CONTRACT_VERSION,
  isCurrentRecallPipelineResponse,
} from "../../../../shared/recall/types/pipeline";
import fixture from "../../__fixtures__/recall-pipeline-contract-v1.json";
import { RECALL_BUILTIN_PRESETS } from "../retrievalPipelineContract";

it("matches the built-in presets against the shared Rust wire fixture", () => {
  expect(fixture.contractVersion).toBe(RECALL_PIPELINE_CONTRACT_VERSION);
  expect(RECALL_BUILTIN_PRESETS).toEqual(fixture.presetSummaries);
});

it("rejects late responses when either run identity component changed", () => {
  const active = { runId: "run-2", configHash: "hash-b" };
  expect(isCurrentRecallPipelineResponse(active, active)).toBe(true);
  expect(
    isCurrentRecallPipelineResponse(active, {
      runId: "run-1",
      configHash: "hash-b",
    })
  ).toBe(false);
  expect(
    isCurrentRecallPipelineResponse(active, {
      runId: "run-2",
      configHash: "hash-a",
    })
  ).toBe(false);
  expect(isCurrentRecallPipelineResponse(null, active)).toBe(false);
});
