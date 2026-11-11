// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { toRaw } from "vue";
import { defineStore } from "pinia";
import { useQuickActionStorage } from "../composables/storage/useQuickActionStorage";
import type {
  QuickAction,
  QuickActionSet,
  QuickActionSetMetadata,
} from "../../../shared/quick-actions/types";
import { QUICK_ACTIONS_CHANGED_EVENT } from "@/shared/runtime/quick-actions";
import { listen } from "@/platform/native/events";
import { hasNativeRuntimeMarker } from "@/platform/core/env";
import { createModuleErrorHandler } from "@/utils/errorHandler";
const errors = createModuleErrorHandler("llm-chat/quickActionStore");
const loading = new WeakMap<
  object,
  { promise: Promise<void>; again: boolean }
>();
const observing = new WeakSet<object>();
const creations = new WeakMap<object, Map<string, QuickActionSet>>();
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const metadata = (set: QuickActionSet): QuickActionSetMetadata => ({
  id: set.id,
  name: set.name,
  description: set.description,
  actionCount: set.actions.length,
  isEnabled: set.isEnabled,
  updatedAt: set.updatedAt,
});
export const useQuickActionStore = defineStore("llmChatQuickAction", {
  state: () => ({
    quickActionSets: [] as QuickActionSetMetadata[],
    loadedSets: new Map<string, QuickActionSet>(),
    revision: null as string | null,
    error: "",
  }),
  actions: {
    initializeSync() {
      const owner = toRaw(this);
      if (observing.has(owner) || !hasNativeRuntimeMarker()) return;
      observing.add(owner);
      let disposed = false,
        unlisten: (() => void) | undefined;
      const stop = this.$dispose.bind(this);
      this.$dispose = () => {
        disposed = true;
        unlisten?.();
        observing.delete(owner);
        stop();
      };
      void listen(QUICK_ACTIONS_CHANGED_EVENT, () => {
        if (!disposed) void this.loadQuickActions().catch(() => {});
      })
        .then((fn) => {
          if (disposed) fn();
          else {
            unlisten = fn;
            void this.loadQuickActions().catch(() => {});
          }
        })
        .catch((error) => {
          observing.delete(owner);
          errors.handle(error, {
            userMessage: "快捷操作同步连接失败，请重新打开窗口",
          });
        });
    },
    async loadQuickActions() {
      this.initializeSync();
      const owner = toRaw(this),
        active = loading.get(owner);
      if (active) {
        active.again = true;
        return active.promise;
      }
      const entry = { again: false, promise: Promise.resolve() };
      loading.set(owner, entry);
      entry.promise = (async () => {
        try {
          do {
            entry.again = false;
            const snapshot = await useQuickActionStorage().read();
            this.loadedSets = new Map(
              snapshot.sets.map((set) => [set.id, set])
            );
            this.quickActionSets = snapshot.sets.map(metadata);
            this.revision = snapshot.revision;
            this.error = "";
          } while (entry.again);
        } catch (error) {
          this.error =
            error instanceof Error ? error.message : "快捷操作加载失败，请重试";
          throw error;
        } finally {
          if (loading.get(owner) === entry) loading.delete(owner);
        }
      })();
      return entry.promise;
    },
    async ensureSetsLoaded(_ids: string[]) {
      if (this.revision === null) await this.loadQuickActions();
    },
    async getQuickActionSet(id: string): Promise<QuickActionSet | null> {
      if (this.revision === null) await this.loadQuickActions();
      return this.loadedSets.has(id) ? copy(this.loadedSets.get(id)!) : null;
    },
    async persistDraft(draft: QuickActionSet) {
      try {
        await useQuickActionStorage().saveSetContent(draft.id, draft);
        await this.loadQuickActions();
      } catch (error) {
        this.error =
          error instanceof Error ? error.message : "快捷操作保存失败，请重试";
        throw error;
      }
    },
    async createQuickActionSet(name: string) {
      return this.importQuickActionSet(name, { actions: [] });
    },
    async importQuickActionSet(
      name: string,
      data: {
        actions: QuickAction[];
        description?: string;
        isEnabled?: boolean;
      }
    ): Promise<string> {
      const owner = toRaw(this),
        key = JSON.stringify([name, data]);
      let pending = creations.get(owner);
      if (!pending) {
        pending = new Map();
        creations.set(owner, pending);
      }
      const draft = pending.get(key) ?? {
        id: "qa-" + crypto.randomUUID(),
        name,
        actions: copy(data.actions),
        description: data.description ?? "",
        isEnabled: data.isEnabled ?? true,
        updatedAt: new Date().toISOString(),
      };
      pending.set(key, draft);
      try {
        await this.persistDraft(draft);
        pending.delete(key);
        return draft.id;
      } catch (error) {
        if ((error as { code?: string })?.code?.startsWith("QUICK_ACTION_"))
          pending.delete(key);
        throw error;
      }
    },
    async renameQuickActionSet(
      id: string,
      name: string,
      original?: QuickActionSet
    ) {
      const draft = original ?? (await this.getQuickActionSet(id));
      if (!draft) throw new Error("快捷操作组已删除，请重新选择");
      draft.name = name;
      draft.updatedAt = new Date().toISOString();
      await this.persistDraft(draft);
    },
    async updateQuickActionSet(id: string, updates: Partial<QuickActionSet>) {
      if (updates.id !== undefined && updates.id !== id)
        throw new Error("快捷操作编辑目标已变化");
      // Full editor drafts carry their own version; partial toolbar changes start from the current projection.
      const draft =
        updates.id === id && Array.isArray(updates.actions)
          ? (updates as QuickActionSet)
          : (Object.assign(
              (await this.getQuickActionSet(id)) ?? {},
              updates
            ) as QuickActionSet);
      if (draft.id !== id) throw new Error("快捷操作组已删除，请重新选择");
      draft.updatedAt = new Date().toISOString();
      await this.persistDraft(draft);
    },
    async deleteQuickActionSet(id: string) {
      return this.deleteQuickActionSets([id]);
    },
    async deleteQuickActionSets(ids: string[], targets?: QuickActionSet[]) {
      const sets =
        targets ??
        (await Promise.all(ids.map((id) => this.getQuickActionSet(id)))).filter(
          (set): set is QuickActionSet => !!set
        );
      if (sets.length !== ids.length)
        throw new Error("部分快捷操作组已变化，请重新选择");
      if (!sets.length) return;
      try {
        await useQuickActionStorage().deleteSets(sets);
        await this.loadQuickActions();
      } catch (error) {
        this.error =
          error instanceof Error ? error.message : "快捷操作删除失败，请重试";
        throw error;
      }
    },
    async duplicateQuickActionSet(id: string): Promise<string | null> {
      const source = await this.getQuickActionSet(id);
      if (!source) return null;
      return this.importQuickActionSet(source.name + " (副本)", source);
    },
    async getActiveActions(ids: string[]): Promise<QuickActionSet[]> {
      await this.ensureSetsLoaded(ids);
      return ids
        .map((id) => this.loadedSets.get(id))
        .filter((set): set is QuickActionSet => !!set && set.isEnabled)
        .map(copy);
    },
  },
});
