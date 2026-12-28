// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import type { LlmRequestOptions, LlmResponse } from "@/llm-apis/types";
import type { LlmProfile } from "@/types/llm-profiles";
import { createChannelProbeService } from "../channel-probe-service";

type ChatInput = Pick<
  LlmRequestOptions,
  "messages" | "tools" | "_forceChatMode" | "managedNativeTools"
>;

function setup(reply: (options: ChatInput, draft: LlmProfile) => LlmResponse) {
  const profile: LlmProfile = {
    id: "test",
    name: "Sample",
    type: "openai",
    enabled: false,
    baseUrl: "https://example.invalid",
    apiKeys: ["fixture-secret"],
    models: [
      {
        id: "m",
        name: "Sample",
        capabilities: { imageGeneration: true, toolUse: false },
        routing: { bindings: { chat: { adapterId: "openai-responses" } } },
      },
    ],
  };
  const sendProbeRequest = vi.fn(
    async (draft: LlmProfile, options: ChatInput) => reply(options, draft)
  );
  const service = createChannelProbeService({
    background: { sendProbeRequest, sendProbeEmbedding: vi.fn() },
  });
  return {
    ...service,
    profile,
    sendProbeRequest,
    request: { profile, modelId: "m" },
  };
}

function call(options: ChatInput, station: string, override?: object) {
  const fn = options.tools![0].function;
  const mode = fn.parameters!.properties.options.properties.mode;
  const fast = mode.enum.find((value: string) =>
    mode.description.includes(`快速模式用 ${value}`)
  );
  expect(fast).toBeTruthy();
  return {
    type: "function" as const,
    id: `call-${station}`,
    function: {
      name: fn.name,
      arguments: JSON.stringify({
        station,
        options: {
          mode: fast,
          fields: ["temperature", "humidity"],
          ...override,
        },
      }),
    },
  };
}

const usage = { promptTokens: 13, completionTokens: 5, totalTokens: 18 };

