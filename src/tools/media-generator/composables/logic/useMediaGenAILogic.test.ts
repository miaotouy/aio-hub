// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { ModelCapabilities } from "@/types/llm-profiles";
import type { MediaMessage } from "../../types";
import { TOPIC_TITLE_TOOL_NAME } from "@/shared/chat/topic-naming-utils";
import {
  DEFAULT_MEDIA_GENERATOR_SETTINGS,
  normalizeTopicNamingConfig,
} from "../../config";
import { useMediaGenAILogic } from "./useMediaGenAILogic";

const mocks = vi.hoisted(() => ({
  sendRequest: vi.fn(),
  getProfileById: vi.fn(),
  getNodePath: vi.fn(),
}));
vi.mock("@/composables/useLlmRequest", () => ({
  useLlmRequest: () => ({ sendRequest: mocks.sendRequest }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    getProfileById: mocks.getProfileById,
    isLoaded: { value: true },
  }),
}));
vi.mock("../useNodeManager", () => ({
  useNodeManager: () => ({ getNodePath: mocks.getNodePath }),
}));
vi.mock("@/tools/rich-text-renderer/stores/store", () => ({
  useRichTextRendererStore: () => ({ llmThinkRules: [] }),
}));
vi.mock("@/components/common/LlmModelSelector.vue", () => ({ default: {} }));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

let profileIndex = 0;
function fixture(capabilities: ModelCapabilities = { toolUse: true }) {
  const settings = ref(structuredClone(DEFAULT_MEDIA_GENERATOR_SETTINGS));
  settings.value.topicNaming.modelCombo = `profile-${++profileIndex}:media:model`;
  const model = {
    id: "media:model",
    capabilities,
    tokenLimits: { output: 131072 },
  };
  mocks.getProfileById.mockReturnValue({ type: "new-api", models: [model] });
  mocks.getNodePath.mockReturnValue([
    { role: "user", content: [{ type: "text", text: "画一只戴帽子的猫" }] },
  ]);
  const updateSessionName = vi.fn().mockResolvedValue(undefined);
  const logic = useMediaGenAILogic({
    settings,
    nodes: ref<Record<string, MediaMessage>>({}),
    activeLeafId: ref("user"),
    updateSessionName,
  });
  return {
    settings,
    model,
    updateSessionName,
    logic,
    generate: () => logic.generateSessionName("session", "默认生成会话"),
  };
}

const toolReply = (title: string) => ({
  content: "",
  finishReason: "tool_calls",
  toolCalls: [
    {
      id: "title",
      type: "function",
      function: {
        name: TOPIC_TITLE_TOOL_NAME,
        arguments: JSON.stringify({ title }),
      },
    },
  ],
});

beforeEach(() => vi.clearAllMocks());

describe("media session naming", () => {
  it("upgrades the legacy 40 token budget and retains custom settings", () => {
    expect(normalizeTopicNamingConfig({ maxTokens: 40 })).toMatchObject({
      maxTokens: 4096,
      thinkingTokenReserve: 4096,
      disableThinking: true,
    });
    expect(
      normalizeTopicNamingConfig({
        maxTokens: 16384,
        thinkingTokenReserve: 8192,
        disableThinking: false,
      })
    ).toMatchObject({
      maxTokens: 16384,
      thinkingTokenReserve: 8192,
      disableThinking: false,
    });
  });

  it("requests a tool title with the full default budget and saves a tool-only response", async () => {
    const f = fixture({
      toolUse: true,
      thinking: true,
      thinkingConfigType: "effort",
    });
    mocks.sendRequest.mockResolvedValue(toolReply("戴帽子的猫"));
    await f.generate();
    expect(mocks.sendRequest).toHaveBeenCalledOnce();
    expect(mocks.sendRequest.mock.calls[0][0]).toMatchObject({
      modelId: "media:model",
      maxTokens: 4096,
      thinkingEnabled: false,
      toolChoice: {
        type: "function",
        function: { name: TOPIC_TITLE_TOOL_NAME },
      },
    });
    expect(f.updateSessionName).toHaveBeenCalledWith("session", "戴帽子的猫");
    expect(f.logic.isNaming.value).toBe(false);
  });

  it("adds the reasoning reserve after a thinking-only truncated response", async () => {
    const f = fixture({
      toolUse: true,
      thinking: true,
      thinkingConfigType: "budget",
    });
    f.settings.value.topicNaming.maxTokens = 40;
    mocks.sendRequest
      .mockResolvedValueOnce({
        content: "",
        reasoningContent: "思考标题",
        finishReason: "length",
      })
      .mockResolvedValueOnce(toolReply("猫咪肖像"));
    await f.generate();
    expect(
      mocks.sendRequest.mock.calls.map(([request]) => request.maxTokens)
    ).toEqual([4096, 8192]);
    expect(mocks.sendRequest.mock.calls[1][0].thinkingEnabled).toBe(false);
    expect(f.updateSessionName).toHaveBeenCalledWith("session", "猫咪肖像");
  });

  it("falls back from rejected tools to JSON and then text", async () => {
    const f = fixture({ toolUse: true, jsonOutput: true, thinking: true });
    mocks.sendRequest
      .mockRejectedValueOnce(new Error("tool_choice is not supported"))
      .mockRejectedValueOnce(new Error("response_format is not supported"))
      .mockResolvedValueOnce({ content: "<think>先想想</think>\n猫咪肖像" });
    await f.generate();
    expect(mocks.sendRequest).toHaveBeenCalledTimes(3);
    expect(mocks.sendRequest.mock.calls[1][0].responseFormat).toEqual({
      type: "json_object",
    });
    expect(mocks.sendRequest.mock.calls[2][0].responseFormat).toBeUndefined();
    expect(f.updateSessionName).toHaveBeenCalledWith("session", "猫咪肖像");
  });

  it("uses JSON directly for a model without tools", async () => {
    const f = fixture({ jsonOutput: true });
    mocks.sendRequest.mockResolvedValue({ content: '{"title":"猫咪肖像"}' });
    await f.generate();
    expect(mocks.sendRequest.mock.calls[0][0].responseFormat).toEqual({
      type: "json_object",
    });
    expect(f.updateSessionName).toHaveBeenCalledWith("session", "猫咪肖像");
  });

  it.each([6000, 262144])(
    "caps the combined reasoning budget against model output %s",
    async (output) => {
      const f = fixture({
        toolUse: true,
        thinking: true,
        thinkingConfigType: "effort",
      });
      f.model.tokenLimits.output = output;
      f.settings.value.topicNaming.maxTokens = 131072;
      f.settings.value.topicNaming.disableThinking = false;
      mocks.sendRequest.mockResolvedValue(toolReply("猫咪肖像"));
      await f.generate();
      expect(mocks.sendRequest.mock.calls[0][0].maxTokens).toBe(
        Math.min(131072, output)
      );
    }
  );
});
