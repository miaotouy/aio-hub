// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { getContextTokenCalculator } from "./token-calculator";
import { tokenCalculatorEngine } from "../../../token-calculator/composables/useTokenCalculator";
import { resolveAttachmentsBatch } from "./attachment-resolver";
import { assetManagerEngine } from "../../../../composables/useAssetManager";
import { useTranscriptionManager } from "../../composables/features/useTranscriptionManager";
import { createPreviewBuilder } from "../../../../backend/chat/context-utils/preview-runtime";
export const buildPreviewDataFromContext = (
  context: import("../../../../shared/chat/pipeline/types").PipelineContext
) =>
  createPreviewBuilder({
    getContextTokenCalculator,
    resolveAttachmentsBatch,
    getAssetById: (id) => assetManagerEngine.getAssetById(id),
    transcription: useTranscriptionManager(),
    media: tokenCalculatorEngine,
  }).buildPreviewDataFromContext(context);
