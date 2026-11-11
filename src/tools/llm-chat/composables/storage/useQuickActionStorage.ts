// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { toRaw } from "vue";
import { backendQuickActionsClient as client } from "@/services/backend-quick-actions-client";
import type { QuickActionSet } from "../../../../shared/quick-actions/types";
import type { QuickActionMutation } from "@/shared/runtime/quick-actions";
import { stableJson } from "@/shared/runtime/json";
import type { JsonValue } from "@/shared/runtime/tools";
interface DraftQueue {
  tail: Promise<unknown>;
  pending?: QuickActionMutation;
}
const drafts = new WeakMap<QuickActionSet, DraftQueue>();
const deletions = new Map<string, QuickActionMutation>();
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
async function send(command: QuickActionMutation, onRejected: () => void) {
  try {
    return await client.mutate(command);
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (
      code?.startsWith("QUICK_ACTION_") ||
      code === "INVALID_ARGUMENTS" ||
      code === "FRAME_TOO_LARGE"
    )
      onRejected();
    throw error;
  }
}
/** A draft keeps its original version through refreshes; uncertain writes retry the exact accepted command first. */
export function useQuickActionStorage() {
  function saveSetContent(id: string, draft: QuickActionSet) {
    if (draft.id !== id)
      return Promise.reject(new Error("快捷操作保存目标已变化"));
    const snapshot = copy(draft);
    delete snapshot.repositoryRevision;
    const owner = toRaw(draft);
    let state = drafts.get(owner);
    if (!state) {
      state = { tail: Promise.resolve() };
      drafts.set(owner, state);
    }
    const queue = state;
    const task = queue.tail
      .catch(() => {})
      .then(async () => {
        if (queue.pending) {
          const previous = queue.pending;
          const receipt = await send(previous, () => {
            queue.pending = undefined;
          });
          draft.repositoryRevision = receipt.sets.find(
            (s) => s.id === id
          )!.revision!;
          queue.pending = undefined;
          if (
            stableJson(previous.upserts[0].set as unknown as JsonValue) ===
            stableJson(snapshot as unknown as JsonValue)
          )
            return receipt;
        }
        const command: QuickActionMutation = {
          operationId: crypto.randomUUID(),
          upserts: [
            {
              expectedRevision: draft.repositoryRevision ?? null,
              set: snapshot,
            },
          ],
          deletes: [],
        };
        queue.pending = command;
        const receipt = await send(command, () => {
          queue.pending = undefined;
        });
        draft.repositoryRevision = receipt.sets.find(
          (s) => s.id === id
        )!.revision!;
        queue.pending = undefined;
        return receipt;
      });
    queue.tail = task;
    return task;
  }
  async function deleteSets(sets: QuickActionSet[]) {
    const targets = sets.map((set) => ({
      id: set.id,
      expectedRevision: set.repositoryRevision!,
    }));
    const key = stableJson(targets as unknown as JsonValue);
    const command = deletions.get(key) ?? {
      operationId: crypto.randomUUID(),
      upserts: [],
      deletes: targets,
    };
    deletions.set(key, command);
    const receipt = await send(command, () => {
      deletions.delete(key);
    });
    deletions.delete(key);
    return receipt;
  }
  return { read: () => client.read(), saveSetContent, deleteSets };
}
