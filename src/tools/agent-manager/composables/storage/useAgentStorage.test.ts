import { beforeEach, expect, it, vi } from "vitest";
import type { ChatAgent } from "../../../../shared/agents/types";
const client = vi.hoisted(() => ({
  save: vi.fn(),
  patch: vi.fn(),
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
it("sends only the edited settings and keeps the accepted remote fields after a lost reply", async () => {
  const storage = useAgentStorage();
  const base = {
    id: "test",
    name: "Old",
    description: "clear",
    repositoryRevision: 1,
    parameters: { temperature: 0.2 },
  } as ChatAgent;
  const draft = { ...base, description: undefined };
  const saved = { ...draft, name: "Renamed elsewhere", repositoryRevision: 3 };
  client.patch
    .mockRejectedValueOnce(
      Object.assign(Error("lost"), {
        code: "RUNTIME_TRANSPORT_FAILED",
        retryable: true,
      })
    )
    .mockResolvedValueOnce(saved);
  expect((await storage.persistAgent(draft, base)).saved).toEqual(saved);
  const command = client.patch.mock.calls[0][0];
  expect(command.edits).toEqual([{ key: "description", before: "clear" }]);
  expect(client.patch.mock.calls[1][0]).toEqual(command);
});
it("recovers a lost worker reply with the same save before advancing the draft revision", async () => {
  const storage = useAgentStorage();
  const draft = {
    id: "lost-reply",
    name: "Draft",
    repositoryRevision: 4,
  } as ChatAgent;
  const lost = Object.assign(new Error("worker exited"), {
    code: "RUNTIME_TRANSPORT_FAILED",
    retryable: true,
  });
  client.save.mockRejectedValueOnce(lost).mockResolvedValueOnce({
    id: draft.id,
    revision: 5,
    deleted: false,
  });
  await storage.persistAgent(draft);
  expect(client.save.mock.calls[1][0]).toEqual(client.save.mock.calls[0][0]);
  expect(draft.repositoryRevision).toBe(5);

  draft.name = "Next edit";
  const conflict = Object.assign(new Error("conflict"), {
    code: "AGENT_REVISION_CONFLICT",
  });
  client.save.mockRejectedValueOnce(conflict);
  await expect(storage.persistAgent(draft)).rejects.toBe(conflict);
  expect(client.save).toHaveBeenCalledTimes(3);
  expect(client.save.mock.calls[2][0].expectedRevision).toBe(5);
  expect(draft.repositoryRevision).toBe(5);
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
