// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { reactive } from "vue";
import { createEditorSession } from "@/composables/useEditorSession";
import { editorCopy } from "@/utils/editorConflict";
import { backendUserProfilesClient } from "@/services/backend-user-profiles-client";
import type { UserProfile } from "@/shared/user-profiles/types";
import { useUserProfileStore } from "../stores/userProfileStore";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errors = createModuleErrorHandler("UserProfileEditor");
export function createProfileEditor(initial: UserProfile) {
  const store = useUserProfileStore();
  const draft = reactive(editorCopy(initial));
  // Keep one transport identity for retries, separate from input during an in-flight write.
  const transport = editorCopy(initial);
  let applying = false;
  function replace(target: UserProfile, value: UserProfile) {
    for (const key of Object.keys(target) as (keyof UserProfile)[])
      if (!Object.prototype.hasOwnProperty.call(value, key))
        Reflect.deleteProperty(target, key);
    Object.assign(target, value);
  }
  const session = createEditorSession<UserProfile>({
    initial,
    draft: () => draft,
    apply: (value) => {
      applying = true;
      try {
        replace(draft, value);
      } finally {
        applying = false;
      }
    },
    write: async (value) => {
      replace(transport, editorCopy(value));
      await store.saveProfileDraft(transport);
      return editorCopy(transport);
    },
    read: () => backendUserProfilesClient.get(initial.id),
    preview: () => backendUserProfilesClient.previewFile(initial.id),
    acceptFile: async ({ document, fileHash }) =>
      store.refreshProfileFromFile(document, fileHash),
  });
  let tail = Promise.resolve(true);
  function perform(action: Parameters<typeof session.perform>[0]) {
    const run = async () => {
      try {
        return await session.perform(action);
      } catch (error) {
        errors.error(error, "用户档案操作失败，草稿已保留");
        return false;
      }
    };
    tail = tail.then(run, run);
    return tail;
  }
  return {
    ...session,
    draft,
    perform,
    get applying() {
      return applying;
    },
  };
}
