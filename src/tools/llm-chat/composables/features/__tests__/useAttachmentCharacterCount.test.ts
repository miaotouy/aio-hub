// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { effectScope, nextTick, ref } from "vue";
import { expect, it, vi } from "vitest";
import { useAttachmentCharacterCount } from "../useAttachmentCharacterCount";
import type { Asset } from "@/types/asset-management";
import type {
  ChatAttachmentTextCommand,
  ChatAttachmentTextResult,
} from "@/shared/runtime/chat-attachment-text";
const file = (id: string) => ({ id, name: id + ".txt" }) as Asset;
it("projects only the latest attachment count, cancels replaced/disposed observers, and keeps reading failures local", async () => {
  const pending: Array<{
    resolve: (v: ChatAttachmentTextResult) => void;
    reject: (e: Error) => void;
  }> = [];
  const client = {
    read: vi.fn(
      (_command: ChatAttachmentTextCommand) =>
        new Promise<ChatAttachmentTextResult>((resolve, reject) =>
          pending.push({ resolve, reject })
        )
    ),
    cancel: vi.fn(async () => true),
  };
  const errors = vi.fn();
  const scope = effectScope();
  const source = ref({
    attachments: [file("first")],
    modelId: "model",
    profileId: "profile",
    messageDepth: 0,
  });
  const count = scope.run(() =>
    useAttachmentCharacterCount(() => source.value, client, errors)
  )!;
  source.value.attachments = [file("second")];
  await nextTick();
  expect(client.cancel).toHaveBeenCalledWith(
    client.read.mock.calls[0][0].requestId
  );
  pending[1].resolve({ characterCount: 23, texts: [] });
  await vi.waitFor(() => expect(count.value).toBe(23));
  pending[0].resolve({ characterCount: 999, texts: [] });
  await nextTick();
  expect(count.value).toBe(23);
  source.value.messageDepth = 3;
  await nextTick();
  pending[2].reject(new Error("unavailable"));
  await vi.waitFor(() => expect(errors).toHaveBeenCalledTimes(1));
  expect(count.value).toBe(0);
  source.value.attachments = [file("third")];
  await nextTick();
  scope.stop();
  expect(client.cancel).toHaveBeenLastCalledWith(
    client.read.mock.calls[3][0].requestId
  );
  pending[3].resolve({ characterCount: 888, texts: [] });
  await nextTick();
  expect(count.value).toBe(0);
});
it("skips unavailable bindings and empty attachments while metadata changes re-read authoritative material", async () => {
  const client = {
    read: vi.fn(async () => ({ characterCount: 7, texts: [] })),
    cancel: vi.fn(async () => true),
  };
  const source = ref<{
    attachments: Asset[];
    modelId?: string;
    profileId?: string;
  }>({ attachments: [file("first")] });
  const scope = effectScope();
  const count = scope.run(() =>
    useAttachmentCharacterCount(() => source.value, client, vi.fn())
  )!;
  expect(client.read).not.toHaveBeenCalled();
  source.value.modelId = "model";
  source.value.profileId = "profile";
  await nextTick();
  await vi.waitFor(() => expect(count.value).toBe(7));
  source.value.attachments[0].name = "changed.txt";
  await nextTick();
  expect(client.read).toHaveBeenCalledTimes(2);
  source.value.attachments = [];
  await nextTick();
  expect(count.value).toBe(0);
  scope.stop();
});
