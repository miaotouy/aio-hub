// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises } from "@vue/test-utils";
import type { ChatAgent } from "../../../shared/agents/types";
const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  refresh: vi.fn(),
  markUsed: vi.fn(),
  listen: vi.fn(),
  stop: vi.fn(),
  error: vi.fn(),
}));
vi.mock("../composables/storage/useAgentStorage", () => ({
  useAgentStorage: () => ({
    loadAgentsState: mocks.list,
    loadAgent: mocks.load,
    markUsed: mocks.markUsed,
    persistAgent: mocks.save,
    refreshAgentFromFile: mocks.refresh,
  }),
}));
vi.mock("@/platform/native/events", () => ({ listen: mocks.listen }));
vi.mock("@/platform/core/env", () => ({ hasNativeRuntimeMarker: () => true }));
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
  createModuleErrorHandler: () => ({ error: mocks.error, handle: mocks.error }),
}));
import { useAgentStore } from "./agentStore";
const agent = (revision = 1, name = "Saved"): ChatAgent => ({
  id: "a",
  name,
  profileId: "p",
  modelId: "m",
  createdAt: "2026-11-11",
  repositoryRevision: revision,
  parameters: {},
});
const snapshot = (agents = [agent()]) => ({
  agents,
  indexedCount: agents.length,
  issues: [],
});
let event: () => void,
  stores: ReturnType<typeof useAgentStore>[] = [];
const store = () => {
  const s = useAgentStore();
  stores.push(s);
  return s;
};
beforeEach(() => {
  setActivePinia(createPinia());
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.list.mockResolvedValue(snapshot());
  mocks.listen.mockImplementation(async (_name, handler) => {
    event = handler;
    return mocks.stop;
  });
});
afterEach(() => {
  stores.forEach((s) => s.$dispose());
  stores = [];
});
// Protect observable multiwindow updates, local write/read races and subscription ownership.
it("subscribes once and reconciles host-authored commits without losing dirty projection versions", async () => {
  const s = store();
  await s.loadAgents();
  await flushPromises();
  expect(mocks.listen).toHaveBeenCalledTimes(1);
  expect(mocks.listen.mock.calls[0][0]).toBe("agents://changed");
  mocks.list.mockResolvedValue(snapshot([agent(2, "Remote")]));
  event();
  await flushPromises();
  expect(s.getAgentById("a")).toMatchObject({
    name: "Remote",
    repositoryRevision: 2,
  });
  s.getAgentById("a")!.name = "Window draft";
  mocks.list.mockResolvedValue(snapshot([agent(3, "Latest")]));
  event();
  await flushPromises();
  expect(s.getAgentById("a")).toMatchObject({
    name: "Window draft",
    repositoryRevision: 2,
  });
  expect(s.repositoryUpdates.a).toBe("updated");
  mocks.list.mockResolvedValue(snapshot([]));
  event();
  await flushPromises();
  expect(s.repositoryUpdates.a).toBe("deleted");
  expect(s.getAgentById("a")!.name).toBe("Window draft");
});
it("coalesces a commit received during a pending initial read and applies the final snapshot", async () => {
  let release!: (value: ReturnType<typeof snapshot>) => void;
  mocks.list.mockImplementationOnce(() => new Promise((r) => (release = r)));
  const s = store(),
    loading = s.loadAgents();
  await vi.waitFor(() => expect(mocks.list).toHaveBeenCalledOnce());
  mocks.list.mockResolvedValue(snapshot([agent(2, "Committed during read")]));
  event();
  release(snapshot());
  await loading;
  expect(s.getAgentById("a")).toMatchObject({
    name: "Committed during read",
    repositoryRevision: 2,
  });
});
it("discards a stale in-flight snapshot when a local write starts, then reads after durable acceptance", async () => {
  const s = store();
  await s.loadAgents();
  await flushPromises();
  let releaseRead!: (v: ReturnType<typeof snapshot>) => void,
    releaseSave!: (v: { revision: number }) => void;
  mocks.list
    .mockImplementationOnce(() => new Promise((r) => (releaseRead = r)))
    .mockResolvedValue(snapshot([agent(2, "Local save")]));
  mocks.save.mockImplementationOnce(
    () => new Promise((r) => (releaseSave = r))
  );
  const read = s.loadAgents(true);
  await vi.waitFor(() => expect(releaseRead).toBeTypeOf("function"));
  s.getAgentById("a")!.name = "Local save";
  s.persistAgent(s.getAgentById("a")!);
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  releaseRead(snapshot());
  releaseSave({ revision: 2 });
  await read;
  expect(s.getAgentById("a")).toMatchObject({
    name: "Local save",
    repositoryRevision: 2,
  });
  expect(s.repositoryUpdates).toEqual({});
});
it("refreshes after a listener attaches and closes late subscriptions and pending reads on disposal", async () => {
  let attached!: (stop: () => void) => void;
  mocks.listen.mockImplementationOnce(() => new Promise((r) => (attached = r)));
  const s = store();
  await s.loadAgents();
  s.$dispose();
  attached(mocks.stop);
  await flushPromises();
  expect(mocks.stop).toHaveBeenCalledOnce();
  setActivePinia(createPinia());
  const second = store();
  await second.loadAgents();
  await flushPromises();
  let release!: (v: ReturnType<typeof snapshot>) => void;
  mocks.list.mockImplementationOnce(() => new Promise((r) => (release = r)));
  const read = second.loadAgents(true);
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  second.$dispose();
  release(snapshot([agent(2, "Too late")]));
  await read;
  expect(second.agents[0].name).toBe("Saved");
});
it("retains current data on read errors and accepts a confirmed saved reload after conflict", async () => {
  const s = store();
  await s.loadAgents();
  await flushPromises();
  s.getAgentById("a")!.name = "Draft";
  mocks.list.mockRejectedValueOnce(Error("offline"));
  await expect(s.loadAgents(true)).resolves.toBe(false);
  expect(s.getAgentById("a")!.name).toBe("Draft");
  mocks.load.mockResolvedValue(agent(4, "Saved latest"));
  await s.reloadSavedAgent("a");
  expect(s.getAgentById("a")).toMatchObject({
    name: "Saved latest",
    repositoryRevision: 4,
  });
  expect(s.repositoryUpdates).toEqual({});
  mocks.load.mockResolvedValue(null);
  await s.reloadSavedAgent("a");
  expect(s.getAgentById("a")).toBeUndefined();
});

