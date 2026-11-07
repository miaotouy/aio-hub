// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect, vi } from "vitest";
import { completeChatInput } from "../inputCompletion";
const complete = vi.hoisted(() => vi.fn(async () => " completion"));
vi.mock("@/services/backend-chat-input-client", () => ({
  backendChatInputClient: { complete },
}));
vi.mock("../../composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: { value: "selected-agent" } }),
}));
it("uses saved Agent identity for a partial choice and a complete explicit model independently", async () => {
  await completeChatInput("draft", { modelId: "temporary" }, "first");
  expect(complete).toHaveBeenLastCalledWith({
    requestId: "first",
    text: "draft",
    agent: { id: "selected-agent" },
    modelOverride: { modelId: "temporary" },
  });
  await completeChatInput(
    "draft",
    { profileId: "other", modelId: "temporary" },
    "second"
  );
  expect(complete).toHaveBeenLastCalledWith({
    requestId: "second",
    text: "draft",
    modelOverride: { profileId: "other", modelId: "temporary" },
  });
});
