// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSessionDetail } from "../../../../shared/chat/session";
import { createChatContextPreview } from "../contextPreview";
const mocks = vi.hoisted(() => ({
  info: vi.fn(),
  draft: null as {
    index: { id: string; name: string };
    detail: ChatSessionDetail;
  } | null,
  preview: vi.fn(),
  cancel: vi.fn(async () => true),
  flush: vi.fn(async (_id: string) => {}),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    info: mocks.info,
    warn: vi.fn(),
    debug: vi.fn(),
  }),
}));
vi.mock("../../stores/llmChatStore", () => ({
  useLlmChatStore: () => ({ newSessionDraft: mocks.draft }),
}));
vi.mock("../../composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: { value: "agent" } }),
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: () => ({ repositoryRevision: 7 }) }),
}));
vi.mock("@/services/backend-chat-context-client", () => ({
  backendChatContextClient: { preview: mocks.preview, cancel: mocks.cancel },
}));
vi.mock("../../composables/storage/useChatStorageSeparated", () => ({
  useChatStorageSeparated: () => ({ flushSession: mocks.flush }),
}));
describe("context preview command boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.draft = null;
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
    const result = await createChatContextPreview()(
      session,
      "user",
      undefined,
      {
        parameterOverrides: { temperature: 0.6 },
        pendingInput,
      }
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
    });
  });
  it("uses the latest saved revisions for automatic statistics while keeping the selected branch and agent", async () => {
    mocks.preview.mockImplementation(async (command) => {
      if (
        command.expectedSessionRevision === 3 ||
        command.agent.expectedRevision === 7
      )
        throw new Error("会话或智能体刚刚更新");
      return { statistics: { totalTokenCount: 23 } };
    });
    const result = await createChatContextPreview()(session, "user", "agent", {
      purpose: "statistics",
    });
    expect(result?.statistics.totalTokenCount).toBe(23);
    expect(mocks.preview).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session",
        targetNodeId: "user",
        agent: { id: "agent" },
      })
    );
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
    const preview = createChatContextPreview();
    const old = preview(session, "user");
    await vi.waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(1));
    const id = mocks.preview.mock.calls[0][0].requestId;
    const current = await preview(session, "user");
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
    const preview = createChatContextPreview();
    const old = preview(session, "user");
    await preview(session, "user");
    release();
    expect(await old).toBeNull();
    expect(mocks.preview).toHaveBeenCalledTimes(1);
    mocks.flush.mockRejectedValueOnce(new Error("save conflict"));
    await expect(preview(session, "user")).rejects.toThrow("save conflict");
    expect(mocks.preview).toHaveBeenCalledTimes(1);
  });

  it("previews the current new-session draft without saving it as history", async () => {
    const draft = {
      id: "draft",
      rootNodeId: "root",
      activeLeafId: "root",
      nodes: { root: { id: "root", role: "system", content: "" } },
    } as unknown as ChatSessionDetail;
    mocks.draft = { index: { id: "draft", name: "New chat" }, detail: draft };
    mocks.preview.mockResolvedValue({
      finalMessages: [],
      statistics: { messageCount: 0, totalTokenCount: 0, totalCharCount: 0 },
      processorIds: ["async-task-processor"],
    });
    await createChatContextPreview()(draft, "root");
    expect(mocks.info).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        sessionId: "draft",
        targetNodeId: "root",
        messageCount: 0,
        totalTokens: 0,
        processors: ["async-task-processor"],
      })
    );
    expect(mocks.preview).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "draft",
        expectedSessionRevision: undefined,
        draft: { ...mocks.draft.index, ...draft },
      })
    );
  });
});
