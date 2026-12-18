// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { UserProfile } from "../../../../shared/user-profiles/types";
import { useUserProfileStore } from "../userProfileStore";

const storageMocks = vi.hoisted(() => ({
  loadProfilesState: vi.fn(),
  loadProfile: vi.fn(),
  saveProfiles: vi.fn(),
  persistProfile: vi.fn(),
  deleteProfile: vi.fn(),
  saveSettings: vi.fn(),
}));

vi.mock("../../composables/storage/useUserProfileStorage", () => ({
  useUserProfileStorage: () => storageMocks,
}));

vi.mock("../composables/storage/useUserProfileStorage", () => ({
  useUserProfileStorage: () => storageMocks,
}));

vi.mock("@utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock("@utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({
    handle: vi.fn(),
    error: vi.fn(),
  }),
}));

const createProfile = (overrides: Partial<UserProfile> = {}): UserProfile => ({
  id: "profile-1",
  name: "tester",
  displayName: "Tester",
  icon: "",
  avatarHistory: [],
  content: "完整档案内容",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastUsedAt: undefined,
  richTextStyleOptions: {},
  richTextStyleBehavior: "follow_agent",
  regexConfig: { presets: [] },
  worldbookIds: [],
  quickActionSetIds: [],
  ...overrides,
});

describe("userProfileStore", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetAllMocks();
    storageMocks.loadProfilesState.mockResolvedValue({
      profiles: [createProfile()],
      globalProfileId: "profile-1",
      settingsRevision: 1,
      issues: [],
    });
  });

  it("loads complete profiles with a single in-flight storage read", async () => {
    const store = useUserProfileStore();

    // Pinia devtools may provide a fresh action proxy for each invocation.
    const first = new Proxy(store, {}),
      second = new Proxy(store, {});
    await Promise.all([
      store.loadProfiles.call(first),
      store.loadProfiles.call(second),
    ]);

    expect(storageMocks.loadProfilesState).toHaveBeenCalledTimes(1);
    expect(store.profiles).toHaveLength(1);
    expect(store.profiles[0].content).toBe("完整档案内容");
    expect(store.profiles[0].regexConfig).toEqual({ presets: [] });
    expect(store.profiles[0].worldbookIds).toEqual([]);
    expect(store.globalProfileId).toBe("profile-1");
    storageMocks.loadProfilesState.mockResolvedValueOnce({
      profiles: [createProfile({ content: "newer" })],
      globalProfileId: null,
      settingsRevision: 2,
      issues: [],
    });
    await store.loadProfiles();
    expect(storageMocks.loadProfilesState).toHaveBeenCalledTimes(2);
    expect(store.profiles[0].content).toBe("newer");
  });

  it("drops a saved global profile id that is not present after full load", async () => {
    storageMocks.loadProfilesState.mockResolvedValue({
      profiles: [createProfile()],
      globalProfileId: "missing-profile",
    });

    const store = useUserProfileStore();

    expect(await store.loadProfiles()).toBe(true);

    expect(store.globalProfileId).toBeNull();
  });

  it("preserves the current in-memory profiles when migration or loading fails", async () => {
    storageMocks.loadProfilesState.mockRejectedValue(
      new Error("migration failed")
    );
    const store = useUserProfileStore();
    const existing = createProfile({ id: "existing-profile" });
    store.profiles = [existing];
    store.globalProfileId = existing.id;

    expect(await store.loadProfiles()).toBe(false);

    expect(store.profiles).toEqual([existing]);
    expect(store.globalProfileId).toBe(existing.id);
  });

  it("keeps ensureProfileLoaded as an in-memory compatibility lookup", async () => {
    const store = useUserProfileStore();
    const profile = createProfile();
    store.profiles = [profile];

    expect(store.ensureProfileLoaded("profile-1")).toEqual(profile);
    expect(store.ensureProfileLoaded("missing-profile")).toBeNull();
    expect(storageMocks.loadProfile).not.toHaveBeenCalled();
  });
  it("keeps accepted projections intact when edits, deletion or selection are rejected", async () => {
    const store = useUserProfileStore();
    await store.loadProfiles();
    const before = JSON.parse(JSON.stringify(store.profiles));
    storageMocks.persistProfile.mockRejectedValue(Error("conflict"));
    storageMocks.deleteProfile.mockRejectedValue(Error("conflict"));
    storageMocks.saveSettings.mockRejectedValue(Error("conflict"));
    await expect(
      store.updateProfile("profile-1", { content: "draft" })
    ).rejects.toThrow("conflict");
    await expect(store.deleteProfile("profile-1")).rejects.toThrow("conflict");
    await expect(store.selectGlobalProfile(null)).rejects.toThrow("conflict");
    expect(store.profiles).toEqual(before);
    expect(store.globalProfileId).toBe("profile-1");
  });
  it("keeps an editor's supplied revision instead of silently rebasing it onto a newer projection", async () => {
    const store = useUserProfileStore();
    store.profiles = [createProfile({ repositoryRevision: 8 })];
    storageMocks.persistProfile.mockRejectedValue(Error("stale"));
    await expect(
      store.updateProfile("profile-1", {
        content: "old draft",
        repositoryRevision: 2,
      })
    ).rejects.toThrow("stale");
    expect(storageMocks.persistProfile.mock.calls[0][0]).toMatchObject({
      content: "old draft",
      repositoryRevision: 2,
    });
    expect(store.profiles[0].repositoryRevision).toBe(8);
  });
  it("reloads again when invalidation arrives during an older in-flight snapshot", async () => {
    let resolve!: (value: unknown) => void;
    storageMocks.loadProfilesState
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          })
      )
      .mockResolvedValueOnce({
        profiles: [],
        globalProfileId: null,
        settingsRevision: 3,
        issues: [],
      });
    const store = useUserProfileStore();
    const first = store.loadProfiles();
    const invalidation = store.loadProfiles(true);
    resolve({
      profiles: [createProfile()],
      globalProfileId: "profile-1",
      settingsRevision: 2,
      issues: [],
    });
    await Promise.all([first, invalidation]);
    expect(storageMocks.loadProfilesState).toHaveBeenCalledTimes(2);
    expect(store.profiles).toEqual([]);
    expect(store.settingsRevision).toBe(3);
  });
});
