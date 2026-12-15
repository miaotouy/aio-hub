// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDefaultUserProfileConfig,
  type UserProfile,
} from "../../../../../shared/user-profiles/types";
const client = vi.hoisted(() => ({
  list: vi.fn(),
  save: vi.fn(),
  delete: vi.fn(),
  selectGlobal: vi.fn(),
  refreshFile: vi.fn(),
}));
vi.mock("@/services/backend-user-profiles-client", () => ({
  backendUserProfilesClient: client,
}));
import { useUserProfileStorage } from "../useUserProfileStorage";
const profile = (): UserProfile => ({
  ...createDefaultUserProfileConfig(),
  id: crypto.randomUUID(),
  name: "Persona",
  content: "one",
  createdAt: "2026-11-07",
  repositoryRevision: 1,
});
const receipt = (revision = 2) => ({
  revision,
  id: "profile",
  deleted: false,
  globalProfileId: null,
  settingsRevision: 1,
});
beforeEach(() => {
  vi.resetAllMocks();
});
describe("user profile accepted draft adapter", () => {
  it("serializes local edits on one draft while preserving the newer unsaved fields", async () => {
    let finish!: (value: ReturnType<typeof receipt>) => void;
    client.save
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValueOnce(receipt(3));
    const draft = profile(),
      storage = useUserProfileStorage();
    const first = storage.persistProfile(draft);
    await vi.waitFor(() => expect(client.save).toHaveBeenCalledTimes(1));
    draft.content = "two";
    const second = storage.persistProfile(draft);
    expect(client.save.mock.calls[0][0].profile.content).toBe("one");
    finish(receipt());
    await first;
    await second;
    expect(client.save.mock.calls[1][0]).toMatchObject({
      expectedRevision: 2,
      profile: { content: "two" },
    });
    expect(draft.content).toBe("two");
    expect(draft.repositoryRevision).toBe(3);
  });
  it("submits the corrected draft directly after a confirmed rejection", async () => {
    const draft = profile(),
      storage = useUserProfileStorage();
    const rejected = Object.assign(Error("external edit"), {
      code: "USER_PROFILE_EXTERNAL_CHANGED",
    });
    client.save.mockRejectedValueOnce(rejected).mockResolvedValue(receipt());
    await expect(storage.persistProfile(draft)).rejects.toBe(rejected);
    draft.content = "corrected";
    await storage.persistProfile(draft);
    expect(client.save.mock.calls[1][0]).toMatchObject({
      expectedRevision: 1,
      profile: { content: "corrected" },
    });
  });
  it("replays the original uncertain command before accepting a later edit", async () => {
    client.save
      .mockRejectedValueOnce(Error("transport lost"))
      .mockResolvedValueOnce(receipt(2))
      .mockResolvedValueOnce(receipt(3));
    const draft = profile(),
      storage = useUserProfileStorage();
    await expect(storage.persistProfile(draft)).rejects.toThrow(
      "transport lost"
    );
    const original = client.save.mock.calls[0][0];
    draft.content = "newer";
    await storage.persistProfile(draft);
    expect(client.save.mock.calls[1][0]).toEqual(original);
    expect(client.save.mock.calls[2][0]).toMatchObject({
      expectedRevision: 2,
      profile: { content: "newer" },
    });
    expect(draft.repositoryRevision).toBe(3);
  });
  it("never rebases a separate stale editor when a later backend snapshot is read", async () => {
    const draft = profile(),
      stale = JSON.parse(JSON.stringify(draft)),
      storage = useUserProfileStorage();
    client.save.mockResolvedValueOnce(receipt(2));
    await storage.persistProfile(draft);
    client.list.mockResolvedValue({
      profiles: [{ ...draft, repositoryRevision: 9 }],
    });
    await storage.loadProfilesState();
    client.save.mockRejectedValueOnce(
      Object.assign(Error("conflict"), {
        code: "USER_PROFILE_REVISION_CONFLICT",
      })
    );
    await expect(storage.persistProfile(stale)).rejects.toThrow("conflict");
    expect(client.save.mock.calls[1][0].expectedRevision).toBe(1);
    expect(stale.repositoryRevision).toBe(1);
  });
  it("retries an uncertain delete with the same identity and carries the caller's global-selection revision", async () => {
    const storage = useUserProfileStorage(),
      id = crypto.randomUUID();
    client.delete
      .mockRejectedValueOnce(Error("timeout"))
      .mockResolvedValueOnce(receipt(4));
    await expect(storage.deleteProfile(id, 3)).rejects.toThrow();
    await storage.deleteProfile(id, 3);
    expect(client.delete.mock.calls[0][0]).toEqual(
      client.delete.mock.calls[1][0]
    );
    client.selectGlobal.mockResolvedValue(receipt());
    await storage.saveSettings({ globalProfileId: id, settingsRevision: 5 });
    client.refreshFile
      .mockRejectedValueOnce(Error("timeout"))
      .mockResolvedValueOnce({ receipt: receipt(), profile: null });
    const draft = profile();
    await expect(storage.refreshProfileFromFile(draft)).rejects.toThrow();
    await storage.refreshProfileFromFile(draft);
    expect(client.refreshFile.mock.calls[0][0]).toEqual(
      client.refreshFile.mock.calls[1][0]
    );
    expect(client.selectGlobal).toHaveBeenCalledWith(
      expect.objectContaining({ globalProfileId: id, expectedRevision: 5 })
    );
  });
});
