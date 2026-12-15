// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed, shallowRef, ref } from "vue";
import {
  editorConflictSource,
  editorCopy,
  mergeEditorChanges,
  type EditorConflict,
  type EditorVersion,
} from "@/utils/editorConflict";

type Source = EditorConflict["source"];
interface EditorPorts<T> {
  initial: T;
  draft: () => T;
  apply: (value: T) => void;
  write: (value: T) => Promise<T>;
  read: () => Promise<T | null>;
  preview: () => Promise<EditorVersion<T>>;
  acceptFile: (version: EditorVersion<T>) => Promise<T | null>;
  reload?: () => Promise<T | null>;
}

/** Owned by one open editor, never by a global entity ID. Only an acknowledged save advances its base. */
export function createEditorSession<T extends object>(ports: EditorPorts<T>) {
  let base = editorCopy(ports.initial);
  const other = shallowRef<EditorVersion<T> | null>(null);
  const failure = shallowRef<EditorConflict | null>(null);
  const busy = ref(false);
  const conflict = computed<EditorConflict | null>(() => {
    if (failure.value) return failure.value;
    const version = other.value;
    if (!version) return null;
    return {
      source: version.fileHash ? "file" : "saved",
      differences: mergeEditorChanges(base, ports.draft(), version.document)
        .differences,
    };
  });
  function show(version: EditorVersion<T>) {
    other.value = editorCopy(version);
    failure.value = null;
  }
  async function review(source: Source) {
    try {
      if (source === "file") show(await ports.preview());
      else {
        const document = await ports.read();
        if (!document) throw new Error("原配置已删除，请复制需要保留的草稿。");
        show({ document });
      }
    } catch (error) {
      other.value = null;
      failure.value = {
        source,
        differences: [],
        error:
          error instanceof Error ? error.message : "读取最新内容失败，请重试",
      };
    }
  }
  function reset(document: T) {
    base = editorCopy(document);
    other.value = null;
    failure.value = null;
    ports.apply(editorCopy(document));
  }
  async function write(submitted: T, value: T) {
    const accepted = await ports.write(value);
    // A settings autosave may finish while the next edit is already in the form.
    const current = mergeEditorChanges(
      submitted,
      ports.draft(),
      accepted
    ).merged;
    base = editorCopy(accepted);
    other.value = null;
    failure.value = null;
    ports.apply(current);
    return true;
  }
  async function perform(
    action: "save" | "keep" | "reload" | "retry" | "preview"
  ): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true;
    try {
      if (action === "retry" || action === "preview") {
        await review(
          action === "preview" ? "file" : (conflict.value?.source ?? "saved")
        );
        return false;
      }
      if (failure.value) return false;
      if (!other.value && action === "save") {
        const input = editorCopy(ports.draft());
        try {
          return await write(input, ports.draft());
        } catch (error) {
          const source = editorConflictSource(error);
          if (!source) throw error;
          await review(source);
        }
      }
      const version = other.value;
      if (!version) return false;
      const submitted = editorCopy(ports.draft());
      const checked = mergeEditorChanges(base, submitted, version.document);
      // External files need explicit acceptance, even when their edits are independent.
      if (action === "save" && (version.fileHash || checked.overlaps))
        return false;
      const latest = version.fileHash
        ? await ports.acceptFile(version)
        : action === "reload"
          ? await (ports.reload ?? ports.read)()
          : version.document;
      if (!latest) {
        await review("saved");
        return false;
      }
      if (action === "reload") {
        reset(latest);
        return true;
      }
      if (version.fileHash) show({ document: latest });
      const merged = mergeEditorChanges(base, submitted, latest).merged;
      return await write(submitted, merged);
    } catch (error) {
      const source = editorConflictSource(error);
      if (!source) throw error;
      await review(source);
      return false;
    } finally {
      busy.value = false;
    }
  }
  return { conflict, busy, show, perform };
}
