// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  WireBody,
  TransportChunkEvent,
  TransportObserver,
} from "@aiohub/llm-core";
import type {
  ChannelDiagnosticError,
  ChannelCaptureRoute,
  ChannelCapturedResponse,
  ChannelDiagnosticEvent,
  ChannelDiagnosticPayload,
  ChannelDiagnosticRead,
} from "./channel-diagnostic-protocol";
const sensitive =
  /authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret|cookie/i;
const visibleHeaders =
  /^(?:content-type|accept|user-agent|sec-ch-ua(?:-platform|-mobile)?|accept-language|x-request-id|request-id|retry-after|date|content-length|age|cache-control|cf-cache-status|cf-ray|etag|server|vary|via|x-cache)$/i;
function bodyDto(body: WireBody | undefined): unknown {
  if (body?.kind === "bytes") return { ...body, value: Array.from(body.value) };
  if (body?.kind === "multipart")
    return {
      ...body,
      parts: body.parts.map((part) => ({
        ...part,
        body:
          part.body.kind === "bytes"
            ? { ...part.body, value: Array.from(part.body.value) }
            : part.body,
      })),
    };
  return body;
}
/** Bounded opt-in trace, separate from ordinary task state. Recording can never fail a model request. */
export class ChannelDiagnosticJournal {
  private events: ChannelDiagnosticEvent[] = [];
  private size = 0;
  private captures = 0;
  private sequence = 0;
  private truncated = false;
  private secrets: string[];
  constructor(
    secrets: string[],
    private limit = 4 * 1024 * 1024,
    private now = Date.now,
    private publish?: (event: ChannelDiagnosticEvent) => void
  ) {
    this.secrets = [
      ...new Set(
        secrets
          .filter(Boolean)
          .flatMap((value) => [value, encodeURIComponent(value)])
      ),
    ].sort((a, b) => b.length - a.length);
  }
  private redact(value: string) {
    for (const secret of this.secrets)
      value = value.split(secret).join("[REDACTED]");
    return value;
  }
  private headers(value: Record<string, string>) {
    return Object.fromEntries(
      Object.entries(value).map(([key, content]) => [
        key,
        visibleHeaders.test(key) ? this.redact(content) : "[REDACTED]",
      ])
    );
  }
  private append(captureId: string, payload: ChannelDiagnosticPayload) {
    if (this.truncated) return;
    try {
      const json = JSON.stringify(
        {
          ...payload,
          captureId,
          sequence: ++this.sequence,
          at: this.now(),
        },
        (key, value) =>
          sensitive.test(key)
            ? "[REDACTED]"
            : typeof value === "string"
              ? this.redact(value)
              : value
      );
      const size = Buffer.byteLength(json, "utf8");
      if (this.size + size > this.limit) {
        this.truncated = true;
        return;
      }
      const event: ChannelDiagnosticEvent = JSON.parse(json);
      // Live consumers own retention; task journals retain their cursor history.
      if (this.publish) this.publish(event);
      else this.events.push(event);
      this.size += size;
    } catch {
      this.truncated = true;
    }
  }
  private error(error: unknown): ChannelDiagnosticError {
    const value = error as {
      name?: unknown;
      message?: unknown;
      status?: unknown;
    } | null;
    return {
      name: typeof value?.name === "string" ? value.name : "Error",
      message:
        typeof value?.message === "string" ? value.message : "模型请求失败",
      status: typeof value?.status === "number" ? value.status : undefined,
    };
  }
  readonly capture = (
    route: ChannelCaptureRoute
  ): {
    observer: TransportObserver;
    complete(response: ChannelCapturedResponse): void;
    error(error: unknown): void;
  } => {
    const captureId = String(++this.captures);
    this.append(captureId, { type: "capture-start", route });
    const decoder = new TextDecoder();
    let tail = "",
      latest: TransportChunkEvent | undefined;
    // Hold enough text to redact credentials split across upstream network chunks.
    const overlap = this.secrets.reduce(
      (maximum, value) => Math.max(maximum, value.length - 1),
      0
    );
    const chunk = (final = false) => {
      let cut = final ? tail.length : Math.max(0, tail.length - overlap);
      if (!final) {
        let previous: number,
          passes = 0;
        const positions = this.secrets.map((secret) =>
          tail.lastIndexOf(secret, cut - 1)
        );
        do {
          if (++passes > 64) {
            this.truncated = true;
            tail = "";
            return;
          }
          previous = cut;
          for (const [index, secret] of this.secrets.entries()) {
            if (positions[index] >= cut)
              positions[index] =
                cut > 0 ? tail.lastIndexOf(secret, cut - 1) : -1;
            const position = positions[index];
            if (position >= 0 && position + secret.length > cut) cut = position;
          }
          // Keep a surrogate pair together when converting the retained UTF-16 tail back to UTF-8.
          if (
            cut > 0 &&
            /[\uD800-\uDBFF]/.test(tail[cut - 1]) &&
            /[\uDC00-\uDFFF]/.test(tail[cut] ?? "")
          )
            cut--;
        } while (cut !== previous);
      }
      const value = this.redact(tail.slice(0, cut));
      tail = tail.slice(cut);
      if (latest && value)
        this.append(captureId, {
          type: "chunk",
          event: {
            requestId: latest.requestId,
            receivedAt: latest.receivedAt,
            base64: Buffer.from(value, "utf8").toString("base64"),
          },
        });
    };
    const finish = () => {
      tail += decoder.decode();
      chunk(true);
    };
    return {
      observer: {
        onRequest: (event) => {
          let url = event.request.url;
          try {
            const parsed = new URL(url);
            parsed.username = "";
            parsed.password = "";
            for (const key of [...parsed.searchParams.keys()])
              if (
                sensitive.test(key) ||
                /^(?:key|token|credential)$/i.test(key)
              )
                parsed.searchParams.set(key, "[REDACTED]");
            url = parsed.href;
          } catch {
            url = "";
          }
          this.append(captureId, {
            type: "request",
            event: {
              ...event,
              request: {
                ...event.request,
                url,
                headers: this.headers(event.request.headers),
                body: bodyDto(event.request.body),
              },
            },
          });
        },
        onResponseStart: (event) =>
          this.append(captureId, {
            type: "response-start",
            event: { ...event, headers: this.headers(event.headers) },
          }),
        onResponseChunk: (event) => {
          if (this.truncated) return;
          latest = event;
          tail += decoder.decode(event.chunk, { stream: true });
          if (Buffer.byteLength(tail, "utf8") > this.limit) {
            this.truncated = true;
            tail = "";
            return;
          }
          chunk();
        },
        onUsage: (event) => this.append(captureId, { type: "usage", event }),
        onError: (event) => {
          finish();
          this.append(captureId, {
            type: "transport-error",
            event: { ...event, error: this.error(event.error) },
          });
        },
      },
      complete: (response: ChannelCapturedResponse) => {
        finish();
        this.append(captureId, { type: "capture-complete", response });
      },
      error: (error) => {
        finish();
        this.append(captureId, {
          type: "capture-error",
          error: this.error(error),
        });
      },
    };
  };
  get cursor() {
    return this.events.length;
  }
  read(cursor = 0): ChannelDiagnosticRead {
    if (
      !Number.isSafeInteger(cursor) ||
      cursor < 0 ||
      cursor > this.events.length
    )
      throw new TypeError("诊断游标无效");
    return structuredClone({
      events: this.events.slice(cursor),
      cursor: this.events.length,
      truncated: this.truncated,
    });
  }
}
