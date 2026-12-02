// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import {
  canonicalPath,
  withinPath,
} from "../../background-runtime/host/file-security";

/** One backend reservation covers all source/destination aliases and their descendants. */
export class FileOperationLanes {
  private pending = new Set<{
    paths: string[];
    mode: "read" | "write";
    done: Promise<void>;
  }>();
  async run<T>(
    paths: string[],
    signal: AbortSignal,
    action: () => Promise<T>,
    mode: "read" | "write" = "write"
  ): Promise<T> {
    signal.throwIfAborted();
    const resolved = [
      ...new Set(await Promise.all(paths.map(canonicalPath))),
    ].sort();
    signal.throwIfAborted();
    const previous = [...this.pending]
      .filter(
        (entry) =>
          (mode === "write" || entry.mode === "write") &&
          entry.paths.some((a) =>
            resolved.some((b) => withinPath(a, b) || withinPath(b, a))
          )
      )
      .map((entry) => entry.done);
    let release!: () => void;
    const entry = {
      paths: resolved,
      mode,
      done: new Promise<void>((resolve) => {
        release = resolve;
      }),
    };
    this.pending.add(entry);
    try {
      await waitForOwnerOperation(() => Promise.all(previous), signal);
      signal.throwIfAborted();
      return await action();
    } finally {
      this.pending.delete(entry);
      release();
    }
  }
}