describe("manual native tool probe", () => {
  it.each([false, true])(
    "uses the bound chat route and verifies the code for each object (swapped=%s)",
    async (swapped) => {
      const { probeTools, request, sendProbeRequest, profile } = setup(
        (options, draft) => {
          expect(options).toMatchObject({
            _forceChatMode: true,
            managedNativeTools: "openai-responses",
            stream: false,
            modelId: "m",
          });
          expect(draft.models[0].capabilities?.toolUse).toBe(true);
          const messages = options.messages!;
          if (messages.length === 1) {
            const mode =
              options.tools![0].function.parameters!.properties.options
                .properties.mode;
            for (const value of mode.enum)
              expect(JSON.stringify(messages)).not.toContain(value);
            return {
              content: "",
              usage,
              reasoningContent: "reasoning",
              toolCalls: [call(options, "MOSS"), call(options, "FIR")],
            };
          }
          expect(messages[1]).toMatchObject({
            role: "assistant",
            reasoningContent: "reasoning",
          });
          const codes = Object.fromEntries(
            messages
              .filter((m) => m.role === "tool")
              .map((m) => [m.toolCallId, m.content])
          );
          expect(codes["call-FIR"]).not.toBe(codes["call-MOSS"]);
          const [FIR, MOSS] = swapped
            ? [codes["call-MOSS"], codes["call-FIR"]]
            : [codes["call-FIR"], codes["call-MOSS"]];
          return { content: JSON.stringify({ FIR, MOSS }), usage };
        }
      );
      const result = await probeTools(request);
      expect(result).toMatchObject({
        success: !swapped,
        endpointType: "openai-responses",
        rounds: 2,
        callCount: 2,
        validCallCount: 2,
        matchedCount: swapped ? 0 : 2,
        outcome: swapped ? "result-mismatch" : "passed",
        usage: { totalTokens: 36 },
      });
      expect(profile.models[0].capabilities?.toolUse).toBe(false);
      expect(sendProbeRequest).toHaveBeenCalledTimes(2);
    }
  );

  it("keeps a single successful receipt as partial evidence and replays grouped results on Gemini", async () => {
    const { probeTools, request } = setup((options, draft) => {
      expect(draft.models[0].routing).toBeUndefined();
      expect(options.managedNativeTools).toBe("gemini-generate-content");
      if (options.messages!.length === 1)
        return {
          content: "",
          toolCalls: [{ ...call(options, "FIR"), syntheticId: true }],
        };
      const output = options.messages!.at(-1)!.content[0];
      if (typeof output === "string" || output.type !== "tool_result")
        throw Error("missing tool result");
      expect(output.toolResultId).toBe("");
      return { content: JSON.stringify({ FIR: output.toolResultContent }) };
    });
    expect(
      await probeTools({ ...request, endpointType: "gemini-generate-content" })
    ).toMatchObject({
      success: false,
      outcome: "single-call",
      rounds: 2,
      matchedCount: 1,
    });
    expect(request.profile.models[0].routing?.bindings?.chat?.adapterId).toBe(
      "openai-responses"
    );
  });

  it.each([
    { mode: "fast" },
    { fields: "temperature,humidity" },
    { fields: ["humidity", "temperature"] },
  ])("rejects malformed nested arguments %j", async (override) => {
    const { probeTools, request, sendProbeRequest } = setup((options) => ({
      content: "",
      toolCalls: [call(options, "FIR", override)],
    }));
    expect(await probeTools(request)).toMatchObject({
      outcome: "invalid-arguments",
      validCallCount: 0,
    });
    expect(sendProbeRequest).toHaveBeenCalledOnce();
  });

  it("issues a code only for valid arguments and reports the other call as an error", async () => {
    const { probeTools, request } = setup((options) => {
      if (options.messages!.length === 1)
        return {
          content: "",
          toolCalls: [
            call(options, "MOSS"),
            call(options, "FIR", { mode: "wrong" }),
          ],
        };
      const outputs = options.messages!.filter((m) => m.role === "tool");
      expect(outputs[0].toolCallId).toBe("call-MOSS");
      expect(JSON.parse(String(outputs[1].content)).status).toBe("error");
      return { content: JSON.stringify({ MOSS: outputs[0].content }) };
    });
    expect(await probeTools(request)).toMatchObject({
      outcome: "invalid-arguments",
      validCallCount: 1,
      matchedCount: 1,
      success: false,
    });
  });

  it("never pairs duplicate IDs or executes text that resembles calls", async () => {
    for (const outcome of ["invalid-calls", "text-only"]) {
      const { probeTools, request, sendProbeRequest } = setup((options) => {
        const first = call(options, "FIR");
        return {
          content: JSON.stringify(first),
          toolCalls:
            outcome === "text-only"
              ? []
              : [first, { ...call(options, "MOSS"), id: first.id }],
        };
      });
      expect(await probeTools(request)).toMatchObject({ outcome, rounds: 1 });
      expect(sendProbeRequest).toHaveBeenCalledOnce();
    }
  });

  it("retains first-round diagnostics on rejected replay without capturing provider text", async () => {
    const { probeTools, request } = setup((options) => {
      if (options.messages!.length === 1)
        return {
          content: "fixture-secret",
          usage,
          toolCalls: [call(options, "MOSS"), call(options, "FIR")],
        };
      throw Object.assign(Error("fixture-secret"), { status: 400 });
    });
    const result = await probeTools(request);
    expect(result).toMatchObject({
      outcome: "protocol-rejected",
      rounds: 2,
      status: 400,
      validCallCount: 2,
      usage,
    });
    expect(JSON.stringify(result)).not.toContain("fixture-secret");
  });

  it("respects cancellation before replay and keeps ordinary chat independent", async () => {
    const controller = new AbortController();
    const { probe, probeTools, request, sendProbeRequest } = setup(
      (options) => {
        if (!options.tools) return { content: "OK" };
        controller.abort();
        return { content: "", toolCalls: [call(options, "FIR")] };
      }
    );
    expect(
      await probeTools({ ...request, signal: controller.signal })
    ).toMatchObject({ category: "cancelled", rounds: 1 });
    expect(
      await probe({ ...request, kind: "inference", capability: "chat" })
    ).toMatchObject({ success: true });
    expect(sendProbeRequest).toHaveBeenCalledTimes(2);
    expect(sendProbeRequest.mock.calls[1][1]._forceChatMode).toBe(true);
  });
});
