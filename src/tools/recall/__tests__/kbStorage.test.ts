// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
// http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  handle: vi.fn(),
}));

vi.mock("@/platform/native/core", () => ({
  invoke: mocks.invoke,
}));

vi.mock("@/services/backend-recall-workspace-client", () => ({
  backendRecallWorkspaceClient: { read: mocks.load, save: mocks.save },
}));

vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({
    wrapAsync: async <T>(fn: () => Promise<T>) => {
      try {
        return await fn();
      } catch (error) {
        mocks.handle(error);
        return null;
      }
    },
  }),
}));

import { KnowledgeStorage } from "../utils/recallStorage";

describe("KnowledgeStorage.deleteBase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.load.mockResolvedValue({
      version: "2.0.0",
      config: {},
      bases: [{ id: "base-a" }, { id: "base-b" }],
    });
    mocks.save.mockResolvedValue(undefined);
  });

  it("deletes through the scoped backend command without persisting repository state", async () => {
    mocks.invoke.mockResolvedValue(undefined);
    const storage = new KnowledgeStorage();

    await expect(storage.deleteBase("base-a")).resolves.toBe(true);

    expect(mocks.invoke).toHaveBeenCalledWith("recall_delete_base", {
      recallId: "base-a",
    });
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("reports failure without changing the workspace when deletion fails", async () => {
    const error = new Error("backend rejected deletion");
    mocks.invoke.mockRejectedValue(error);
    const storage = new KnowledgeStorage();

    await expect(storage.deleteBase("base-a")).resolves.toBe(false);

    expect(mocks.handle).toHaveBeenCalledWith(error);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe("KnowledgeStorage workspace commands", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.invoke.mockResolvedValue([]);
  });
  it("reuses an unconfirmed save identity and only sends configuration with the displayed revision", async () => {
    const storage = new KnowledgeStorage();
    mocks.load.mockResolvedValue({
      config: { defaultEmbeddingModel: "saved" },
      revision: "accepted",
    });
    mocks.save
      .mockRejectedValueOnce(new Error("connection lost"))
      .mockResolvedValueOnce({ revision: "accepted" });
    const draft = {
      version: "2.0.0",
      revision: "displayed",
      config: { defaultEmbeddingModel: "draft" } as never,
      bases: [],
      lastActiveBaseId: "local",
    };
    await expect(storage.saveWorkspace(draft)).rejects.toThrow(
      "connection lost"
    );
    const command = structuredClone(mocks.save.mock.calls[0][0]);
    await expect(storage.saveWorkspace(draft)).resolves.toMatchObject({
      revision: "accepted",
      config: { defaultEmbeddingModel: "saved" },
    });
    expect(mocks.save.mock.calls[1][0]).toEqual(command);
    expect(command).toEqual({
      operationId: expect.any(String),
      expectedRevision: "displayed",
      config: { defaultEmbeddingModel: "draft" },
    });
    expect(draft.revision).toBe("displayed");
  });
  it("keeps selection as a local reading preference across shared settings reloads", async () => {
    mocks.load.mockResolvedValue({
      config: {},
      revision: "saved",
      legacy: { lastActiveBaseId: "legacy" },
    });
    const storage = new KnowledgeStorage();
    expect((await storage.loadWorkspace()).lastActiveBaseId).toBe("legacy");
    storage.rememberActiveBase("local");
    expect((await storage.loadWorkspace()).lastActiveBaseId).toBe("local");
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
