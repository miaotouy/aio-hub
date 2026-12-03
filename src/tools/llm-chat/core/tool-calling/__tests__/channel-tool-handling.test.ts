// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { describe, expect, it } from "vitest";
import { resolveChatToolPlan } from "../../../../../backend/chat/execution/tool-plan";
import type { LlmProfile } from "../../../../../types/llm-profiles";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../../../shared/agents/types";
import {
  isChannelToolHandling,
  isSameHost,
  resolveChannelToolHandling,
} from "../../../../../shared/chat/channel-tool-handling";

describe("channel tool handling", () => {
  it.each(["openai", "new-api"] as const)(
    "keeps old %s profiles usable with automatic and native tools",
    (type) => {
      const profile = {
        id: "legacy",
        type,
        baseUrl: "https://proxy.example/v1",
        models: [{ id: "model", capabilities: { toolUse: true } }],
      } as LlmProfile;
      for (const formatMode of ["auto", "native"] as const) {
        const plan = resolveChatToolPlan({
          profile,
          profiles: [profile],
          modelId: "model",
          config: { ...DEFAULT_TOOL_CALL_CONFIG, enabled: true, formatMode },
          discover: () => [],
        });
        expect(plan.delivery.transport).toBe("local_native");
        expect(plan.delivery.conflict).toBeUndefined();
      }
      expect(profile.toolHandling).toBeUndefined();
      profile.toolHandling = {
        callConsumer: "upstream",
        upstreamProtocol: "provider-native",
      };
      expect(resolveChannelToolHandling(profile).handling).toMatchObject(
        profile.toolHandling
      );
    }
  );

  it("uses New API's transparent default before the legacy host heuristic", () => {
    expect(
      resolveChannelToolHandling(
        {
          type: "new-api",
          baseUrl: "http://localhost:6505/v1",
        },
        "ws://localhost:6505"
      )
    ).toMatchObject({
      source: "provider-default",
      handling: { callConsumer: "aio", upstreamProtocol: "transparent" },
      isVcpTextChannel: false,
    });
  });
  it("normalizes loopback hostnames when matching VCP endpoints", () => {
    expect(isSameHost("http://127.0.0.1:6505/v1", "ws://localhost:6505")).toBe(
      true
    );
    expect(isSameHost("http://localhost:6505/v1", "ws://localhost:6506")).toBe(
      false
    );
  });

  it("uses an explicit VCP text declaration even when the endpoint host differs", () => {
    const resolved = resolveChannelToolHandling(
      {
        baseUrl: "https://proxy.example.com/v1",
        toolHandling: {
          callConsumer: "upstream",
          upstreamProtocol: "vcp-text",
          aioDistributedExposure: "complete",
          evidence: "heuristic",
        },
      },
      "ws://127.0.0.1:6505"
    );

    expect(resolved.source).toBe("explicit");
    expect(resolved.isVcpTextChannel).toBe(true);
    expect(resolved.handling.evidence).toBe("explicit");
  });

  it("recognizes a VCP API-only channel without assuming distributed registration", () => {
    const resolved = resolveChannelToolHandling({
      type: "vcp",
      baseUrl: "https://vcp.example/v1",
    });
    expect(resolved.isVcpTextChannel).toBe(true);
    expect(resolved.handling.aioDistributedExposure).toBe("unknown");
  });

  it("lets explicit non-VCP handling override the legacy same-host heuristic", () => {
    const resolved = resolveChannelToolHandling(
      {
        type: "vcp",
        baseUrl: "http://localhost:6505/v1",
        toolHandling: {
          callConsumer: "aio",
          upstreamProtocol: "transparent",
        },
      },
      "ws://127.0.0.1:6505"
    );

    expect(resolved.source).toBe("explicit");
    expect(resolved.isVcpTextChannel).toBe(false);
  });

  it("keeps the same-host heuristic for legacy profiles", () => {
    const resolved = resolveChannelToolHandling(
      { baseUrl: "http://localhost:6505/v1" },
      "ws://127.0.0.1:6505"
    );

    expect(resolved.source).toBe("same-host-heuristic");
    expect(resolved.handling.aioDistributedExposure).toBe("unknown");
    expect(resolved.isVcpTextChannel).toBe(true);
  });

  it("recognizes DeepSeek direct only when the endpoint stays on the official origin", () => {
    const profile = {
      type: "deepseek" as const,
      baseUrl: "https://api.deepseek.com/v1",
    };
    expect(resolveChannelToolHandling(profile)).toMatchObject({
      source: "official-direct",
      handling: { callConsumer: "aio" },
    });
    expect(
      resolveChannelToolHandling({
        ...profile,
        customEndpoints: {
          chatCompletions: "https://proxy.example/v1/chat/completions",
        },
      }).source
    ).toBe("default");
    expect(
      resolveChannelToolHandling({
        ...profile,
        baseUrl: "https://proxy.example",
      }).source
    ).toBe("default");
    expect(
      resolveChannelToolHandling({
        ...profile,
        toolHandling: {
          callConsumer: "upstream",
          upstreamProtocol: "provider-native",
        },
      }).handling.callConsumer
    ).toBe("upstream");
  });

  it("rejects invalid persisted declarations", () => {
    expect(
      isChannelToolHandling({
        callConsumer: "unknown",
        upstreamProtocol: "vcp-text",
      })
    ).toBe(false);
    expect(
      isChannelToolHandling({
        callConsumer: "upstream",
        upstreamProtocol: "vcp-text",
        aioDistributedExposure: "invalid",
      })
    ).toBe(false);
  });
});
