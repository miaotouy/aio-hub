// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
const backend = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../services/background-js-runtime-bridge", () => ({
  backgroundJsRuntimeBridge: backend,
}));
vi.mock("../../platform/core/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/core/env")>()),
  hasNativeRuntimeMarker: () => true,
}));

describe("desktop profile configuration facade", () => {
  it("hydrates backend configuration and chains the committed revision through queued edits", async () => {
    setActivePinia(createPinia());
    const { logger } = await import("../../utils/logger");
    logger.setLogToFile(false);
    logger.setLogToConsole(false);
    const initial = {
      id: "channel",
      name: "Initial",
      type: "openai",
      enabled: true,
      baseUrl: "https://example.test",
      apiKeys: ["fixture-key"],
      models: [],
    };
    let revision = 1;
    const writes: { profiles: { name: string }[]; expectedRevision: string }[] =
      [];
    backend.call.mockImplementation(
      async (method: string, payload: (typeof writes)[number]) => {
        if (method === "configuration.load")
          return { profiles: [initial], revision: "revision-1" };
        if (method !== "configuration.save") throw Error("unexpected method");
        writes.push(structuredClone(payload));
        expect(payload.expectedRevision).toBe("revision-" + revision);
        return {
          profiles: payload.profiles,
          revision: "revision-" + ++revision,
        };
      }
    );
    const { useLlmProfiles } = await import("../useLlmProfiles");
    const store = useLlmProfiles();
    await store.loadProfiles();
    expect(store.profiles.value[0].apiKeys).toEqual(["fixture-key"]);
    const first = store.saveProfile({
      ...store.profiles.value[0],
      name: "First",
    });
    const second = store.saveProfile({
      ...store.profiles.value[0],
      name: "Second",
    });
    await Promise.all([first, second]);
    expect(
      writes.map((write) => [write.profiles[0].name, write.expectedRevision])
    ).toEqual([
      ["First", "revision-1"],
      ["Second", "revision-2"],
    ]);
    expect(store.getProfileById("channel")?.name).toBe("Second");
  }, 60000);
});
