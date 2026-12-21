// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { ModelCapabilities } from "@/types/llm-profiles";
import type { GenerationSession } from "../../types";
import { TOPIC_TITLE_TOOL_NAME } from "@/shared/chat/topic-naming-utils";
import {
  DEFAULT_MEDIA_GENERATOR_SETTINGS,
  normalizeTopicNamingConfig,
} from "../../config";
import { createDefaultMediaTypeConfig } from "../../utils/mediaParameterDefaults";
import { useNodeManager } from "../useNodeManager";
import { useMediaGenAILogic } from "./useMediaGenAILogic";

const mocks = vi.hoisted(() => ({
  sendRequest: vi.fn(),
  getProfileById: vi.fn(),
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

const defaultName = "新生成会话";
const nodeManager = useNodeManager();

function createSession(id: string, prompt: string): GenerationSession {
  const now = new Date().toISOString();
  const root = nodeManager.createNode({
    role: "system",
    content: "Media Generation Root",
    parentId: null,
  });
  const user = nodeManager.createNode({
    role: "user",
    content: prompt,
    parentId: root.id,
  });
  root.childrenIds.push(user.id);
  return {
    id,
    name: defaultName,
    type: "media-gen",
    createdAt: now,
    updatedAt: now,
    taskCount: 1,
    generationConfig: {
      activeType: "image",
      includeContext: false,
      types: {
        image: createDefaultMediaTypeConfig("image"),
        video: createDefaultMediaTypeConfig("video"),
        speech: createDefaultMediaTypeConfig("speech"),
        music: createDefaultMediaTypeConfig("music"),
      },
    },
    nodes: { [root.id]: root, [user.id]: user },
    rootNodeId: root.id,
    activeLeafId: user.id,
  };
}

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
  const session = createSession("session", "画一只戴帽子的猫");
  const sessions = new Map([[session.id, session]]);
  const getSession = vi.fn(async (id: string) => sessions.get(id) ?? null);
  const updateSessionName = vi.fn(
    async (id: string, name: string, expectedName: string) => {
      const target = sessions.get(id);
      if (!target || target.name !== expectedName) return false;
      target.name = name;
      return true;
    }
  );
  const logic = useMediaGenAILogic({
    settings,
    getSession,
    updateSessionName,
  });
  return {
    settings,
    model,
    session,
    sessions,
    getSession,
    updateSessionName,
    logic,
    generate: () => logic.generateSessionName(session.id, defaultName),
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
afterEach(() => vi.useRealTimers());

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
    await expect(f.generate()).resolves.toBe(true);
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
    expect(f.updateSessionName).toHaveBeenCalledWith(
      "session",
      "戴帽子的猫",
      defaultName
    );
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
    expect(f.session.name).toBe("猫咪肖像");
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
    expect(f.session.name).toBe("猫咪肖像");
  });

  it("uses JSON directly for a model without tools", async () => {
    const f = fixture({ jsonOutput: true });
    mocks.sendRequest.mockResolvedValue({ content: '{"title":"猫咪肖像"}' });
    await f.generate();
    expect(mocks.sendRequest.mock.calls[0][0].responseFormat).toEqual({
      type: "json_object",
    });
    expect(f.session.name).toBe("猫咪肖像");
  });

  it("names an unopened session from its selected branch", async () => {
    const f = fixture();
    const target = createSession("unopened", "未选分支的沙漠");
    const selected = nodeManager.createNode({
      role: "user",
      content: "目标分支里的雪山",
      parentId: target.rootNodeId,
    });
    nodeManager.addNodeToSession(target, selected);
    target.activeLeafId = selected.id;
    f.sessions.set(target.id, target);
    mocks.sendRequest.mockResolvedValue(toolReply("雪山风景"));

    await expect(
      f.logic.generateSessionName(target.id, target.name)
    ).resolves.toBe(true);

    const [request] = mocks.sendRequest.mock.calls[0];
    expect(request.inspectorContext.sessionId).toBe(target.id);
    expect(request.messages[1].content).toContain("目标分支里的雪山");
    expect(request.messages[1].content).not.toContain("未选分支的沙漠");
    expect(request.messages[1].content).not.toContain("画一只戴帽子的猫");
    expect(target.name).toBe("雪山风景");
    expect(f.session.name).toBe(defaultName);
  });

  it("skips a session whose selected branch has no naming context", async () => {
    const f = fixture();
    f.session.activeLeafId = f.session.rootNodeId;

    await expect(f.generate()).resolves.toBe(false);
    expect(mocks.sendRequest).not.toHaveBeenCalled();
    expect(f.session.name).toBe(defaultName);
  });

  it.each([
    { content: "", finishReason: "stop" },
    { content: JSON.stringify({ title: defaultName }), finishReason: "stop" },
  ])("reports an unchanged title for response $content", async (response) => {
    const f = fixture();
    mocks.sendRequest.mockResolvedValue(response);

    await expect(f.generate()).resolves.toBe(false);
    expect(f.updateSessionName).not.toHaveBeenCalled();
  });

  it("preserves a manual rename made while the model is responding", async () => {
    const f = fixture();
    mocks.sendRequest.mockImplementationOnce(async () => {
      f.session.name = "手工标题";
      return toolReply("猫咪肖像");
    });

    await expect(f.generate()).resolves.toBe(false);
    expect(f.session.name).toBe("手工标题");
  });

  it.each(["request", "save"])(
    "reports a %s error and releases the naming state",
    async (step) => {
      const f = fixture();
      const error = new Error("命名请求或保存失败");
      mocks.sendRequest.mockResolvedValue(toolReply("猫咪肖像"));
      const failingOperation =
        step === "request" ? mocks.sendRequest : f.updateSessionName;
      failingOperation.mockRejectedValueOnce(error);

      await expect(f.generate()).rejects.toBe(error);
      expect(f.logic.isNaming.value).toBe(false);
      expect(f.session.name).toBe(defaultName);
    }
  );

  it("names the scheduled session after the delay", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const target = createSession("scheduled", "海边的灯塔");
    f.sessions.set(target.id, target);
    mocks.sendRequest.mockResolvedValue(toolReply("海边灯塔"));

    f.logic.scheduleAutoNaming(target.id, target.name, 1);
    await vi.advanceTimersByTimeAsync(1499);
    expect(mocks.sendRequest).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(mocks.sendRequest.mock.calls[0][0].messages[1].content).toContain(
      "海边的灯塔"
    );
    expect(target.name).toBe("海边灯塔");
    expect(f.session.name).toBe(defaultName);
  });

  it("only schedules after the configured message threshold", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.settings.value.topicNaming.autoTriggerThreshold = 2;

    f.logic.scheduleAutoNaming(f.session.id, f.session.name, 1);
    await vi.advanceTimersByTimeAsync(1500);

    expect(f.getSession).not.toHaveBeenCalled();
  });

  it.each([
    {
      reason: "the title changes",
      change(f: ReturnType<typeof fixture>) {
        f.session.name = "手工标题";
      },
    },
    {
      reason: "the session is deleted",
      change(f: ReturnType<typeof fixture>) {
        f.sessions.delete(f.session.id);
      },
    },
    {
      reason: "auto naming is disabled",
      change(f: ReturnType<typeof fixture>) {
        f.settings.value.enableAutoNaming = false;
      },
    },
    {
      reason: "the current branch falls below the threshold",
      change(f: ReturnType<typeof fixture>) {
        f.session.activeLeafId = f.session.rootNodeId;
      },
    },
  ])("skips scheduled naming when $reason", async ({ change }) => {
    vi.useFakeTimers();
    const f = fixture();

    f.logic.scheduleAutoNaming(f.session.id, f.session.name, 1);
    change(f);
    await vi.advanceTimersByTimeAsync(1500);

    expect(mocks.sendRequest).not.toHaveBeenCalled();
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
