// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { setImmediate as yieldTurn } from "node:timers/promises";
import type { BackendServices } from "../services";
import { isEntityId } from "../../shared/runtime/entity-id";
import type {
  ChatSearchCommand,
  ChatSearchEvent,
  ChatSearchOutcome,
  ChatSearchPayload,
  ChatSearchRpc,
} from "../../shared/runtime/chat-search";
import { matchSearchDocument, searchMatcher } from "./search-match";
export class ChatSearchError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "ChatSearchError";
  }
}
function invalid(): never {
  throw new ChatSearchError(
    "INVALID_CHAT_SEARCH",
    "搜索参数无效，请检查搜索词、范围和结果上限"
  );
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function identity(value: unknown): string {
  if (!isEntityId(value)) invalid();
  return value as string;
}
function command(value: unknown): Required<ChatSearchCommand> {
  if (
    !object(value) ||
    Object.keys(value).some(
      (key) =>
        !["requestId", "query", "scope", "matchMode", "limit"].includes(key)
    )
  )
    invalid();
  identity(value.requestId);
  const { scope = "all", matchMode = "exact", limit = 500 } = value;
  if (
    typeof value.query !== "string" ||
    value.query.length > 4096 ||
    !["all", "agent", "session"].includes(scope as string) ||
    !["exact", "and", "or"].includes(matchMode as string) ||
    typeof limit !== "number" ||
    !Number.isSafeInteger(limit) ||
    limit < 0 ||
    limit > 10000
  )
    invalid();
  return {
    requestId: value.requestId as string,
    query: value.query.trim(),
    scope,
    matchMode,
    limit,
  } as Required<ChatSearchCommand>;
}
type Run = { abort: AbortController; result: Promise<ChatSearchOutcome> };
/** Backend-owned read scope: saved repositories, incremental events, per-request cancel and bounded output. */
export class ChatSearchRuntime {
  private active = new Map<string, Run>();
  private stopping?: Promise<void>;
  constructor(
    private backend: Pick<
      BackendServices,
      "withRepositoryAccess" | "agents" | "sessions"
    >,
    private publish: (event: ChatSearchEvent) => void = () => {}
  ) {}
  call(
    method: keyof ChatSearchRpc,
    value: unknown
  ): Promise<ChatSearchOutcome> | Promise<boolean> {
    if (method === "chat.search") return this.search(value);
    if (!object(value) || Object.keys(value).some((key) => key !== "requestId"))
      invalid();
    return this.cancel(identity(value.requestId));
  }
  private async cancel(requestId: string): Promise<boolean> {
    const run = this.active.get(requestId);
    if (!run) return false;
    run.abort.abort(new ChatSearchError("CHAT_SEARCH_CANCELED", "搜索已取消"));
    await run.result.catch(() => {});
    return true;
  }
  private search(value: unknown): Promise<ChatSearchOutcome> {
    if (this.stopping)
      throw new ChatSearchError(
        "RUNTIME_STOPPED",
        "搜索服务正在退出，请稍后重试"
      );
    const input = command(value);
    if (this.active.has(input.requestId))
      throw new ChatSearchError(
        "CHAT_SEARCH_CONFLICT",
        "该搜索仍在处理中，请等待或取消"
      );
    if (this.active.size >= 8)
      throw new ChatSearchError(
        "CHAT_SEARCH_BUSY",
        "正在处理的搜索较多，请稍后重试"
      );
    const abort = new AbortController();
    const timer = setTimeout(
      () =>
        abort.abort(
          new ChatSearchError(
            "CHAT_SEARCH_TIMEOUT",
            "搜索超时，请缩小范围后重试"
          )
        ),
      90000
    );
    timer.unref();
    const result = this.backend
      .withRepositoryAccess(() => this.scan(input, abort.signal))
      .finally(() => {
        clearTimeout(timer);
        this.active.delete(input.requestId);
      });
    this.active.set(input.requestId, { abort, result });
    return result;
  }
  private async scan(
    input: Required<ChatSearchCommand>,
    signal: AbortSignal
  ): Promise<ChatSearchOutcome> {
    const started = performance.now(),
      match = searchMatcher(input.query, input.matchMode);
    const results: ChatSearchOutcome["results"] = [];
    let filesScanned = 0,
      batch: ChatSearchOutcome["results"] = [],
      lastSent = started,
      bytes = 0,
      truncated = false;
    const emit = (payload: ChatSearchPayload) => {
      try {
        this.publish({ requestId: input.requestId, payload });
      } catch {
        /* Final direct reply reconciles a detached progress consumer. */
      }
    };
    const flush = () => {
      if (batch.length) {
        emit({ type: "resultBatch", data: batch });
        batch = [];
      }
      emit({
        type: "progress",
        data: { filesScanned, filesMatched: results.length },
      });
      lastSent = performance.now();
    };
    const visit = async (
      document: Record<string, unknown>,
      kind: "agent" | "session",
      relative: string
    ): Promise<boolean> => {
      signal.throwIfAborted();
      filesScanned++;
      const result = await matchSearchDocument(
        document,
        kind,
        relative,
        match,
        signal
      );
      if (result) {
        const size = Buffer.byteLength(JSON.stringify(result));
        if (bytes + size > 24 * 1024 ** 2) {
          truncated = true;
          return false;
        }
        bytes += size;
        results.push(result);
        batch.push(result);
      }
      if (batch.length >= 10 || performance.now() - lastSent >= 100) flush();
      await yieldTurn(undefined, { signal });
      return results.length < input.limit;
    };
    try {
      signal.throwIfAborted();
      if (input.query && input.limit > 0) {
        let more = true;
        if (input.scope !== "session") {
          const snapshot = await this.backend.agents.list();
          for (const agent of snapshot.agents) {
            more = await visit(
              {
                ...agent,
                lastUsedAt: snapshot.usage?.[agent.id] ?? agent.lastUsedAt,
              },
              "agent",
              "agent-manager/agents/" + agent.id + "/agent.json"
            );
            if (!more) break;
          }
        }
        if (more && input.scope !== "agent") {
          const catalog = await this.backend.sessions.list();
          const candidates = await this.backend.sessions.getSearchCandidates(
            input.query,
            input.matchMode
          );
          for (const index of catalog.sessions) {
            signal.throwIfAborted();
            if (candidates && !candidates.has(index.id)) continue;
            const saved = await this.backend.sessions.getSearchDocument(
              index.id
            );
            if (!saved) continue;
            if (
              !(await visit(
                saved,
                "session",
                "llm-chat/sessions/" + index.id + ".json"
              ))
            )
              break;
          }
        }
      }
      signal.throwIfAborted();
    } catch (error) {
      if (!signal.aborted) throw error;
      if (
        !(signal.reason instanceof ChatSearchError) ||
        signal.reason.code !== "CHAT_SEARCH_CANCELED"
      )
        throw signal.reason;
    }
    flush();
    const outcome = {
      results,
      filesScanned,
      filesMatched: results.length,
      durationMs: performance.now() - started,
      canceled: signal.aborted,
      truncated,
    };
    emit({ type: "done", data: { durationMs: outcome.durationMs } });
    return outcome;
  }
  shutdown(): Promise<void> {
    return (this.stopping ??= (async () => {
      for (const run of this.active.values())
        run.abort.abort(
          new ChatSearchError("CHAT_SEARCH_CANCELED", "搜索已结束")
        );
      await Promise.allSettled(
        Array.from(this.active.values(), (run) => run.result)
      );
    })());
  }
}
