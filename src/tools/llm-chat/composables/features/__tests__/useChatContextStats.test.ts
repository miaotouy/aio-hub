// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref, type EffectScope } from "vue";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../../shared/chat/session";
import type { ContextPreviewData } from "../../../../../shared/chat/context";

const probe = vi.hoisted(() => ({
  agentId: { value: "agent" },
  input: {
    temporaryModel: { value: null as unknown },
    temporaryThinking: { value: null },
  },
  calls: [] as Array<{
    session: string;
    leaf: string;
    resolve: (value: ContextPreviewData | null) => void;
    reject: (error: Error) => void;
  }>,
  preview: vi.fn(
    (detail: ChatSessionDetail, leaf: string) =>
      new Promise<ContextPreviewData | null>((resolve, reject) => {
        probe.calls.push({ session: detail.id, leaf, resolve, reject });
      })
  ),
}));
vi.mock("@/tools/llm-chat/composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: probe.agentId }),
}));
vi.mock("@/tools/llm-chat/services/contextPreview", () => ({
  createChatContextPreview: () => probe.preview,
}));
vi.mock("@/tools/agent-manager/stores/agentStore", () => ({
  useAgentStore: () => ({ getAgentById: () => ({ modelId: "fixture" }) }),
}));
vi.mock("@/tools/llm-chat/composables/input/useChatInputManager", () => ({
  useChatInputManager: () => probe.input,
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({ debug() {}, warn() {} }),
}));
import { useChatContextStats } from "../useChatContextStats";

