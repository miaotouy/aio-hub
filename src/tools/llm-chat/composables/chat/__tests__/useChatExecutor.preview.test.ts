// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatVirtualAttachments } from "../../../utils/virtualAttachments";
import type { ChatSessionDetail } from "../../../types";
import type { PipelineContext } from "../../../types/pipeline";

const mocks = vi.hoisted(() => ({
  calculateMessageTokens: vi.fn(async () => ({ count: 1234 })),
  addTask: vi.fn(),
  preview: vi.fn(),
  cancel: vi.fn(async () => true),
  flush: vi.fn(async (_id: string) => {}),
  executePipeline: vi.fn(async (context: PipelineContext) => {
    context.messages = [{ role: "user", content: "preview content" }];
  }),
  settings: {
    modelPreferences: { defaultModel: "" },
    requestSettings: {
      longImageSlicing: {
        enabled: false,
        aspectRatioThreshold: 3,
        minCutHeight: 680,
      },
    },
    transcription: {
      enabled: true,
      strategy: "smart",
      forceTranscriptionAfter: 1,
    },
  },
  agent: {
    id: "agent",
    repositoryRevision: 7,
    profileId: "profile",
    modelId: "model",
    parameters: {},
  },
}));

vi.mock("../../ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: { value: "agent" } }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({
    getAgentById: () => mocks.agent,
    getAgentConfig: () => mocks.agent,
  }),
}));
vi.mock("../../../stores/userProfileStore", () => ({
  useUserProfileStore: () => ({ getEffectiveProfile: () => undefined }),
}));
vi.mock("../../settings/useChatSettings", () => ({
  useChatSettings: () => ({ settings: { value: mocks.settings } }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({
    profiles: { value: [] },
    getProfileById: () => undefined,
  }),
}));
vi.mock("../../../stores/llmChatStore", () => ({
  useLlmChatStore: () => ({
    sessionIndexMap: new Map([["session", { id: "session" }]]),
  }),
}));
vi.mock("../../session/useNodeManager", () => ({
  useNodeManager: () => ({
    getNodePath: (session: ChatSessionDetail) => Object.values(session.nodes),
  }),
}));
vi.mock("../../../stores/contextPipelineStore", () => ({
  useContextPipelineStore: () => ({ executePipeline: mocks.executePipeline }),
}));
vi.mock("@/tools/transcription/transcription.registry", () => ({
  transcriptionRegistry: { addTask: mocks.addTask },
}));
vi.mock("@/tools/transcription/stores/transcriptionStore", () => ({
  useTranscriptionStore: () => ({ getTaskByAssetId: () => undefined }),
}));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: { getAssetById: async () => undefined },
}));
vi.mock("@/tools/transcription/engines/base", () => ({
  saveTranscriptionResult: vi.fn(),
}));
vi.mock("../../ui/useAnchorRegistry", () => ({
  useAnchorRegistry: () => ({ getAvailableAnchors: () => [] }),
}));
vi.mock("@/tools/st-worldbook-manager/stores/worldbookStore", () => ({
  useWorldbookStore: () => ({}),
}));
vi.mock("@/tools/token-calculator/token-calculator.registry", () => ({
  tokenCalculatorService: {
    calculateMessageTokens: mocks.calculateMessageTokens,
    createScope: () => ({
      calculateMessageTokens: async () => ({ count: 17 }),
    }),
  },
}));
vi.mock("../../../core/context-utils/preview-builder", () => ({
  buildPreviewDataFromContext: async () => ({ statistics: {} }),
}));
vi.mock("../../../core/context-utils/attachment-resolver", () => ({
  resolveAttachmentsBatch: vi.fn(),
  getTranscriptionAsset: async (asset: unknown) => asset,
}));
vi.mock("@/tools/vcp-connector/stores/vcpConnectorStore", () => ({
  useVcpStore: () => ({ config: { wsUrl: "" } }),
}));
vi.mock("../useToolCallOrchestrator", () => ({
  useToolCallOrchestrator: vi.fn(),
}));

vi.mock("@/services/backend-chat-context-client", () => ({
  backendChatContextClient: { preview: mocks.preview, cancel: mocks.cancel },
}));
vi.mock("../../storage/useChatStorageSeparated", () => ({
  useChatStorageSeparated: () => ({ flushSession: mocks.flush }),
}));
import { useChatExecutor } from "../useChatExecutor";

