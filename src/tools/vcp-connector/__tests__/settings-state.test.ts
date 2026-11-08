// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { defaultVcpConfig } from "@/shared/vcp/settings";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
it("flush waits for all edits made during saving and publishes only accepted configuration", async () => {
  const first = deferred<{ revision: string }>(),
    second = deferred<{ revision: string }>();
  const client = {
    read: async () => ({ config: defaultVcpConfig(), revision: "initial" }),
    save: vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise),
  };
  const state = createVersionedSettingsState(
    defaultVcpConfig,
    client,
    vi.fn(),
    "VCP 配置"
  );
  await state.refresh();
  state.config.value.vcpKey = "fixture-first";
  let settled = false;
  const flush = state.flush().then((result) => {
    settled = true;
    return result;
  });
  state.config.value.vcpKey = "fixture-second";
  expect(state.savedConfig.value?.vcpKey).toBe("");
  first.resolve({ revision: "first" });
  await vi.waitFor(() => expect(client.save).toHaveBeenCalledTimes(2));
  expect(state.savedConfig.value?.vcpKey).toBe("fixture-first");
  expect(settled).toBe(false);
  expect(client.save.mock.calls[1][0]).toMatchObject({
    expectedRevision: "first",
    config: { vcpKey: "fixture-second" },
  });
  expect(client.save.mock.calls[1][0].operationId).not.toBe(
    client.save.mock.calls[0][0].operationId
  );
  second.resolve({ revision: "second" });
  expect(await flush).toBe(true);
  expect(state.savedConfig.value?.vcpKey).toBe("fixture-second");
  expect(state.dirty.value).toBe(false);
});