let scope: EffectScope;
function fixture() {
  const index = ref({
    id: "A",
    name: "A",
    messageCount: 1,
    createdAt: "2026-10-28T00:00:00Z",
    updatedAt: "2026-10-28T00:00:00Z",
  } satisfies ChatSessionIndex);
  const detail = ref({ id: "A", activeLeafId: "a" } as ChatSessionDetail);
  const id = ref<string | null>("A");
  const generating = ref(false);
  const stats = scope.run(() =>
    useChatContextStats(index, detail, id, generating)
  )!;
  const project = (leaf: string, revision: number) => {
    detail.value.activeLeafId = leaf;
    detail.value.repositoryRevision = revision;
  };
  const select = (session: string) => {
    index.value = {
      ...index.value,
      id: session,
      updatedAt: "2026-10-28T00:00:01Z",
    };
    detail.value = {
      id: session,
      activeLeafId: session.toLowerCase(),
    } as ChatSessionDetail;
    id.value = session;
  };
  return { ...stats, select, generating, project };
}
function finish(index: number, count: number) {
  probe.calls[index].resolve({
    statistics: { totalTokenCount: count },
  } as ContextPreviewData);
}
beforeEach(() => {
  vi.useFakeTimers();
  probe.agentId = ref("agent");
  probe.calls = [];
  probe.preview.mockClear();
  probe.input = { temporaryModel: ref(null), temporaryThinking: ref(null) };
  scope = effectScope();
});
afterEach(() => {
  scope.stop();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("context statistics scheduling", () => {
  it("loads an initial count during generation and accepts it across loop checkpoints", async () => {
    const stats = fixture();
    stats.generating.value = true;
    stats.project("assistant", 1);
    await vi.advanceTimersByTimeAsync(2);
    expect(probe.calls).toHaveLength(1);
    stats.project("tool", 2);
    await vi.advanceTimersByTimeAsync(2);
    finish(0, 42);
    await vi.advanceTimersByTimeAsync(2);
    expect(stats.contextStats.value?.totalTokenCount).toBe(42);
    stats.project("next-assistant", 3);
    await vi.advanceTimersByTimeAsync(600);
    expect(stats.contextStats.value?.totalTokenCount).toBe(42);
    expect(probe.calls).toHaveLength(1);
  });
  it("刷新或重试时保留上次计数，重试成功后更新计数并移除错误", async () => {
    const stats = fixture();
    const first = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    finish(0, 42);
    await first;
    const failed = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    probe.calls[1].reject(new Error("附件读取失败"));
    await failed;
    expect(stats.contextStats.value?.totalTokenCount).toBe(42);
    expect(stats.contextStatsError.value).toBe("附件读取失败");
    expect(stats.isLoadingContextStats.value).toBe(false);
    const retry = stats.refreshContextStats("retry");
    await vi.advanceTimersByTimeAsync(1);
    expect(stats.contextStatsError.value).toBe("附件读取失败");
    expect(stats.contextStats.value?.totalTokenCount).toBe(42);
    finish(2, 84);
    await retry;
    expect(stats.contextStats.value?.totalTokenCount).toBe(84);
    expect(stats.contextStatsError.value).toBeNull();
  });

  it("在同一会话切换智能体后，绑定失效时清除上一个智能体的计数", async () => {
    const stats = fixture();
    const first = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    finish(0, 84);
    await first;
    probe.agentId.value = "missing-model-agent";
    await vi.advanceTimersByTimeAsync(502);
    expect(stats.contextStats.value).toBeNull();
    probe.calls[1].reject(new Error("模型已移除"));
    await vi.advanceTimersByTimeAsync(1);
    expect(stats.contextStatsError.value).toBe("模型已移除");
    expect(stats.contextStats.value).toBeNull();
  });

  it("切换会话后忽略旧请求的迟到失败", async () => {
    const stats = fixture();
    const first = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    stats.select("B");
    probe.calls[0].reject(new Error("旧会话失败"));
    await first;
    expect(stats.contextStatsError.value).toBeNull();
    await vi.advanceTimersByTimeAsync(501);
    finish(1, 84);
    await vi.advanceTimersByTimeAsync(1);
    expect(stats.contextStats.value?.totalTokenCount).toBe(84);
    expect(stats.contextStatsError.value).toBeNull();
  });

  it("会话切换立即拒绝旧结果，等待防抖后刷新当前会话", async () => {
    const stats = fixture();
    const first = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    stats.select("B");
    finish(0, 111);
    await first;
    expect(stats.contextStats.value).toBeNull();
    await vi.advanceTimersByTimeAsync(501);
    expect(probe.calls.map((c) => c.session)).toEqual(["A", "B"]);
    finish(1, 222);
    await vi.advanceTimersByTimeAsync(1);
    expect(stats.contextStats.value?.totalTokenCount).toBe(222);
  });

  it("计算期间多次刷新合并到最新会话，loading 持续到队列完成", async () => {
    const stats = fixture();
    const first = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    stats.select("B");
    stats.refreshContextStats();
    stats.select("C");
    const last = stats.refreshContextStats();
    expect(probe.calls).toHaveLength(1);
    finish(0, 111);
    await vi.advanceTimersByTimeAsync(1);
    expect(probe.calls.map((c) => c.session)).toEqual(["A", "C"]);
    expect(stats.contextStats.value).toBeNull();
    expect(stats.isLoadingContextStats.value).toBe(true);
    finish(1, 333);
    await Promise.all([first, last]);
    expect(stats.contextStats.value?.totalTokenCount).toBe(333);
    expect(stats.isLoadingContextStats.value).toBe(false);
  });

  it("生成时保留计数，最终只统计一次完成后的分支", async () => {
    const stats = fixture();
    const initial = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    finish(0, 42);
    await initial;
    stats.project("user", 1);
    await vi.advanceTimersByTimeAsync(100);
    stats.generating.value = true;
    stats.project("assistant", 2);
    await vi.advanceTimersByTimeAsync(600);
    stats.project("assistant", 3);
    await vi.advanceTimersByTimeAsync(600);
    // Automatic compaction can finish between tool-loop iterations.
    await stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(600);
    expect(probe.calls).toHaveLength(1);
    expect(stats.contextStats.value?.totalTokenCount).toBe(42);
    expect(stats.isLoadingContextStats.value).toBe(false);

    stats.project("final", 4);
    stats.generating.value = false;
    await vi.advanceTimersByTimeAsync(100);
    stats.project("final", 5);
    await vi.advanceTimersByTimeAsync(501);
    expect(probe.calls.map((call) => call.leaf)).toEqual(["a", "final"]);
    finish(1, 84);
    await vi.advanceTimersByTimeAsync(600);
    expect(probe.calls).toHaveLength(2);
    expect(stats.contextStats.value?.totalTokenCount).toBe(84);
  });

  it("已排队的刷新遇到生成开始时保留上次计数，结束后再刷新", async () => {
    const stats = fixture();
    const initial = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    finish(0, 42);
    await initial;
    const queued = stats.refreshContextStats();
    stats.generating.value = true;
    await vi.advanceTimersByTimeAsync(600);
    await queued;
    expect(probe.calls).toHaveLength(1);
    expect(stats.contextStats.value?.totalTokenCount).toBe(42);
    expect(stats.isLoadingContextStats.value).toBe(false);
    stats.generating.value = false;
    await vi.advanceTimersByTimeAsync(502);
    finish(1, 84);
    await vi.advanceTimersByTimeAsync(1);
    expect(stats.contextStats.value?.totalTokenCount).toBe(84);
  });

  it("临时模型改变使在途结果失效，异常后仍可刷新，销毁后停止回写和排队", async () => {
    const stats = fixture();
    const first = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    probe.input.temporaryModel.value = { modelId: "other" };
    finish(0, 111);
    await first;
    expect(stats.contextStats.value).toBeNull();
    const retry = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    probe.calls[1].reject(new Error("temporary"));
    await retry;
    expect(stats.isLoadingContextStats.value).toBe(false);
    const pending = stats.refreshContextStats();
    await vi.advanceTimersByTimeAsync(1);
    stats.select("B");
    stats.refreshContextStats();
    scope.stop();
    finish(2, 222);
    await pending;
    await vi.advanceTimersByTimeAsync(1000);
    expect(probe.calls).toHaveLength(3);
    expect(stats.contextStats.value).toBeNull();
    expect(stats.isLoadingContextStats.value).toBe(false);
  });
});
