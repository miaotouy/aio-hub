// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import koffi, { type LibraryHandle } from "koffi";
/** Run only inside an owned plugin process: foreign C calls can block or crash. */
export class NativeLibrary {
  private library?: LibraryHandle;
  private call?: ReturnType<LibraryHandle["func"]>;
  private free?: ReturnType<LibraryHandle["func"]>;
  private runtime = koffi.load(
    process.platform === "win32" ? "ucrtbase.dll" : null
  );
  private strnlen = this.runtime.func("strnlen", "size_t", [
    "void *",
    "size_t",
  ]);
  private copy = this.runtime.func("memcpy", "void", [
    "void *",
    "void *",
    "size_t",
  ]);
  load(filename: string) {
    if (this.library) throw new Error("原生库已加载");
    const library = koffi.load(filename);
    try {
      this.call = library.func("call", "void *", ["str", "str"]);
      try {
        this.free = library.func("free_string", "void", ["void *"]);
      } catch {
        this.free = undefined;
      }
      this.library = library;
    } catch (error) {
      library.unload();
      throw error;
    }
  }
  invoke(method: string, payload: string): string {
    if (!this.call) throw new Error("原生库尚未加载");
    const pointer = this.call(method, payload);
    if (!pointer) throw new Error("插件函数返回空指针");
    try {
      const length = Number(this.strnlen(pointer, 16 * 1024 ** 2 + 1));
      if (length > 16 * 1024 ** 2) throw new Error("插件返回值超过 16 MiB");
      const bytes = Buffer.alloc(length);
      if (length) this.copy(bytes, pointer, length);
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } finally {
      this.free?.(pointer);
    }
  }
  close() {
    this.call = undefined;
    this.free = undefined;
    this.library?.unload();
    this.library = undefined;
  }
}