it("preserves drafts across ordinary subsequent loads and never reseeds defaults after remote deletion", async () => {
  const s = store();
  await s.loadAgents();
  await flushPromises();
  s.getAgentById("a")!.name = "Draft";
  mocks.list.mockResolvedValue(snapshot([agent(2, "Remote")]));
  await s.loadAgents();
  expect(s.getAgentById("a")).toMatchObject({
    name: "Draft",
    repositoryRevision: 1,
  });
  mocks.load.mockResolvedValue(agent(2, "Remote"));
  await s.reloadSavedAgent("a");
  const defaults = vi.spyOn(s, "createDefaultAgents").mockResolvedValue();
  mocks.list.mockResolvedValue(snapshot([]));
  event();
  await flushPromises();
  expect(s.agents).toEqual([]);
  expect(defaults).not.toHaveBeenCalled();
});

it("orders recently selected agents independently of a local draft and saved updates", async () => {
  const s = store();
  const b = { ...agent(), id: "b", lastUsedAt: "2026-01-01" };
  mocks.list.mockResolvedValue(snapshot([agent(), b]));
  await s.loadAgents();
  await flushPromises();
  expect(s.defaultAgent?.id).toBe("b");
  mocks.markUsed.mockResolvedValueOnce("2026-04-01");
  s.updateLastUsed("a");
  await flushPromises();
  expect(s.defaultAgent?.id).toBe("a");
  expect(mocks.save).not.toHaveBeenCalled();
  mocks.list.mockResolvedValue({
    ...snapshot([agent(2, "External"), b]),
    usage: { a: "2026-04-01" },
  });
  await s.loadAgents(true);
  expect(s.defaultAgent?.name).toBe("External");
  expect(s.repositoryUpdates).toEqual({});
});

it("keeps unsaved fields across a reload and preserves overlapping drafts for review", async () => {
  const s = store();
  await s.loadAgents();
  await flushPromises();
  s.agents[0].description = "My draft";
  mocks.refresh.mockResolvedValueOnce({ agent: agent(2, "New name") });
  await s.refreshAgentFromFile("a");
  expect(s.agents[0]).toMatchObject({
    name: "New name",
    description: "My draft",
    repositoryRevision: 2,
  });
  mocks.refresh.mockResolvedValueOnce({
    agent: { ...agent(3, "New name"), description: "Their draft" },
  });
  await expect(s.refreshAgentFromFile("a")).rejects.toThrow();
  expect(s.agents[0]).toMatchObject({
    description: "My draft",
    repositoryRevision: 2,
  });
  expect(s.repositoryUpdates.a).toBe("updated");
});

it("orders external-file refresh after queued saves and uses their accepted revision", async () => {
  const s = store();
  await s.loadAgents();
  await flushPromises();
  let release!: (v: { revision: number }) => void;
  mocks.save.mockImplementationOnce(() => new Promise((r) => (release = r)));
  mocks.refresh.mockResolvedValue({
    agent: agent(3, "External"),
    missing: false,
    removed: false,
  });
  s.getAgentById("a")!.name = "Local save";
  s.persistAgent(s.getAgentById("a")!);
  const refreshing = s.refreshAgentFromFile("a");
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(mocks.refresh).not.toHaveBeenCalled();
  release({ revision: 2 });
  await refreshing;
  expect(mocks.refresh).toHaveBeenCalledWith("a", 2);
  expect(s.getAgentById("a")).toMatchObject({
    name: "External",
    repositoryRevision: 3,
  });
});

it("retains a known same-version restore conflict when a later snapshot cannot read the Agent", async () => {
  const s = store();
  await s.loadAgents();
  await flushPromises();
  s.getAgentById("a")!.name = "Window draft";
  mocks.list.mockResolvedValue(snapshot([agent(1, "Restored same version")]));
  await s.loadAgents(true);
  expect(s.repositoryUpdates.a).toBe("updated");
  mocks.list.mockResolvedValue({
    agents: [],
    indexedCount: 1,
    issues: [{ id: "a", message: "unreadable" }],
  });
  await expect(s.loadAgents(true)).resolves.toBe(false);
  expect(s.repositoryUpdates.a).toBe("updated");
  await expect(
    s.saveAgentDraft("a", { name: "Window draft" })
  ).rejects.toThrow();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(s.getAgentById("a")).toMatchObject({
    name: "Window draft",
    repositoryRevision: 1,
  });
});
