// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";

/** Fetch SRI validates the strongest supported digest before exposing response bytes. */
export async function verifyResponseIntegrity(
  response: Response,
  integrity = ""
): Promise<Response> {
  const strengths: Record<string, number> = { sha256: 1, sha384: 2, sha512: 3 };
  const entries = integrity.split(/\s+/).flatMap((value) => {
    const match =
      /^(sha256|sha384|sha512)-([A-Za-z0-9+/_-]+={0,2})(?:\?.*)?$/.exec(value);
    if (!match) return [];
    return [
      {
        algorithm: match[1],
        digest: Buffer.from(match[2], "base64"),
        strength: strengths[match[1]],
      },
    ];
  });
  if (!entries.length) return response;
  const strongest = Math.max(...entries.map((entry) => entry.strength));
  const candidates = entries.filter((entry) => entry.strength === strongest);
  const bytes = await response.arrayBuffer();
  const digest = createHash(candidates[0].algorithm)
    .update(new Uint8Array(bytes))
    .digest();
  if (!candidates.some((entry) => entry.digest.equals(digest)))
    throw new TypeError("响应内容完整性校验失败，请检查资源是否已更新");
  return new Response(response.body === null ? null : bytes, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
