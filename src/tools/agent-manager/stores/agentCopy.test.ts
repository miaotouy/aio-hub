// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
const mocks = vi.hoisted(() => ({
  copy: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../services/agentCopyClient", () => ({
  copyAgentInBackground: mocks.copy,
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
vi.mock("../services/agentAssetService", () => ({
  importPresetAssetsInBackground: vi.fn(),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ error: mocks.error, handle: mocks.error }),
}));
import { useAgentStore } from "./agentStore";
beforeEach(() => {
  setActivePinia(createPinia());
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.copy.mockResolvedValue({ id: "copied", revision: 1 });
  mocks.load.mockResolvedValue({
    id: "copied",
    name: "Saved",
    repositoryRevision: 1,
  });
});
const storeWithSource = () => {
  const store = useAgentStore();
  const id = store.createAgent(
    "Original",
    "profile",
    "model",
    { customId: "original" },
    false
  );
  store.getAgentById(id)!.repositoryRevision = 7;
  return store;
};
it("submits only saved identity/version and adds the copy after durable completion and authoritative reload", async () => {
  const store = storeWithSource();
  const source = store.getAgentById("original")!;
  source.description = "window draft";
  let release!: (value: { id: string }) => void;
  mocks.copy.mockImplementationOnce(
    () =>
      new Promise((r) => {
        release = r;
      })
  );
  const copying = store.duplicateAgent("original");
  await vi.waitFor(() =>
    expect(mocks.copy).toHaveBeenCalledWith("original", 7)
  );
  expect(store.agents).toHaveLength(1);
  expect(mocks.load).not.toHaveBeenCalled();
  release({ id: "copied" });
  expect(await copying).toBe("copied");
  expect(mocks.load).toHaveBeenCalledWith("copied");
  expect(store.getAgentById("copied")!.repositoryRevision).toBe(1);
  expect(source.description).toBe("window draft");
  expect(mocks.save).not.toHaveBeenCalled();
});
it("waits for queued source persistence and uses its accepted version", async () => {
  const store = storeWithSource();
  let release!: (v: { revision: number }) => void;
  mocks.save.mockImplementationOnce(
    () =>
      new Promise((r) => {
        release = r;
      })
  );
  store.persistAgent(store.getAgentById("original")!);
  const copying = store.duplicateAgent("original");
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(mocks.copy).not.toHaveBeenCalled();
  release({ revision: 8 });
  await copying;
  expect(mocks.copy).toHaveBeenCalledWith("original", 8);
});
it.each(["missing-version", "failed-task"])(
  "keeps the projection unchanged for %s",
  async (mode) => {
    const store = storeWithSource();
    if (mode === "missing-version")
      delete store.getAgentById("original")!.repositoryRevision;
    else mocks.copy.mockRejectedValueOnce(Error("save rejected"));
    expect(await store.duplicateAgent("original")).toBeNull();
    expect(store.agents).toHaveLength(1);
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.load).not.toHaveBeenCalled();
    if (mode === "missing-version") expect(mocks.copy).not.toHaveBeenCalled();
  }
);
