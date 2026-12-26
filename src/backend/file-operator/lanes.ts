// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import {
  waitForOwnerOperation,
  waitForOwnerTask,
} from "../../utils/waitForOwnerOperation";
import {
  canonicalPath,
  withinPath,
} from "../../background-runtime/host/file-security";
import { findMissingParents } from "./transfer-parents";

interface Reservation {
  paths: string[];
  mode: "read" | "write";
  done: Promise<void>;
  creating?: string;
}

/** One backend reservation covers all source/destination aliases and their descendants. */
export class FileOperationLanes {
  private pending = new Set<Reservation>();

  private async reserveParents(
    entry: Reservation,
    target: string,
    signal: AbortSignal
  ) {
    // A visible directory can still be rolled back. Check for a creator
    // even when the filesystem reports that every parent exists.
    for (;;) {
      signal.throwIfAborted();
      const { paths } = await findMissingParents(path.dirname(target));
      signal.throwIfAborted();
      const owner = [...this.pending].find(
        (other) => other.creating && withinPath(target, other.creating)
      );
      if (owner === entry) return;
      if (!owner) {
        entry.creating = paths[0];
        if (entry.creating) entry.paths.push(entry.creating);
        return;
      }
      await waitForOwnerTask(owner.done, signal);
    }
  }

  async run<T>(
    paths: string[],
    signal: AbortSignal,
    action: (reserveParents: (target: string) => Promise<void>) => Promise<T>,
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
    const entry: Reservation = {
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
      return await action((target) =>
        this.reserveParents(entry, target, signal)
      );
    } finally {
      this.pending.delete(entry);
      release();
    }
  }
}
