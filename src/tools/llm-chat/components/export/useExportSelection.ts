// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, type Ref } from "vue";
import { dialogueMessage } from "@/shared/chat/reading-content";
import { includesReadingStep } from "@/shared/chat/reading-steps";
import type { StepMode } from "@/shared/chat/export-roles";
import type { ChatMessageNode } from "@/shared/chat/types/message";
import { useMessageSelection } from "../screenshot/useMessageSelection";

export function useExportSelection(
  source: () => ChatMessageNode[],
  format: Ref<string>,
  bodyOnly: Ref<boolean>,
  stepMode: Ref<StepMode>,
  includeReasoning: Ref<boolean>
) {
  const messages = computed(source);
  return useMessageSelection(() => {
    const readingFormat = format.value;
    if (readingFormat !== "markdown" && readingFormat !== "text")
      return messages.value;
    if (bodyOnly.value)
      return messages.value.filter((node) =>
        dialogueMessage(node, { readingFormat })
      );
    return messages.value.filter((node) =>
      includesReadingStep(node, stepMode.value, includeReasoning.value)
    );
  });
}
