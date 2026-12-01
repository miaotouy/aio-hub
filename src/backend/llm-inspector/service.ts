// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ChannelDiagnosticJournal } from "../../background-runtime/channel-diagnostics";
import { createChannelDiagnosticReceiver } from "../../services/channel-diagnostic-receiver";
import type {
  InternalInspectorRecord,
  InternalInspectorSnapshot,
} from "../../shared/runtime/llm-inspector";
import {
  combineCaptures,
  type InternalCapturePort,
} from "../../llm-apis/execution/internalCapture";

/** Shared, opt-in wire records. Survives Inspector page disposal, lives only for this Worker. */
export class InternalInspectorService {
  private enabled = false;
  private maxRecords = 100;
  private revision = 0;
  private records = new Map<
    string,
    InternalInspectorRecord & { revision: number }
  >();
  private touch(id: string) {
    const entry = this.records.get(id);
    if (entry) entry.revision = ++this.revision;
  }
  private trim() {
    while (this.records.size > this.maxRecords)
      this.records.delete(this.records.keys().next().value!);
  }
  configure(input: { enabled?: boolean; maxRecords?: number }) {
    if (input.enabled !== undefined && typeof input.enabled !== "boolean")
      throw new TypeError("监控开关无效");
    if (input.maxRecords !== undefined && !Number.isFinite(input.maxRecords))
      throw new TypeError("记录数量无效");
    if (input.enabled !== undefined) this.enabled = input.enabled;
    if (input.maxRecords !== undefined)
      this.maxRecords = Math.max(
        10,
        Math.min(1000, Math.floor(input.maxRecords))
      );
    this.trim();
    ++this.revision;
    return this.read();
  }
  read(after = 0): InternalInspectorSnapshot {
    if (!Number.isSafeInteger(after) || after < 0)
      throw new TypeError("记录游标无效");
    return structuredClone({
      revision: this.revision,
      enabled: this.enabled,
      maxRecords: this.maxRecords,
      ids: [...this.records.keys()],
      records: [...this.records.values()]
        .filter((entry) => after > this.revision || entry.revision > after)
        .map(({ revision: _revision, ...entry }) => entry),
    });
  }
  clear() {
    this.records.clear();
    ++this.revision;
    return this.read();
  }
  delete(id: string) {
    this.records.delete(id);
    ++this.revision;
    return this.read();
  }
  readonly capture: InternalCapturePort["capture"] = (options, profiles) => {
    if (!this.enabled) return;
    const receiver = createChannelDiagnosticReceiver(options, {
      onRequest: (event) => {
        this.records.set(event.requestId, {
          revision: ++this.revision,
          record: {
            id: event.requestId,
            source: "internal",
            request: {
              id: event.requestId,
              timestamp: event.timestamp,
              method: event.method,
              url: event.url,
              headers: event.headers,
              body: event.body,
              request_size: event.body?.length ?? 0,
            },
            inspectorMetadata: event.metadata,
          },
        });
        this.trim();
      },
      onResponse: (event) => {
        const entry = this.records.get(event.requestId);
        if (!entry) return;
        entry.record.response = {
          id: event.requestId,
          timestamp: event.timestamp,
          status: event.status,
          headers: event.headers,
          body: event.body,
          response_size: event.body?.length ?? 0,
          duration_ms: event.durationMs,
        };
        this.touch(event.requestId);
      },
      onStream: (event) => {
        const entry = this.records.get(event.requestId);
        if (!entry) return;
        entry.stream = {
          body: (entry.stream?.body ?? "") + event.chunk,
          active: !event.isComplete,
        };
        this.touch(event.requestId);
      },
      onError: (event) => {
        const entry = this.records.get(event.requestId);
        if (!entry || entry.record.response) return;
        entry.record.response = {
          id: event.requestId,
          timestamp: event.timestamp,
          status: 0,
          headers: {},
          body: `[${event.errorName}] ${event.errorMessage}`,
          response_size: 0,
          duration_ms: event.timestamp - entry.record.request.timestamp,
        };
        this.touch(event.requestId);
      },
    });
    const journal = new ChannelDiagnosticJournal(
      profiles.flatMap((profile) => [
        ...profile.apiKeys,
        ...Object.values(profile.customHeaders ?? {}),
      ]),
      undefined,
      Date.now,
      (event) => {
        receiver.consume([event]);
        receiver.flush();
      }
    );
    return (route) => {
      if (!this.enabled) return combineCaptures();
      const capture = journal.capture(route);
      return {
        ...capture,
        complete: (response) => {
          capture.complete(response);
          if (journal.read().truncated)
            receiver.close(new Error("记录内容达到采集上限"));
        },
        error: (error) => {
          capture.error(error);
          if (journal.read().truncated)
            receiver.close(new Error("记录内容达到采集上限"));
        },
      };
    };
  };
}
