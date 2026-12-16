import { attachRequestSources } from "./request-sources";
import type {
  LlmStreamEvent,
  ProviderAdapter,
  ProviderProfile,
} from "./types/provider";
import type { LlmRequest } from "./types/request";
import type { LlmResponse } from "./types/response";
import type {
  LlmTransport,
  TransportOptions,
  WireRequest,
} from "./types/transport";

export interface ExecuteProviderRequestOptions {
  adapter: ProviderAdapter;
  profile: ProviderProfile;
  request: LlmRequest;
  transport: LlmTransport;
  transportOptions: TransportOptions;
  onEvent?: (event: LlmStreamEvent) => void;
}

export interface ExecuteProviderWireRequestOptions extends Omit<
  ExecuteProviderRequestOptions,
  "profile"
> {
  wireRequest: WireRequest;
}

export async function prepareProviderWireRequest(
  options: ExecuteProviderRequestOptions
): Promise<WireRequest> {
  const wireRequest = await options.adapter.buildRequest(
    options.profile,
    options.request
  );

  try {
    await attachRequestSources(
      options.adapter,
      options.profile,
      options.request,
      wireRequest
    );
  } catch {
    /* Incomplete diagnostics must never prevent a request. */
  }

  return wireRequest;
}

export async function executeProviderRequest(
  options: ExecuteProviderRequestOptions
): Promise<LlmResponse> {
  const wireRequest = await prepareProviderWireRequest(options);
  return executeProviderWireRequest({
    adapter: options.adapter,
    request: options.request,
    transport: options.transport,
    transportOptions: options.transportOptions,
    onEvent: options.onEvent,
    wireRequest,
  });
}

export async function executeProviderWireRequest(
  options: ExecuteProviderWireRequestOptions
): Promise<LlmResponse> {
  const response = await options.transport.send(
    options.wireRequest,
    options.wireRequest.streaming
      ? { ...options.transportOptions, timeoutScope: "response-headers" }
      : options.transportOptions
  );

  const notifyUsage = (usage: LlmResponse["usage"]) => {
    if (usage) {
      try {
        options.transportOptions.observer?.onUsage?.({
          requestId: options.transportOptions.requestId,
          usage,
        });
      } catch {
        /* diagnostic only */
      }
    }
  };
  if (!options.wireRequest.streaming) {
    const parsed = await options.adapter.parseResponse(response);
    notifyUsage(parsed.usage);
    return parsed;
  }

  const decoder = options.adapter.createStreamDecoder({
    request: options.request,
    response,
    onUsage: notifyUsage,
  });
  let completedResponse: LlmResponse | undefined;

  const reasoningParts = new Set<string>();
  const emit = (events: LlmStreamEvent[]) => {
    for (const event of events) {
      if (event.type === "incomplete") {
        throw Object.assign(new Error("上游响应未完成"), {
          code: "UPSTREAM_INCOMPLETE",
          retryable: false,
        });
      }
      if (event.type === "part-start" && event.part.type === "reasoning")
        reasoningParts.add(event.part.id);
      if (event.type === "part-end") reasoningParts.delete(event.partId);
      if (event.type === "usage") notifyUsage(event.usage);
      if (
        event.type === "partial-image" ||
        event.type === "tool-output" ||
        (event.type === "part-start" && event.part.text) ||
        ((event.type === "text-delta" ||
          event.type === "reasoning-delta" ||
          event.type === "part-delta") &&
          event.delta)
      ) {
        try {
          options.transportOptions.observer?.onOutput?.(
            event.type === "reasoning-delta" ||
              (event.type === "part-start" &&
                event.part.type === "reasoning") ||
              (event.type === "part-delta" && reasoningParts.has(event.partId))
              ? "reasoning"
              : undefined
          );
        } catch {
          /* diagnostic only */
        }
      }
      if (event.type !== "tool-output") options.onEvent?.(event);
      if (event.type === "completed") completedResponse = event.response;
    }
  };

  for await (const chunk of response.body) {
    emit(decoder.push(chunk));
    // A terminal protocol event completes the request. Some servers keep the
    // HTTP body open afterwards, or reset it while closing the connection.
    if (completedResponse) break;
  }
  if (!completedResponse) emit(decoder.finish());

  if (!completedResponse) {
    throw new Error("Provider stream completed without a final response");
  }
  return completedResponse;
}
