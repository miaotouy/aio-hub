// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { toRaw } from "vue";
import { defineStore } from "pinia";
import { useUserProfileStorage } from "../composables/storage/useUserProfileStorage";
import {
  type UserProfile,
  createDefaultUserProfileConfig,
} from "../../../shared/user-profiles/types";
import {
  USER_PROFILES_CHANGED_EVENT,
  type UserProfileRepositorySnapshot,
} from "@/shared/runtime/user-profiles";
import { listen } from "@/platform/native/events";
import { hasNativeRuntimeMarker } from "@/platform/core/env";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const errors = createModuleErrorHandler("user-profile-manager/store");
interface Loading {
  promise: Promise<boolean>;
  again: boolean;
}
// Pinia devtools wraps action receivers; raw identity owns subscriptions and in-flight reads.
const loading = new WeakMap<object, Loading>();
const observing = new WeakSet<object>();
export const useUserProfileStore = defineStore("llmChatUserProfile", {
  state: () => ({
    profiles: [] as UserProfile[],
    globalProfileId: null as string | null,
    settingsRevision: 1,
    issues: [] as UserProfileRepositorySnapshot["issues"],
  }),
  getters: {
    getProfileById: (state) => (id: string) =>
      state.profiles.find((profile) => profile.id === id),
    sortedProfiles: (state) =>
      [...state.profiles].sort(
        (a, b) =>
          Date.parse(b.lastUsedAt ?? "") - Date.parse(a.lastUsedAt ?? "") ||
          (b.lastUsedAt ? 1 : 0) - (a.lastUsedAt ? 1 : 0)
      ),
    globalProfile: (state) =>
      state.profiles.find((profile) => profile.id === state.globalProfileId) ??
      null,
    enabledProfiles(): UserProfile[] {
      return this.sortedProfiles.filter((profile) => profile.enabled !== false);
    },
    getEffectiveProfile: (state) => (agentUserProfileId?: string | null) =>
      state.profiles.find((profile) => profile.id === agentUserProfileId) ??
      state.profiles.find((profile) => profile.id === state.globalProfileId) ??
      null,
  },
  actions: {
    observeChanges() {
      const owner = toRaw(this);
      if (observing.has(owner) || !hasNativeRuntimeMarker()) return;
      observing.add(owner);
      const stop = this.$dispose.bind(this);
      let disposed = false,
        unlisten: (() => void) | undefined;
      this.$dispose = () => {
        disposed = true;
        unlisten?.();
        observing.delete(owner);
        stop();
      };
      void listen(USER_PROFILES_CHANGED_EVENT, () => {
        if (!disposed) void this.loadProfiles(true);
      })
        .then((fn) => {
          if (disposed) fn();
          else {
            unlisten = fn;
            void this.loadProfiles(true);
          }
        })
        .catch((error) => {
          observing.delete(owner);
          errors.handle(error, {
            userMessage: "用户档案同步连接失败，请重新打开窗口",
            showToUser: true,
          });
        });
    },
    async createProfile(
      name: string,
      content: string,
      options?: Partial<
        Omit<UserProfile, "id" | "createdAt" | "repositoryRevision">
      >
    ): Promise<string> {
      const profile: UserProfile = {
        ...createDefaultUserProfileConfig(),
        ...options,
        id: `user-profile-${crypto.randomUUID()}`,
        name,
        content,
        createdAt: new Date().toISOString(),
      };
      await this.saveProfileDraft(profile);
      return profile.id;
    },
    async saveProfileDraft(profile: UserProfile): Promise<void> {
      await useUserProfileStorage().persistProfile(profile);
      await this.loadProfiles(true);
    },
    async updateProfile(
      profileId: string,
      updates: Partial<Omit<UserProfile, "id" | "createdAt">>
    ): Promise<void> {
      const current = this.profiles.find((profile) => profile.id === profileId);
      if (!current) throw new Error("用户档案已删除，请重新加载");
      const draft = {
        ...JSON.parse(JSON.stringify(current)),
        ...updates,
        id: current.id,
        createdAt: current.createdAt,
      } as UserProfile;
      await this.saveProfileDraft(draft);
    },
    async deleteProfile(profileId: string): Promise<void> {
      const profile = this.profiles.find((item) => item.id === profileId);
      if (!profile) throw new Error("用户档案已删除，请重新加载");
      await useUserProfileStorage().deleteProfile(
        profileId,
        profile.repositoryRevision
      );
      await this.loadProfiles(true);
    },
    ensureProfileLoaded(profileId: string): UserProfile | null {
      return this.profiles.find((profile) => profile.id === profileId) ?? null;
    },
    async selectGlobalProfile(profileId: string | null): Promise<void> {
      await useUserProfileStorage().saveSettings({
        globalProfileId: profileId,
        settingsRevision: this.settingsRevision,
      });
      await this.loadProfiles(true);
    },
    updateLastUsed(profileId: string): void {
      void useUserProfileStorage()
        .markUsed(profileId)
        .then(() => this.loadProfiles(true))
        .catch((error) =>
          errors.handle(error, {
            userMessage: "更新档案使用时间失败",
            showToUser: false,
          })
        );
    },
    async toggleProfileEnabled(profileId: string): Promise<void> {
      const profile = this.profiles.find((item) => item.id === profileId);
      if (!profile) throw new Error("用户档案已删除，请重新加载");
      await this.updateProfile(profileId, {
        enabled: profile.enabled === false,
      });
    },
    async refreshProfileFromFile(
      profile: UserProfile,
      expectedFileHash?: string
    ): Promise<UserProfile | null> {
      const result = await useUserProfileStorage().refreshProfileFromFile(
        profile,
        expectedFileHash
      );
      await this.loadProfiles(true);
      return result.profile;
    },
    async loadProfiles(invalidate = false): Promise<boolean> {
      const owner = toRaw(this);
      this.observeChanges();
      const existing = loading.get(owner);
      if (existing) {
        if (invalidate) existing.again = true;
        return existing.promise;
      }
      const operation: Loading = {
        promise: Promise.resolve(false),
        again: false,
      };
      operation.promise = (async () => {
        let loaded = false;
        do {
          operation.again = false;
          try {
            const snapshot = await useUserProfileStorage().loadProfilesState();
            this.profiles = snapshot.profiles;
            this.globalProfileId = snapshot.profiles.some(
              (profile) => profile.id === snapshot.globalProfileId
            )
              ? snapshot.globalProfileId
              : null;
            this.settingsRevision = snapshot.settingsRevision;
            this.issues = snapshot.issues;
            loaded = true;
          } catch (error) {
            loaded = false;
            errors.handle(error, {
              userMessage: "加载用户档案失败，请重试",
              showToUser: true,
            });
          }
        } while (operation.again);
        return loaded;
      })().finally(() => {
        if (loading.get(owner) === operation) loading.delete(owner);
      });
      loading.set(owner, operation);
      return operation.promise;
    },
  },
});
