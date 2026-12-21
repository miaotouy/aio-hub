/**
 * Prevents a failed transcription fallback from sending an unsupported binary
 * attachment to the chat model. If the model needs transcription, the source
 * media cannot be represented safely after a terminal transcription failure.
 */
export function shouldUseFailedTranscriptionFallback(
  status: string,
  requiresTranscription: boolean
): boolean {
  return status === "error" && requiresTranscription;
}
