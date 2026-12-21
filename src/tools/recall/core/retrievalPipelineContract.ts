// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");

import type { RecallPresetSummary } from "../../../shared/recall/types/pipeline";

export const RECALL_PIPELINE_ALGORITHM_VERSIONS = {
  algorithmic: "recall-pipeline-algorithmic-v2",
  comprehensive: "recall-pipeline-comprehensive-v3",
} as const;

const LIMIT_OVERRIDE = {
  key: "limit",
  schema: {
    type: "integer",
    minimum: 1,
    maximum: 100,
    default: 6,
    scope: "finalize",
  },
} as const;

export const RECALL_BUILTIN_PRESETS: readonly RecallPresetSummary[] = [
  {
    id: "algorithmic",
    displayName: "算法召回",
    description: "离线可用的关键词与字面信号召回",
    visibility: "product",
    stability: "stable",
    algorithmVersion: RECALL_PIPELINE_ALGORITHM_VERSIONS.algorithmic,
    allowedOverrides: [LIMIT_OVERRIDE],
  },
  {
    id: "comprehensive",
    displayName: "综合召回",
    description: "融合字面、内容向量和标签图信号的召回",
    visibility: "product",
    stability: "stable",
    algorithmVersion: RECALL_PIPELINE_ALGORITHM_VERSIONS.comprehensive,
    allowedOverrides: [LIMIT_OVERRIDE],
  },
] as const;
