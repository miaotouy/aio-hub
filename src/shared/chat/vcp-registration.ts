// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  buildOpenAiCompatibleUrl,
  buildOpenAiResponsesUrl,
} from "@aiohub/llm-core";
import type { LlmProfile } from "../../types/llm-profiles";
import type { VcpRegistration } from "../vcp/runtime";
import { isSameHost } from "./channel-tool-handling";

/** Match the live socket's HTTP peer, including the reverse proxy mount. */
function matchesPeer(profile: LlmProfile, apiBase: string, responses: boolean) {
  try {
    const target = {
      provider: profile.type,
      baseUrl: profile.baseUrl,
      endpoints: profile.customEndpoints,
    };
    const url = new URL(
      responses
        ? buildOpenAiResponsesUrl(target)
        : buildOpenAiCompatibleUrl(target)
    );
    const peer = new URL(apiBase);
    const prefix = peer.pathname.replace(/\/$/, "");
    return (
      url.protocol === peer.protocol &&
      url.port === peer.port &&
      isSameHost(url.href, peer.href) &&
      ["/v1/chat/completions", "/v1/chatvcp/completions", "/v1/responses"].some(
        (path) => url.pathname === prefix + path
      )
    );
  } catch {
    return false;
  }
}

export function vcpRegistrationIssue(
  node: VcpRegistration,
  profile: LlmProfile,
  responses = profile.type === "openai-responses"
): string | undefined {
  if (node.status === "connecting")
    return "正在连接 VCP 分布式节点，请稍后重试。";
  if (node.status !== "connected") return "请在 VCP 连接器中连接分布式节点。";
  if (!node.apiBase || !matchesPeer(profile, node.apiBase, responses))
    return "当前渠道与已连接的 VCP 节点地址不同，请检查 API 地址和分布式连接。";
  if (node.registration === "failed")
    return "工具注册失败，请在 VCP 连接器中重新注册。";
  if (!node.registration || node.registration === "pending")
    return "正在注册 AIO 工具，请稍后重试。";
}
