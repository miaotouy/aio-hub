// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createConfigManager } from "@/utils/configManager";
import type { GenerationSubmission } from "../../services/generationSubmissionQueue";
/** Each commanding window has an independent outbox; component companions proxy to its owner. */
export function createGenerationSubmissionStorage(windowLabel: string) {
  const config = createConfigManager<{
    version: string;
    entries: GenerationSubmission[];
  }>({
    moduleName: "llm-chat",
    fileName: `generation-submissions-${encodeURIComponent(windowLabel)}.json`,
    version: "1.0.0",
    createDefault: () => ({ version: "1.0.0", entries: [] }),
  });
  return {
    load: async () => (await config.load({ throwOnError: true })).entries,
    save: (entries: GenerationSubmission[]) =>
      config.save({ version: "1.0.0", entries }),
  };
}
