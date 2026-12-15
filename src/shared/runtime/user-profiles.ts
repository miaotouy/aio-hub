// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { UserProfile } from "../user-profiles/types";
export interface UserProfileWriteCommand {
  operationId: string;
  expectedRevision: number | null;
  profile: UserProfile;
}
export interface UserProfileIdentityCommand {
  operationId: string;
  expectedRevision: number;
  id: string;
}
export interface UserProfileSelectionCommand {
  operationId: string;
  expectedRevision: number;
  globalProfileId: string | null;
}
export interface UserProfileReceipt {
  id: string | null;
  revision: number;
  deleted: boolean;
  globalProfileId: string | null;
  settingsRevision: number;
}
export interface UserProfileRepositorySnapshot {
  profiles: UserProfile[];
  globalProfileId: string | null;
  settingsRevision: number;
  issues: Array<{ id: string; message: string; code?: string }>;
}
export interface UserProfileRepositoryRpc {
  "userProfiles.list": { params: null; result: UserProfileRepositorySnapshot };
  "userProfiles.get": { params: { id: string }; result: UserProfile | null };
  "userProfiles.resolve": {
    params: { agentUserProfileId?: string | null };
    result: UserProfile | null;
  };
  "userProfiles.markUsed": {
    params: { id: string; operationId: string };
    result: UserProfileReceipt;
  };
  "userProfiles.save": {
    params: UserProfileWriteCommand;
    result: UserProfileReceipt;
  };
  "userProfiles.delete": {
    params: UserProfileIdentityCommand;
    result: UserProfileReceipt;
  };
  "userProfiles.selectGlobal": {
    params: UserProfileSelectionCommand;
    result: UserProfileReceipt;
  };
  "userProfiles.previewFile": {
    params: { id: string };
    result: { document: UserProfile; fileHash: string };
  };
  "userProfiles.refreshFile": {
    params: Omit<UserProfileIdentityCommand, "expectedRevision"> & {
      expectedRevision: number | null;
      expectedFileHash?: string;
    };
    result: { receipt: UserProfileReceipt; profile: UserProfile | null };
  };
}
export const USER_PROFILE_REPOSITORY_METHODS = [
  "userProfiles.list",
  "userProfiles.get",
  "userProfiles.resolve",
  "userProfiles.markUsed",
  "userProfiles.save",
  "userProfiles.delete",
  "userProfiles.selectGlobal",
  "userProfiles.previewFile",
  "userProfiles.refreshFile",
] as const satisfies readonly (keyof UserProfileRepositoryRpc)[];
export function createUserProfileRepositoryClient(transport: {
  call<M extends keyof UserProfileRepositoryRpc>(
    method: M,
    payload: UserProfileRepositoryRpc[M]["params"]
  ): Promise<UserProfileRepositoryRpc[M]["result"]>;
}) {
  return {
    list: () => transport.call("userProfiles.list", null),
    get: (id: string) => transport.call("userProfiles.get", { id }),
    resolve: (agentUserProfileId?: string | null) =>
      transport.call("userProfiles.resolve", { agentUserProfileId }),
    markUsed: (id: string, operationId: string) =>
      transport.call("userProfiles.markUsed", { id, operationId }),
    save: (command: UserProfileWriteCommand) =>
      transport.call("userProfiles.save", command),
    delete: (command: UserProfileIdentityCommand) =>
      transport.call("userProfiles.delete", command),
    selectGlobal: (command: UserProfileSelectionCommand) =>
      transport.call("userProfiles.selectGlobal", command),
    previewFile: (id: string) =>
      transport.call("userProfiles.previewFile", { id }),
    refreshFile: (
      command: UserProfileRepositoryRpc["userProfiles.refreshFile"]["params"]
    ) => transport.call("userProfiles.refreshFile", command),
  };
}
export const USER_PROFILES_CHANGED_EVENT = "user-profiles://changed";
