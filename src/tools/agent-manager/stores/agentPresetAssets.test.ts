// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
const mocks = vi.hoisted(() => ({
  import: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
}));
vi.mock("../services/agentAssetService", () => ({
  importPresetAssetsInBackground: mocks.import,
}));
vi.mock("../composables/storage/useAgentStorage", () => ({
  useAgentStorage: () => ({ loadAgent: mocks.load, persistAgent: mocks.save }),
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ enabledProfiles: { value: [] } }),
}));
vi.mock("../config/defaultAgentTemplate", () => ({
  createDefaultAgentTemplate: () => ({}),
}));
vi.mock("../services/agentExportService", () => ({ exportAgents: vi.fn() }));
vi.mock("../services/agentImportService", () => ({
  preflightImportAgents: vi.fn(),
  preflightParsedAgentImportBundle: vi.fn(),
  commitImportAgents: vi.fn(),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: vi.fn(), handle: vi.fn() }),
}));
import { useAgentStore } from "./agentStore";
const baseline = () => ({
  id: "original",
  name: "Original",
  description: "saved description",
  icon: "/agent-presets/char/icon.jpg",
  repositoryRevision: 7,
});
beforeEach(() => {
  setActivePinia(createPinia());
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.import.mockResolvedValue({ id: "original", revision: 8 });
  mocks.load.mockResolvedValueOnce(baseline()).mockResolvedValueOnce({
    ...baseline(),
    icon: "assets/import-batch/char/icon.jpg",
    repositoryRevision: 8,
  });
});
const storeWithSource = () => {
  const store = useAgentStore();
  store.createAgent(
    "Original",
    "profile",
    "model",
    { customId: "original" },
    false
  );
  Object.assign(store.getAgentById("original")!, baseline());
  return store;
};
// Protect durable completion and draft rebasing, independent of component text or task internals.
it("waits for the task and reload while retaining both pre-existing and in-flight window edits", async () => {
  const store = storeWithSource(),
    agent = store.getAgentById("original")!;
  agent.description = "unsaved before import";
  let release!: () => void;
  mocks.import.mockImplementationOnce(
    () => new Promise<void>((r) => (release = r))
  );
  const importing = store.ensurePresetAssetsImported("original");
  await vi.waitFor(() =>
    expect(mocks.import).toHaveBeenCalledWith("original", 7)
  );
  expect(agent.icon).toBe("/agent-presets/char/icon.jpg");
  expect(agent.repositoryRevision).toBe(7);
  expect(mocks.load).toHaveBeenCalledTimes(1);
  agent.name = "edited during import";
  release();
  await importing;
  expect(agent.icon).toBe("assets/import-batch/char/icon.jpg");
  expect(agent.repositoryRevision).toBe(8);
  expect(agent.description).toBe("unsaved before import");
  expect(agent.name).toBe("edited during import");
  expect(mocks.save).not.toHaveBeenCalled();
});
it("waits for pending source writes and passes their accepted version", async () => {
  const store = storeWithSource();
  let release!: (r: { revision: number }) => void;
  mocks.save.mockImplementationOnce(() => new Promise((r) => (release = r)));
  mocks.load
    .mockReset()
    .mockResolvedValueOnce({ ...baseline(), repositoryRevision: 8 })
    .mockResolvedValueOnce({
      ...baseline(),
      icon: "local.jpg",
      repositoryRevision: 9,
    });
  store.persistAgent(store.getAgentById("original")!);
  const importing = store.ensurePresetAssetsImported("original");
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(mocks.import).not.toHaveBeenCalled();
  release({ revision: 8 });
  await importing;
  expect(mocks.import).toHaveBeenCalledWith("original", 8);
  expect(store.getAgentById("original")!.repositoryRevision).toBe(9);
});
it.each(["stale", "failed-task"])(
  "retains the projection and propagates actionable failure for %s",
  async (mode) => {
    const store = storeWithSource();
    if (mode === "stale")
      mocks.load
        .mockReset()
        .mockResolvedValue({ ...baseline(), repositoryRevision: 9 });
    else mocks.import.mockRejectedValueOnce(Error("资源读取失败"));
    await expect(
      store.ensurePresetAssetsImported("original")
    ).rejects.toThrow();
    expect(store.getAgentById("original")).toMatchObject(baseline());
    expect(mocks.save).not.toHaveBeenCalled();
    if (mode === "stale") expect(mocks.import).not.toHaveBeenCalled();
  }
);
