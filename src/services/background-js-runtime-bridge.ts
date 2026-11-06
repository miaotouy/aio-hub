import { requireHostCapability } from "@/platform/core/capabilities";
import { getBackgroundRuntimeHost } from "@/platform/modules/background-runtime";
import { invoke } from "@/platform/native/core";
import {
  BACKGROUND_RUNTIME_PROTOCOL_VERSION,
  type BackgroundJsRuntimeResponse,
  type BackgroundJsRuntimeStatus,
  type BackgroundJsRuntimeCandidateResponse,
  type BackgroundJsRuntimeCandidateRequest,
} from "@/background-runtime/protocol";

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: number;
};
const DEFAULT_CALL_TIMEOUT_MS = 30_000;
const stopped = () => new Error("Background JS Runtime bridge stopped");

export class BackgroundJsRuntimeBridge {
  private startPromise: Promise<void> | null = null;
  private epoch = 0;
  private readonly pending = new Map<string, PendingRequest>();
  private host: ReturnType<typeof getBackgroundRuntimeHost> = null;

  async start(): Promise<void> {
    requireHostCapability("backgroundJsRuntime");
    if (this.startPromise) return this.startPromise;
    const epoch = ++this.epoch;
    this.host = getBackgroundRuntimeHost();
    const host = this.host;
    this.startPromise = (async () => {
      if (host) {
        await host.start();
        this.assertCurrent(epoch);
        return;
      }
      await invoke<BackgroundJsRuntimeStatus>("background_runtime_start");
      this.assertCurrent(epoch);
    })().catch((error) => {
      if (epoch === this.epoch) {
        ++this.epoch;
        this.reset(error instanceof Error ? error : Error(String(error)));
      }
      throw error;
    });
    return this.startPromise;
  }
  async call<T>(
    method: string,
    payload: unknown,
    timeoutMs = DEFAULT_CALL_TIMEOUT_MS
  ): Promise<T> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000)
      throw new Error("Background JS Runtime request timeout is invalid");
    const starting = this.start();
    const epoch = this.epoch;
    await starting;
    this.assertCurrent(epoch);
    const id = globalThis.crypto.randomUUID();
    const result = new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Background JS Runtime request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
    });
    // Dispatch without awaiting: stop() can reject the caller even if transport is stalled.
    const host = this.host;
    void (async () => {
      try {
        if (host) {
          const value = await host.call(method, payload, timeoutMs);
          this.handleResponse({
            protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
            id,
            ok: true,
            result: value,
          });
        } else {
          const value = await invoke<T>("background_runtime_call", {
            protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
            method,
            payload,
            timeoutMs,
          });
          this.handleResponse({
            protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
            id,
            ok: true,
            result: value,
          });
        }
      } catch (error) {
        const pending = this.pending.get(id);
        if (!pending) return;
        window.clearTimeout(pending.timer);
        this.pending.delete(id);
        pending.reject(
          error instanceof Error
            ? error
            : error && typeof error === "object" && "message" in error
              ? Object.assign(new Error(String(error.message)), error)
              : new Error(String(error))
        );
      }
    })();
    return result;
  }
  async stop(): Promise<void> {
    ++this.epoch;
    this.reset(stopped());
  }
  private assertCurrent(epoch: number) {
    if (epoch !== this.epoch) throw stopped();
  }
  private reset(error: Error) {
    this.startPromise = null;
    this.host = null;
    for (const pending of this.pending.values()) {
      window.clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
  private handleResponse(response: BackgroundJsRuntimeResponse): void {
    const pending = this.pending.get(response.id);
    if (!pending) return;
    this.pending.delete(response.id);
    window.clearTimeout(pending.timer);
    if (response.ok) pending.resolve(response.result);
    else
      pending.reject(
        Object.assign(
          new Error(
            response.error?.message ?? "Background JS Runtime request failed"
          ),
          { code: response.error?.code }
        )
      );
  }
}

export function resolveBackgroundChannelCandidates(
  input: BackgroundJsRuntimeCandidateRequest
): Promise<BackgroundJsRuntimeCandidateResponse> {
  return backgroundJsRuntimeBridge.call("channels.resolveCandidates", input);
}

export const backgroundJsRuntimeBridge = new BackgroundJsRuntimeBridge();
