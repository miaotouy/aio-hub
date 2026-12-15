// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backendUserProfilesClient as client } from "@/services/backend-user-profiles-client";
import { isEntityId } from "@/shared/runtime/entity-id";
import { stableJson } from "@/shared/runtime/json";
import type { JsonValue } from "@/shared/runtime/tools";
import type {
  UserProfileWriteCommand,
  UserProfileIdentityCommand,
  UserProfileSelectionCommand,
} from "@/shared/runtime/user-profiles";
import { getAppConfigDir } from "@/utils/appPath";
import { join } from "@/platform/native/path";
import type { UserProfile } from "../../../../shared/user-profiles/types";
export interface UserProfileSettings {
  globalProfileId: string | null;
  settingsRevision: number;
}
interface DraftQueue {
  tail: Promise<unknown>;
  pending?: UserProfileWriteCommand;
}
const drafts = new WeakMap<UserProfile, DraftQueue>();
const pendingRefreshes = new Map<
  string,
  {
    id: string;
    expectedRevision: number | null;
    operationId: string;
    expectedFileHash?: string;
  }
>();
const pendingDeletes = new Map<string, UserProfileIdentityCommand>();
const pendingSelections = new Map<string, UserProfileSelectionCommand>();
/** Queues belong to an exact draft; a read from another window never rebases its revision. */
export function useUserProfileStorage() {
  async function getProfileDirPath(id: string) {
    if (!isEntityId(id)) throw new Error("用户档案标识无效");
    return join(
      await getAppConfigDir(),
      "user-profile-manager",
      "user-profiles",
      id
    );
  }
  async function getProfileConfigPath(id: string) {
    return join(await getProfileDirPath(id), "profile.json");
  }
  async function sendSave(command: UserProfileWriteCommand, draft: DraftQueue) {
    try {
      return await client.save(command);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code && /^(USER_PROFILE_|INVALID_|FRAME_TOO_LARGE$)/.test(code))
        draft.pending = undefined;
      throw error;
    }
  }
  function persistProfile(profile: UserProfile) {
    const snapshot = JSON.parse(JSON.stringify(profile)) as UserProfile;
    delete snapshot.repositoryRevision;
    const fingerprint = stableJson(snapshot as unknown as JsonValue);
    let queue = drafts.get(profile);
    if (!queue) {
      queue = { tail: Promise.resolve() };
      drafts.set(profile, queue);
    }
    const draft = queue;
    const task = draft.tail
      .catch(() => {})
      .then(async () => {
        // A timed-out accepted command must be resolved before sending the next local edit.
        if (draft.pending) {
          const pendingFingerprint = stableJson(
            draft.pending.profile as unknown as JsonValue
          );
          const receipt = await sendSave(draft.pending, draft);
          profile.repositoryRevision = receipt.revision;
          draft.pending = undefined;
          if (pendingFingerprint === fingerprint) return receipt;
        }
        const command: UserProfileWriteCommand = {
          operationId: crypto.randomUUID(),
          expectedRevision: profile.repositoryRevision ?? null,
          profile: snapshot,
        };
        draft.pending = command;
        const receipt = await sendSave(command, draft);
        profile.repositoryRevision = receipt.revision;
        draft.pending = undefined;
        return receipt;
      });
    draft.tail = task;
    return task;
  }
  async function deleteProfile(id: string, expectedRevision?: number) {
    if (expectedRevision === undefined)
      throw new Error("请重新加载用户档案后删除");
    const key = `${id}:${expectedRevision}`;
    let command = pendingDeletes.get(key);
    if (!command) {
      command = { id, expectedRevision, operationId: crypto.randomUUID() };
      pendingDeletes.set(key, command);
    }
    const receipt = await client.delete(command);
    pendingDeletes.delete(key);
    return receipt;
  }
  async function saveSettings(settings: UserProfileSettings) {
    const key = JSON.stringify(settings);
    let command = pendingSelections.get(key);
    if (!command) {
      command = {
        operationId: crypto.randomUUID(),
        expectedRevision: settings.settingsRevision,
        globalProfileId: settings.globalProfileId,
      };
      pendingSelections.set(key, command);
    }
    const receipt = await client.selectGlobal(command);
    pendingSelections.delete(key);
    return receipt;
  }
  return {
    loadProfilesState: () => client.list(),
    loadProfilesIndex: () => client.list(),
    loadProfiles: async () => (await client.list()).profiles,
    loadProfilesAll: async () => (await client.list()).profiles,
    loadProfile: (id: string) => client.get(id),
    loadSettings: async (): Promise<UserProfileSettings> => {
      const state = await client.list();
      return {
        globalProfileId: state.globalProfileId,
        settingsRevision: state.settingsRevision,
      };
    },
    persistProfile,
    markUsed: (id: string) => client.markUsed(id, crypto.randomUUID()),
    saveProfiles: async (profiles: UserProfile[]) => {
      for (const profile of profiles) await persistProfile(profile);
    },
    deleteProfile,
    saveSettings,
    refreshProfileFromFile: async (
      profile: UserProfile,
      expectedFileHash?: string
    ) => {
      const expectedRevision = profile.repositoryRevision ?? null;
      const key = JSON.stringify([
        profile.id,
        expectedRevision,
        expectedFileHash,
      ]);
      let command = pendingRefreshes.get(key);
      if (!command) {
        command = {
          id: profile.id,
          ...(expectedFileHash ? { expectedFileHash } : {}),
          expectedRevision,
          operationId: crypto.randomUUID(),
        };
        pendingRefreshes.set(key, command);
      }
      const result = await client.refreshFile(command);
      pendingRefreshes.delete(key);
      return result;
    },
    getProfileDirPath,
    getProfileConfigPath,
  };
}
