// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmProfile } from "@/types/llm-profiles";
import sample from "./virtual-channel-count.mp3?inline";

// The general probe's "audio" means generation. Use the same single-profile
// draft client with a short synthetic recording (Flite, slt: "one two three").
export async function probeTranscriptionMember(input: {
  profile: LlmProfile;
  modelId: string;
  signal: AbortSignal;
}) {
  const started = performance.now();
  const { createDesktopChannelClient } =
    await import("@/services/desktop-channel-client");
  const response = await createDesktopChannelClient().sendProbeRequest(
    input.profile,
    {
      profileId: input.profile.id,
      modelId: input.modelId,
      signal: input.signal,
      timeout: 60_000,
      suppressErrorLog: true,
      transcriptionInput: {
        audio: {
          kind: "base64",
          data: sample,
          filename: "count.mp3",
          mediaType: "audio/mpeg",
        },
      },
    }
  );
  const text = response.transcription?.text.trim();
  return {
    success: !!text,
    responsePreview: text?.slice(0, 120),
    errorMessage: text ? undefined : "未收到转写文本，请检查语音转写模型和端点",
    totalMs: performance.now() - started,
    testedAt: Date.now(),
  };
}
