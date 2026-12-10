// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { effectScope, nextTick, ref, type EffectScope } from "vue";
import type { AgentAsset } from "../../../../../shared/agents/types";
import type {
  AssetDescriptionBatchResult,
  AssetDescriptionResult,
} from "@/shared/runtime/agent-asset-descriptions";
const mocks = vi.hoisted(() => ({ generate: vi.fn(), cancel: vi.fn() }));
vi.mock("../../../services/agentAssetDescriptionService", () => ({
  generateAssetDescriptions: mocks.generate,
}));
import { useAssetDescriptionGeneration } from "../useAssetDescriptionGeneration";
let scope: EffectScope;
const asset = (id: string, description?: string): AgentAsset => ({
  id,
  path: "assets/" + id + ".png",
  filename: id + ".png",
  type: "image",
  description,
});
function setup() {
  const agentId = ref("first-agent"),
    active = ref(true),
    apply = vi.fn((_snapshot: AgentAsset, _description: string) => true);
  scope = effectScope();
  const state = scope.run(() =>
    useAssetDescriptionGeneration({
      agentId: () => agentId.value,
      active: () => active.value,
      groups: () => [],
      apply,
    })
  )!;
  return { state, agentId, active, apply };
}
function deferred() {
  let resolve!: (value: AssetDescriptionBatchResult) => void;
  const promise = new Promise<AssetDescriptionBatchResult>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.cancel.mockResolvedValue(undefined);
});
afterEach(() => scope?.stop());
it("updates completion counts and fills descriptions before the batch finishes", async () => {
  const pending = deferred();
  mocks.generate.mockReturnValue({
    result: pending.promise,
    cancel: mocks.cancel,
  });
  const { state, apply } = setup();
  const task = state.run([asset("one"), asset("two")]);
  expect(state.completed.value).toBe(0);
  const first: AssetDescriptionResult = {
    index: 0,
    status: "succeeded",
    description: "第一项描述",
  };
  mocks.generate.mock.calls[0][4]([first, { index: 1, status: "running" }]);
  await nextTick();
  expect(state.running.value).toBe(true);
  expect(state.completed.value).toBe(1);
  expect(state.succeeded.value).toBe(1);
  expect(apply).toHaveBeenCalledWith(asset("one"), "第一项描述");
  pending.resolve({
    jobs: [first, { index: 1, status: "succeeded", description: "第二项描述" }],
  });
  await task;
  expect(state.completed.value).toBe(2);
  expect(apply).toHaveBeenCalledTimes(2);
});
it("skips saved descriptions and applies each backend success once despite repeated progress", async () => {
  const good: AssetDescriptionResult = {
      index: 0,
      status: "succeeded",
      description: "生成描述",
    },
    bad: AssetDescriptionResult = {
      index: 1,
      status: "failed",
      error: "读取失败",
    };
  mocks.generate.mockImplementation(
    (_id, _assets, _groups, _signal, progress) => {
      progress([good, bad]);
      progress([good, bad]);
      return {
        cancel: mocks.cancel,
        result: Promise.resolve({ jobs: [good, bad] }),
      };
    }
  );
  const { state, apply } = setup();
  await state.run([asset("existing", "人工描述"), asset("good"), asset("bad")]);
  expect(mocks.generate.mock.calls[0][1].map((v: AgentAsset) => v.id)).toEqual([
    "good",
    "bad",
  ]);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(state.skipped.value).toBe(1);
  expect(state.failed.value[0].error).toBe("读取失败");
  expect(state.running.value).toBe(false);
});
it("passes original metadata to the draft write guard and never reapplies rejected results", async () => {
  const pending = deferred();
  mocks.generate.mockReturnValue({
    result: pending.promise,
    cancel: mocks.cancel,
  });
  const { state, apply } = setup(),
    original = asset("changed");
  const task = state.run([original]);
  original.description = "人工修改";
  apply.mockImplementation(
    (snapshot) => snapshot.description === original.description
  );
  pending.resolve({
    jobs: [{ index: 0, status: "succeeded", description: "生成描述" }],
  });
  await task;
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({ description: undefined }),
    "生成描述"
  );
  expect(state.skipped.value).toBe(1);
});
it.each(["switch", "close", "dispose"] as const)(
  "detaches on %s without cancelling accepted backend work or applying late results",
  async (action) => {
    const pending = deferred();
    mocks.generate.mockReturnValue({
      result: pending.promise,
      cancel: mocks.cancel,
    });
    const { state, agentId, active, apply } = setup();
    const task = state.run([asset("one")]);
    if (action === "switch") agentId.value = "next";
    if (action === "close") active.value = false;
    if (action === "dispose") scope.stop();
    await nextTick();
    expect(mocks.generate.mock.calls[0][3].aborted).toBe(true);
    expect(mocks.cancel).not.toHaveBeenCalled();
    pending.resolve({
      jobs: [{ index: 0, status: "succeeded", description: "迟到" }],
    });
    await task;
    expect(apply).not.toHaveBeenCalled();
    expect(state.running.value).toBe(false);
  }
);
it("sends explicit cancellation and suppresses late result writes", async () => {
  const pending = deferred();
  mocks.generate.mockReturnValue({
    result: pending.promise,
    cancel: mocks.cancel,
  });
  const { state, apply } = setup();
  const task = state.run([asset("one")]);
  await state.cancel();
  pending.resolve({
    jobs: [{ index: 0, status: "succeeded", description: "迟到" }],
  });
  await task;
  expect(mocks.cancel).toHaveBeenCalledTimes(1);
  expect(apply).not.toHaveBeenCalled();
  expect(state.jobs.value[0].status).toBe("cancelled");
});
it("retains a completed result when an uncertain cancellation later fails", async () => {
  const pending = deferred();
  let rejectCancel!: (error: Error) => void;
  mocks.cancel.mockReturnValue(
    new Promise((_resolve, reject) => {
      rejectCancel = reject;
    })
  );
  mocks.generate.mockReturnValue({
    result: pending.promise,
    cancel: mocks.cancel,
  });
  const { state, apply } = setup();
  const task = state.run([asset("one")]);
  const cancel = state.cancel().catch((error) => error);
  expect(mocks.generate.mock.calls[0][3].aborted).toBe(false);
  pending.resolve({
    jobs: [{ index: 0, status: "succeeded", description: "完成" }],
  });
  await task;
  rejectCancel(Error("取消回执丢失"));
  expect(await cancel).toMatchObject({ message: "取消回执丢失" });
  expect(state.succeeded.value).toBe(1);
  expect(state.cancelled.value).toBe(false);
  expect(apply).toHaveBeenCalledTimes(1);
});
