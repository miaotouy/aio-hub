// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import type { BackgroundContextHostCapabilities } from "../../background-runtime/host/capabilities";
import {
  generatedAssetRequest,
  GENERATED_ASSET_MAX_BYTES,
} from "../../background-runtime/host/generated-assets";
import {
  createInlineDataProcessor,
  type AssetBytesImporter,
} from "../../shared/assets/inline-data";
import {
  createChatResponseHandler,
  type ChatResponsePorts,
} from "./execution/response-handler";
import { isAbortError, isTimeoutError } from "../../llm-apis/errors";
import { createModuleLogger } from "../logging";
const logger = createModuleLogger("backend/chat/response");
export type BackendResponseScopeOptions = Pick<
  ChatResponsePorts,
  "getRequestSettings" | "persistSession" | "calculateTokens" | "publishDelta"
> & { signal?: AbortSignal };
/** Run-scoped response finalization. The generation owner supplies its accepted session and journal. */
export class ChatResponseRuntime {
  private scopes = new Set<() => Promise<void>>();
  private stopping?: Promise<void>;
  private closing = false;
  constructor(
    private host: Pick<
      BackgroundContextHostCapabilities,
      "importGeneratedAsset"
    >
  ) {}
  createScope(options: BackendResponseScopeOptions) {
    if (this.closing) throw new Error("后台响应服务正在退出，请稍后重试");
    options.signal?.throwIfAborted();
    const lifetime = new AbortController();
    const signal = options.signal
      ? AbortSignal.any([options.signal, lifetime.signal])
      : lifetime.signal;
    const pending = new Set<Promise<unknown>>();
    let importedBytes = 0,
      importedCount = 0;
    const importAssetFromBytes: AssetBytesImporter = async (
      bytes,
      name,
      importOptions,
      callerSignal
    ) => {
      signal.throwIfAborted();
      callerSignal?.throwIfAborted();
      if (!this.host.importGeneratedAsset)
        throw new Error("后台生成资产服务尚未连接，请重新启动应用");
      if (
        !bytes.byteLength ||
        bytes.byteLength > GENERATED_ASSET_MAX_BYTES ||
        importedCount >= 64 ||
        importedBytes + bytes.byteLength > 64 * 1024 * 1024
      )
        throw new Error("本次生成资产较多或过大，请减少图像数量或尺寸后重试");
      const request = generatedAssetRequest({
        base64: Buffer.from(bytes).toString("base64"),
        originalName: name,
        source: importOptions?.origin?.source ?? "generated-by:unknown-model",
      });
      importedBytes += bytes.byteLength;
      importedCount++;
      // Once admitted, host-owned writes drain even if the caller is canceled.
      const operation = this.host.importGeneratedAsset(request);
      pending.add(operation);
      try {
        const asset = await operation;
        signal.throwIfAborted();
        callerSignal?.throwIfAborted();
        return asset;
      } finally {
        pending.delete(operation);
      }
    };
    const reportError: ChatResponsePorts["reportError"] = (
      error,
      message,
      details
    ) => logger.error(message, { error, details });
    const processInlineData = createInlineDataProcessor({
      maxAssetBytes: GENERATED_ASSET_MAX_BYTES,
      importAssetFromBytes,
      logger,
      reportError,
    });
    const handler = createChatResponseHandler({
      ...options,
      calculateTokens: async (...args) => {
        const result = await options.calculateTokens(...args);
        signal.throwIfAborted();
        return result;
      },
      logger,
      importAssetFromBytes,
      maxGeneratedAssetBytes: GENERATED_ASSET_MAX_BYTES,
      processInlineData: async (text, settings, callerSignal) => {
        const result = await processInlineData(
          text,
          settings,
          callerSignal ? AbortSignal.any([signal, callerSignal]) : signal
        );
        signal.throwIfAborted();
        return result;
      },
      isCancelled: () => signal.aborted,
      isAbortError: (error) => signal.aborted || isAbortError(error),
      isTimeoutError,
      reportError,
      scheduleFrame: (callback) => setTimeout(callback, 16),
      cancelFrame: (handle) =>
        clearTimeout(handle as ReturnType<typeof setTimeout>),
    });
    let draining: Promise<void> | undefined;
    const dispose = (): Promise<void> => {
      if (draining) return draining;
      handler.dispose();
      lifetime.abort();
      draining = Promise.allSettled([...pending, handler.flush()]).then(() => {
        this.scopes.delete(dispose);
      });
      return draining;
    };
    this.scopes.add(dispose);
    return {
      ...handler,
      importAssetFromBytes,
      handleStreamUpdate: (
        ...args: Parameters<typeof handler.handleStreamUpdate>
      ) => {
        if (!signal.aborted) handler.handleStreamUpdate(...args);
      },
      handleMessagePart: (
        ...args: Parameters<typeof handler.handleMessagePart>
      ) => {
        if (!signal.aborted) handler.handleMessagePart(...args);
      },
      handleStreamUsage: (
        ...args: Parameters<typeof handler.handleStreamUsage>
      ) => {
        if (!signal.aborted) handler.handleStreamUsage(...args);
      },
      async finalizeNode(...args: Parameters<typeof handler.finalizeNode>) {
        signal.throwIfAborted();
        return handler.finalizeNode(...args);
      },
      async validateAndFixUsage(
        ...args: Parameters<typeof handler.validateAndFixUsage>
      ) {
        signal.throwIfAborted();
        return handler.validateAndFixUsage(...args);
      },
      dispose,
    };
  }
  shutdown(): Promise<void> {
    this.closing = true;
    return (this.stopping ??= Promise.all(
      [...this.scopes].map((dispose) => dispose())
    ).then(() => {}));
  }
}