describe("context preview command boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.preview.mockReset();
  });
  const session = {
    id: "session",
    repositoryRevision: 3,
    nodes: { user: { id: "user", role: "user", content: "local text" } },
  } as unknown as ChatSessionDetail;
  it("flushes the saved session before forwarding identities and transient raw input", async () => {
    const response = {
      finalMessages: [{ role: "user", content: "backend projection" }],
      statistics: { totalTokenCount: 17 },
    };
    mocks.preview.mockResolvedValue(response);
    const pendingInput = { text: "{{char}}", enableMacroParsing: true };
    const result = await useChatExecutor().getContextForPreview(
      session,
      "user",
      undefined,
      { temperature: 0.6 },
      { pendingInput, purpose: "statistics" }
    );
    expect(result).toBe(response);
    expect(mocks.flush).toHaveBeenCalledWith("session");
    expect(mocks.flush.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.preview.mock.invocationCallOrder[0]
    );
    expect(mocks.preview).toHaveBeenCalledWith({
      requestId: expect.any(String),
      sessionId: "session",
      targetNodeId: "user",
      expectedSessionRevision: 3,
      agent: { id: "agent", expectedRevision: 7 },
      parameterOverrides: { temperature: 0.6 },
      pendingInput,
      purpose: "statistics",
    });
    expect(mocks.executePipeline).not.toHaveBeenCalled();
    expect(mocks.addTask).not.toHaveBeenCalled();
  });
  it("cancels superseded requests and suppresses an older response even when cancellation loses the race", async () => {
    let resolve!: (value: unknown) => void;
    mocks.preview
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          })
      )
      .mockResolvedValueOnce({
        finalMessages: [],
        statistics: { totalTokenCount: 23 },
      });
    const executor = useChatExecutor();
    const old = executor.getContextForPreview(session, "user");
    await vi.waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(1));
    const id = mocks.preview.mock.calls[0][0].requestId;
    const current = await executor.getContextForPreview(session, "user");
    resolve({ finalMessages: [], statistics: { totalTokenCount: 1 } });
    expect(await old).toBeNull();
    expect(current?.statistics.totalTokenCount).toBe(23);
    expect(mocks.cancel).toHaveBeenCalledWith(id);
  });
  it("skips a superseded request still waiting for a save and propagates save failures", async () => {
    let release!: () => void;
    mocks.flush.mockImplementationOnce(
      () =>
        new Promise<void>((r) => {
          release = r;
        })
    );
    mocks.preview.mockResolvedValue({ statistics: { totalTokenCount: 1 } });
    const executor = useChatExecutor();
    const old = executor.getContextForPreview(session, "user");
    await executor.getContextForPreview(session, "user");
    release();
    expect(await old).toBeNull();
    expect(mocks.preview).toHaveBeenCalledTimes(1);
    mocks.flush.mockRejectedValueOnce(new Error("save conflict"));
    await expect(
      executor.getContextForPreview(session, "user")
    ).rejects.toThrow("save conflict");
    expect(mocks.preview).toHaveBeenCalledTimes(1);
  });
});

// Protect send-time message statistics, including attachment-only user messages.
describe("user message text-attachment token accounting", () => {
  it.each(["问题", ""])(
    "counts attached text and its request wrapper with content %j",
    async (content) => {
      mocks.calculateMessageTokens.mockClear();
      const node = {
        id: "user",
        role: "user",
        content,
        virtualAttachments: [
          {
            id: "text",
            kind: "text",
            title: "材料",
            text: "正文".repeat(2000),
          },
        ],
      };
      const session = {
        id: "session",
        nodes: { user: node },
      } as unknown as ChatSessionDetail;
      await useChatExecutor().calculateUserMessageTokens(
        session.nodes.user,
        session,
        content,
        "model"
      );
      expect(mocks.calculateMessageTokens).toHaveBeenCalledWith(
        content +
          formatVirtualAttachments(session.nodes.user.virtualAttachments),
        "model",
        [],
        undefined
      );
      expect(session.nodes.user.metadata?.contentTokens).toBe(1234);
    }
  );
});
