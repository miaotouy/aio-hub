// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

/** Save the latest batch state without queuing a full session write per notification. */
export function createToolStatusCheckpoint(save: () => void | Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let dirty = false;
  let failed = false;
  let error: unknown;
  const flush = async (): Promise<void> => {
    clearTimeout(timer);
    timer = undefined;
    while (true) {
      if (running) {
        await running;
        continue;
      }
      if (failed) throw error;
      if (!dirty) return;
      dirty = false;
      running = Promise.resolve()
        .then(save)
        .catch((cause) => {
          failed = true;
          error = cause;
          throw cause;
        })
        .finally(() => {
          running = undefined;
        });
    }
  };
  return {
    schedule() {
      dirty = true;
      if (timer || running || failed) return;
      timer = setTimeout(() => {
        timer = undefined;
        // The orchestration boundary observes persistence failures through flush.
        void flush().catch(() => {});
      }, 50);
    },
    flush,
  };
}
