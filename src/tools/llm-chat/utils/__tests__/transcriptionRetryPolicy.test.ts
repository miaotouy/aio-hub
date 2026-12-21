import { describe, expect, it } from "vitest";
import { shouldUseFailedTranscriptionFallback } from "../../../../shared/chat/transcription-retry-policy";

describe("shouldUseFailedTranscriptionFallback", () => {
  it("replaces an unsupported attachment after transcription fails", () => {
    expect(shouldUseFailedTranscriptionFallback("error", true)).toBe(true);
  });

  it("keeps source media when the chat model supports it natively", () => {
    expect(shouldUseFailedTranscriptionFallback("error", false)).toBe(false);
  });
});
