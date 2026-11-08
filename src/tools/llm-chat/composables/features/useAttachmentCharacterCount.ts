// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, watch } from "vue";
import type { Asset } from "@/types/asset-management";
import type {
  ChatAttachmentTextCommand,
  ChatAttachmentTextResult,
} from "@/shared/runtime/chat-attachment-text";
interface Client {
  read(command: ChatAttachmentTextCommand): Promise<ChatAttachmentTextResult>;
  cancel(requestId: string): Promise<boolean>;
}
/** A reading projection only. Body edits stay local and never restart an attachment read. */
export function useAttachmentCharacterCount(
  source: () => {
    attachments?: readonly Asset[];
    modelId?: string;
    profileId?: string;
    messageDepth?: number;
  },
  client: Client,
  onError: (error: unknown) => void
) {
  const count = ref(0);
  watch(
    source,
    async (value, _previous, onCleanup) => {
      count.value = 0;
      const assetIds = [
        ...new Set(value.attachments?.map((asset) => asset.id) ?? []),
      ];
      if (!assetIds.length || !value.modelId || !value.profileId) return;
      const requestId = crypto.randomUUID();
      let current = true,
        pending = true;
      onCleanup(() => {
        current = false;
        if (pending) void client.cancel(requestId).catch(() => {});
      });
      try {
        const result = await client.read({
          requestId,
          assetIds,
          modelId: value.modelId,
          profileId: value.profileId,
          messageDepth: value.messageDepth,
          purpose: "characters",
        });
        if (current) count.value = result.characterCount;
      } catch (error) {
        if (current) onError(error);
      } finally {
        pending = false;
      }
    },
    { deep: true, immediate: true }
  );
  return count;
}
