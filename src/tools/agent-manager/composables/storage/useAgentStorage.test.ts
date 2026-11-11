import { beforeEach, expect, it, vi } from "vitest";
import type { ChatAgent } from "../../../../shared/agents/types";
const client = vi.hoisted(() => ({
  save: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
}));
vi.mock("@/services/backend-agents-client", () => ({
  backendAgentsClient: client,
}));
vi.mock("@/utils/appPath", () => ({ getAppConfigDir: async () => "/app" }));
vi.mock("@/platform/native/path", () => ({
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
const { useAgentStorage } = await import("./useAgentStorage");
beforeEach(() => {
  vi.resetAllMocks();
});
it("retries an unacknowledged draft using its original operation and baseline, independently of later reads", async () => {
  const storage = useAgentStorage();
  const draft = {
    id: "retry-draft",
    name: "My draft",
    repositoryRevision: 4,
  } as ChatAgent;
  client.save.mockRejectedValueOnce(new Error("response lost"));
  await expect(storage.persistAgent({ ...draft })).rejects.toThrow(
    "response lost"
  );
  const accepted = client.save.mock.calls[0][0];
  client.get.mockResolvedValue({ ...draft, repositoryRevision: 5 });
  await storage.loadAgent(draft.id);
  client.save.mockResolvedValue({ id: draft.id, revision: 5, deleted: false });
  await storage.persistAgent(draft);
  expect(client.save.mock.calls[1][0]).toEqual(accepted);
  expect(draft.repositoryRevision).toBe(5);
  const staleChanged = {
    ...draft,
    name: "Changed old draft",
    repositoryRevision: 4,
  };
  client.save.mockRejectedValueOnce(new Error("version conflict"));
  await expect(storage.persistAgent(staleChanged)).rejects.toThrow(
    "version conflict"
  );
  expect(client.save.mock.calls[2][0]).toMatchObject({
    expectedRevision: 4,
    agent: { name: "Changed old draft" },
  });
  expect(client.save.mock.calls[2][0].operationId).not.toBe(
    accepted.operationId
  );
  expect(staleChanged.repositoryRevision).toBe(4);
});
