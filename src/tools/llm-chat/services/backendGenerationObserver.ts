// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  ChatGenerationCursor,
  ChatGenerationRead,
  ChatGenerationSnapshot,
} from "@/shared/runtime/chat-generation";
import type { PreviewArtifact } from "@/shared/chat/preview-artifacts";
import type { ChatSessionDetail } from "@/shared/chat/session";
export type GenerationOutput = NonNullable<
  ChatGenerationRead["projection"]
>[number];
export const generationIsActive = (run: ChatGenerationSnapshot) =>
  ["queued", "running", "waitingApproval"].includes(run.status);
export function generationControlNode(
  run: ChatGenerationSnapshot,
  nodes?: ChatSessionDetail["nodes"]
): string | undefined {
  if (!generationIsActive(run) || run.awaitingStart) return;
  // Preparation can run before the first assistant is published.
  return (
    run.preparationNodeIds?.find(
      (id) => nodes?.[id]?.status === "generating"
    ) ??
    run.nodeIds[run.nodeIds.length - 1] ??
    (run.deferredAssistant && !run.pendingBranch
      ? (run.inputNodeIds?.[run.inputNodeIds.length - 1] ??
        run.preparationSourceId ??
        run.branchAnchorId)
      : undefined)
  );
}
interface Client {
  list(
    sessionId?: string,
    activeOnly?: boolean
  ): Promise<ChatGenerationSnapshot[]>;
  read(id: string, cursor?: ChatGenerationCursor): Promise<ChatGenerationRead>;
  cancel(id: string): Promise<ChatGenerationSnapshot>;
}
export interface GenerationObserverPorts {
  subscribeChanges?(wake: (ids: string[]) => void): Promise<() => void>;
  projectionCurrent?(run: ChatGenerationSnapshot): boolean;
  activeScan?(runs: ChatGenerationSnapshot[]): void;
  loaded(sessionId: string): boolean;
  sessionNodes(sessionId: string): ChatSessionDetail["nodes"] | undefined;
  needsProjection?(run: ChatGenerationSnapshot): boolean;
  ownership(run: ChatGenerationSnapshot): void;
  nativeToolPreview?(
    run: ChatGenerationSnapshot,
    preview: ChatGenerationRead["nativeToolPreview"]
  ): void;
  contextUsage?(
    run: ChatGenerationSnapshot,
    usage: ChatGenerationRead["contextUsage"]
  ): void;
  preparation?(run: ChatGenerationSnapshot, message?: string): void;
  usage?(run: ChatGenerationSnapshot, usage: ChatGenerationRead["usage"]): void;
  artifact?(nodeId: string, artifact: PreviewArtifact): void;
  project(
    run: ChatGenerationSnapshot,
    output: GenerationOutput[],
    signal: AbortSignal
  ): Promise<void | false>;
  settled(run: ChatGenerationSnapshot): void;
  error(error: unknown): void;
}
/** Renderer lifetime owns observation only. Explicit cancellation is a separate command. */
export class BackendGenerationObserver {
  private lifetime = new AbortController();
  private runs = new Map<string, ChatGenerationSnapshot>();
  private watching = new Map<string, Promise<ChatGenerationSnapshot>>();
  private unsubscribe?: () => void;
  private readonly hinted = new Set<string>();
  private readonly wakeReaders = new Map<string, () => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private scanPending?: Promise<void>;
  constructor(
    private client: Client,
    private ports: GenerationObserverPorts,
    private interval = 160
  ) {}
  ownsNode(id: string) {
    return [...this.runs.values()].some(
      (run) => run.nodeIds.includes(id) || generationControlNode(run) === id
    );
  }
  private remember(run: ChatGenerationSnapshot) {
    const previous = this.runs.get(run.id);
    if (
      previous &&
      (previous.revision > run.revision ||
        (!generationIsActive(previous) && generationIsActive(run)))
    )
      return;
    this.runs.set(run.id, run);
    this.ports.ownership(run);
  }
  private pause(ms: number, id?: string) {
    const signal = this.lifetime.signal;
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<void>((resolve, reject) => {
      const aborted = () => {
        if (id) this.wakeReaders.delete(id);
        clearTimeout(timer);
        reject(signal.reason);
      };
      const wake = () => {
        clearTimeout(timer);
        if (id) this.wakeReaders.delete(id);
        signal.removeEventListener("abort", aborted);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      if (id) this.wakeReaders.set(id, wake);
      signal.addEventListener("abort", aborted, { once: true });
    });
  }
  async attach(sessionId: string) {
    const runs = await this.client.list(sessionId);
    this.lifetime.signal.throwIfAborted();
    for (const run of runs) {
      this.remember(run);
      if (generationIsActive(run) || this.ports.needsProjection?.(run))
        this.watch(run.id);
    }
    // A run may settle between the session read and discovery. Its durable ownership
    // still prevents a stale window from repairing the older waiting node.
    return new Set(
      [...this.runs.values()]
        .filter((run) => run.sessionId === sessionId)
        .flatMap((run) => run.nodeIds)
    );
  }
  /** This observer is scoped to one mounted session. A short run may have
   * finished before its first active scan. Recover its ownership for tool groups. */
  async discoverSessionRuns(
    sessionId: string,
    count: number,
    activeIds: string[]
  ) {
    const unseen = activeIds.filter((id) => !this.runs.has(id));
    if (this.runs.size + unseen.length < count) {
      await this.attach(sessionId);
      return;
    }
    for (const id of activeIds) this.watch(id);
  }
  listenForChanges() {
    void this.ports
      .subscribeChanges?.((ids) => {
        for (const id of ids) {
          if (!this.watching.has(id)) continue;
          this.hinted.add(id);
          this.wakeReaders.get(id)?.();
        }
      })
      .then((stop) => {
        if (this.lifetime.signal.aborted) stop();
        else this.unsubscribe = stop;
      })
      .catch((e) => this.ports.error(e));
  }
  start() {
    if (this.timer || this.scanPending || this.lifetime.signal.aborted) return;
    this.listenForChanges();
    const scan = async () => {
      try {
        await this.scan();
      } catch (error) {
        if (!this.lifetime.signal.aborted) this.ports.error(error);
      }
      if (!this.lifetime.signal.aborted)
        this.timer = setTimeout(() => {
          this.timer = undefined;
          void scan();
        }, 1200);
    };
    void scan();
  }
  scan(): Promise<void> {
    if (this.scanPending) return this.scanPending;
    return (this.scanPending = (async () => {
      const runs = await this.client.list(undefined, true);
      this.lifetime.signal.throwIfAborted();
      this.ports.activeScan?.(runs);
      for (const run of runs)
        if (this.ports.loaded(run.sessionId)) {
          this.remember(run);
          this.watch(run.id);
        }
    })().finally(() => {
      this.scanPending = undefined;
    }));
  }
  watch(id: string): Promise<ChatGenerationSnapshot> {
    const existing = this.watching.get(id);
    if (existing) return existing;
    const task = this.observe(id).finally(() => {
      this.watching.delete(id);
      this.hinted.delete(id);
    });
    this.watching.set(id, task);
    void task.catch((error) => {
      if (!this.lifetime.signal.aborted) this.ports.error(error);
    });
    return task;
  }
  private async observe(id: string) {
    let cursor: ChatGenerationCursor | undefined;
    let appliedRevision: number | undefined;
    let nextReadAt = 0;
    const output = new Map<string, GenerationOutput>();
    while (true) {
      this.lifetime.signal.throwIfAborted();
      try {
        // Notifications wake an idle reader, while bursts share one read at the
        // configured cadence. A wakeup must not turn token delivery into UI polling.
        const delay = nextReadAt - Date.now();
        if (delay > 0) await this.pause(delay);
        this.hinted.delete(id);
        const startedAt = Date.now();
        const read = await this.client.read(id, cursor);
        // Push already coalesces backend writes. Keep passive polling slower.
        const cadence = this.unsubscribe
          ? Math.min(this.interval, 48)
          : this.interval;
        nextReadAt = read.hasMore ? 0 : startedAt + cadence;
        this.lifetime.signal.throwIfAborted();
        if (read.reconcile) {
          output.clear();
          for (const item of read.projection ?? [])
            output.set(item.nodeId, {
              ...item,
              parts: item.parts.slice(),
              activePartIds: item.activePartIds.slice(),
            });
        }
        let gap = false;
        for (const event of read.events) {
          if (
            !event.nodeId ||
            (event.type !== "part-start" &&
              event.type !== "part-delta" &&
              event.type !== "part-end")
          )
            continue;
          const item = output.get(event.nodeId);
          if (!item) {
            gap = true;
            break;
          }
          if (event.type === "part-start") {
            if (
              !event.part ||
              event.index === undefined ||
              event.index < 0 ||
              event.index > item.parts.length ||
              item.parts.some((part) => part.id === event.part!.id)
            ) {
              gap = true;
              break;
            }
            item.parts = item.parts.slice();
            item.parts.splice(event.index, 0, { ...event.part });
            item.activePartIds = [...item.activePartIds, event.part.id];
          } else if (event.type === "part-end") {
            item.activePartIds = item.activePartIds.filter(
              (id) => id !== event.partId
            );
          } else {
            const index = item.parts.findIndex(
              (part) => part.id === event.partId
            );
            const part = item.parts[index];
            if (
              !part ||
              event.offset === undefined ||
              event.delta === undefined ||
              event.offset > part.text.length ||
              part.text.slice(
                event.offset,
                event.offset + event.delta.length
              ) !==
                event.delta.slice(
                  0,
                  Math.max(0, part.text.length - event.offset)
                )
            ) {
              gap = true;
              break;
            }
            item.parts = item.parts.slice();
            item.parts[index] = {
              ...part,
              text:
                part.text +
                event.delta.slice(Math.max(0, part.text.length - event.offset)),
            };
          }
        }
        if (gap) {
          cursor = undefined;
          continue;
        }
        if (
          read.reconcile ||
          read.events.length ||
          appliedRevision !== read.snapshot.revision ||
          !generationIsActive(read.snapshot) ||
          this.ports.projectionCurrent?.(read.snapshot) === false
        ) {
          this.remember(read.snapshot);
          for (const { nodeId, artifact } of read.streamingArtifacts ?? [])
            this.ports.artifact?.(nodeId, artifact);
          const applied = await this.ports.project(
            read.snapshot,
            [...output.values()].map((item) => ({ ...item })),
            this.lifetime.signal
          );
          appliedRevision =
            applied === false ? undefined : read.snapshot.revision;
        }
        this.lifetime.signal.throwIfAborted();
        // Preview updates are transient and can arrive without a journal revision.
        this.ports.nativeToolPreview?.(read.snapshot, read.nativeToolPreview);
        this.ports.contextUsage?.(read.snapshot, read.contextUsage);
        this.ports.preparation?.(read.snapshot, read.preparation);
        if (appliedRevision !== undefined)
          this.ports.usage?.(read.snapshot, read.usage);
        cursor = read.cursor;
        if (
          !generationIsActive(read.snapshot) &&
          !read.hasMore &&
          appliedRevision !== undefined
        ) {
          this.ports.settled(read.snapshot);
          return read.snapshot;
        }
        if (!read.hasMore && !this.hinted.has(id))
          await this.pause(
            this.unsubscribe || read.snapshot.awaitingStart
              ? 1200
              : this.interval,
            id
          );
      } catch (error) {
        this.lifetime.signal.throwIfAborted();
        this.ports.error(error);
        // Keep the accepted task and cursor. A transport failure only delays observation.
        await this.pause(800);
      }
    }
  }
  async cancelNode(id: string) {
    const runs = [...this.runs.values()].filter(
      (run) =>
        generationControlNode(run, this.ports.sessionNodes(run.sessionId)) ===
        id
    );
    await Promise.all(runs.map((run) => this.client.cancel(run.id)));
  }
  async cancelSession(sessionId: string) {
    const runs = await this.client.list(sessionId, true);
    await Promise.all(runs.map((run) => this.client.cancel(run.id)));
  }
  stop() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.lifetime.abort(new DOMException("生成观察已结束", "AbortError"));
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
