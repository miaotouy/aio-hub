// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { PowerShellSession } from "../../background-runtime/host/powershell-session";
import { ToolRuntimeError } from "./types";

interface Slot {
  session?: PowerShellSession;
  readonly controller: AbortController;
  tail: Promise<void>;
  pending: number;
  idle?: ReturnType<typeof setTimeout>;
  closing?: Promise<void>;
}

/** A slot is reserved through approval and execution; the next task sees the resulting cwd. */
export class ConversationShells {
  private slots = new Map<string, Slot>();

  static key(agentId: string, chatSessionId: string) {
    return JSON.stringify([agentId, chatSessionId]);
  }

  status(key: string) {
    const slot = this.slots.get(key);
    return !slot?.closing && !slot?.session?.exited ? slot?.session : undefined;
  }

  run<T>(
    key: string,
    signal: AbortSignal,
    action: (slot: Slot, signal: AbortSignal) => Promise<T>
  ) {
    signal.throwIfAborted();
    let slot = this.slots.get(key);
    if (!slot) {
      if (this.slots.size >= 12)
        throw new ToolRuntimeError(
          "SHELL_SESSION_LIMIT",
          "会话 Shell 数量已满，请关闭不再使用的会话 Shell"
        );
      slot = {
        controller: new AbortController(),
        tail: Promise.resolve(),
        pending: 0,
      };
      this.slots.set(key, slot);
    }
    const current = slot;
    clearTimeout(current.idle);
    current.pending++;
    const operationSignal = AbortSignal.any([
      signal,
      current.controller.signal,
    ]);
    let rejectWaiting!: (reason: unknown) => void;
    const cancelledWhileQueued = new Promise<never>((_, reject) => {
      rejectWaiting = reject;
    });
    const abortWaiting = () => rejectWaiting(operationSignal.reason);
    operationSignal.addEventListener("abort", abortWaiting, { once: true });
    const task = current.tail.then(async () => {
      operationSignal.removeEventListener("abort", abortWaiting);
      operationSignal.throwIfAborted();
      if (current.session?.exited) current.session = undefined;
      return action(current, operationSignal);
    });
    const release = () => {
      if (
        --current.pending ||
        current.closing ||
        this.slots.get(key) !== current
      )
        return;
      if (!current.session || current.session.exited) this.slots.delete(key);
      else {
        current.idle = setTimeout(() => void this.close(key), 15 * 60 * 1000);
        current.idle.unref?.();
      }
    };
    current.tail = task.then(release, release);
    return Promise.race([task, cancelledWhileQueued]);
  }

  close(key: string): Promise<void> {
    const slot = this.slots.get(key);
    if (!slot) return Promise.resolve();
    if (slot.closing) return slot.closing;
    clearTimeout(slot.idle);
    slot.controller.abort(
      new ToolRuntimeError(
        "SHELL_SESSION_CLOSED",
        "会话 Shell 已关闭；下次执行将启动新环境"
      )
    );
    slot.closing = (async () => {
      try {
        await Promise.all([slot.session?.close(), slot.tail]);
      } finally {
        if (this.slots.get(key) === slot) this.slots.delete(key);
      }
    })();
    return slot.closing;
  }

  async closeAll() {
    await Promise.all([...this.slots.keys()].map((key) => this.close(key)));
  }
}
