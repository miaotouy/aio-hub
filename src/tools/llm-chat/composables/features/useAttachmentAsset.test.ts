// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { flushPromises } from "@vue/test-utils";
import type { Asset } from "@/types/asset-management";
import { useAttachmentAsset } from "./useAttachmentAsset";

const mocks = vi.hoisted(() => ({ listen: vi.fn(), read: vi.fn() }));
vi.mock("@/platform/native/events", () => ({ listen: mocks.listen }));
vi.mock("@/composables/useAssetManager", () => ({
  assetManagerEngine: { getAssetById: mocks.read },
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));

it("shares updates across cards and ignores late reads after a row is reused", async () => {
  const a = { id: "a", name: "A" } as Asset;
  const b = { id: "b", name: "B" } as Asset;
  const source = ref(a);
  const scope = effectScope();
  const stop = vi.fn();
  let finish!: (value: Asset) => void;
  const pending = new Promise<Asset>((resolve) => {
    finish = resolve;
  });
  mocks.read.mockImplementation((id: string) =>
    id === "a" ? pending : Promise.resolve(b)
  );
  mocks.listen.mockResolvedValue(stop);
  try {
    const [first, second] = scope.run(() => [
      useAttachmentAsset(
        () => source.value,
        () => true
      ),
      useAttachmentAsset(
        () => a,
        () => true
      ),
    ])!;
    expect(mocks.listen).toHaveBeenCalledTimes(1);
    const update = mocks.listen.mock.calls[0][1];
    update({ payload: { ...a, name: "A1" } });
    expect([first.value.name, second.value.name]).toEqual(["A1", "A1"]);
    source.value = b;
    await nextTick();
    update({ payload: { ...a, name: "A2" } });
    expect(first.value.id).toBe("b");
    finish(a);
    await flushPromises();
    expect([first.value.name, second.value.name]).toEqual(["B", "A2"]);
    expect(stop).not.toHaveBeenCalled();
  } finally {
    scope.stop();
  }
  await flushPromises();
  expect(stop).toHaveBeenCalledTimes(1);
});
