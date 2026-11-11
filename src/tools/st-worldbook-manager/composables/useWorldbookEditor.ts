// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ref, watch } from "vue";
import type { STWorldbook } from "../../../shared/worldbook/types";
import type {
  WorldbookSnapshot,
  WorldbookChange,
  WorldbooksReceipt,
} from "@/shared/runtime/worldbooks";
interface Client {
  readWorldbook(id: string): Promise<WorldbookSnapshot>;
  discardPending?(id: string): Promise<void>;
  writeChanges(changes: WorldbookChange[]): Promise<WorldbooksReceipt>;
}
interface Draft {
  id: string;
  revision: string;
  book: STWorldbook;
  saved: string;
  error: string;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** The saved projection never replaces dirty editor drafts; queued work retains its book identity. */
export function createWorldbookEditor(client: Client) {
  const currentBook = ref<STWorldbook | null>(null),
    loading = ref(false),
    saving = ref(false),
    saveError = ref("");
  const forms = new Map<string, Draft>();
  let active: Draft | undefined,
    writes: Promise<unknown> = Promise.resolve(),
    reading = 0,
    applying = false;
  const text = (book: STWorldbook) => JSON.stringify(book);
  const dirty = (form: Draft) => text(form.book) !== form.saved;
  function show(form: Draft) {
    applying = true;
    active = form;
    currentBook.value = clone(form.book);
    form.book = currentBook.value;
    saveError.value = form.error;
    applying = false;
  }
  const stop = watch(
    currentBook,
    (value) => {
      if (!applying && active && value) active.book = value;
    },
    { deep: true, flush: "sync" }
  );
  function recordError(form: Draft, error: unknown) {
    form.error =
      error instanceof Error
        ? error.message
        : "世界书保存失败，请保留编辑并重试";
    if (active === form) saveError.value = form.error;
  }
  function enqueue<T>(work: () => Promise<T>) {
    const task = writes.catch(() => {}).then(work);
    writes = task;
    return task;
  }
  function persist(form: Draft) {
    return enqueue(async () => {
      if (forms.get(form.id) !== form || !dirty(form)) return;
      const content = clone(form.book),
        sent = text(content);
      if (active === form) saving.value = true;
      try {
        const receipt = await client.writeChanges([
          { id: form.id, expectedRevision: form.revision, content },
        ]);
        form.revision = receipt.results.find(
          (item) => item.id === form.id
        )!.revision!;
        form.saved = sent;
        form.error = "";
        if (active === form) saveError.value = "";
      } catch (error) {
        recordError(form, error);
        throw error;
      } finally {
        if (active === form) saving.value = false;
      }
    });
  }
  async function open(id: string, force = false) {
    const turn = ++reading;
    loading.value = true;
    if (active && dirty(active) && !force) void persist(active).catch(() => {});
    try {
      if (force) {
        await writes.catch(() => {});
        await client.discardPending?.(id);
      }
      let form = forms.get(id);
      if (force || !form || !dirty(form)) {
        const snapshot = await client.readWorldbook(id);
        if (turn !== reading) return;
        form = {
          id,
          revision: snapshot.revision,
          book: clone(snapshot.content),
          saved: text(snapshot.content),
          error: "",
        };
        forms.set(id, form);
      }
      if (turn === reading) {
        show(form);
        saving.value = false;
      }
    } catch (error) {
      if (turn === reading) {
        saveError.value =
          error instanceof Error ? error.message : "世界书加载失败，请重新加载";
        if (active?.id !== id) {
          active = undefined;
          currentBook.value = null;
        }
      }
    } finally {
      if (turn === reading) loading.value = false;
    }
  }
  function captureSave() {
    const form = active;
    return () => (form ? persist(form) : Promise.resolve());
  }
  async function transfer(targetId: string, uid: number, move: boolean) {
    const form = active;
    if (!form || targetId === form.id) throw new Error("请选择另一本世界书");
    const targetDraft = forms.get(targetId);
    if (targetDraft && dirty(targetDraft)) await persist(targetDraft);
    loading.value = true;
    try {
      await enqueue(async () => {
        if (forms.get(form.id) !== form)
          throw new Error("世界书编辑内容已重新加载，请重试");
        const source = clone(form.book),
          entry = source.entries[uid];
        if (!entry) throw new Error("待移动或复制的条目已删除，请重新选择");
        const target = await client.readWorldbook(targetId);
        const content = clone(target.content);
        let nextUid = Date.now();
        while (content.entries[nextUid]) nextUid++;
        content.entries[nextUid] = { ...clone(entry), uid: nextUid };
        const changes: WorldbookChange[] = [
          { id: targetId, expectedRevision: target.revision, content },
        ];
        if (move) {
          delete source.entries[uid];
          changes.push({
            id: form.id,
            expectedRevision: form.revision,
            content: source,
          });
        }
        const receipt = await client.writeChanges(changes);
        if (move) {
          form.revision = receipt.results.find(
            (item) => item.id === form.id
          )!.revision!;
          form.book = source;
          form.saved = text(source);
          form.error = "";
          if (active === form) show(form);
        }
        // A clean target draft may be reread on entry; dirty drafts have been saved above.
        forms.delete(targetId);
      });
    } finally {
      loading.value = false;
    }
  }
  return {
    currentBook,
    loading,
    saving,
    saveError,
    open,
    captureSave,
    transfer,
    dispose: stop,
  };
}
