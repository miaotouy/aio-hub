// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { createRequire } from "node:module";
import {
  cookieCryptoRequest,
  COOKIE_CRYPTO_INPUT_BYTES,
  COOKIE_CRYPTO_OUTPUT_BYTES,
} from "../../shared/web-distillery/cookie-crypto";
import type { DistilleryNativeAddon } from "./native";
async function main() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of process.stdin) {
    const chunk = Buffer.from(part);
    size += chunk.length;
    if (size > COOKIE_CRYPTO_INPUT_BYTES) throw Error("Input limit");
    chunks.push(chunk);
  }
  const input = new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks)
  );
  const request = cookieCryptoRequest(JSON.parse(input));
  const root = path.dirname(process.argv[1]);
  const addon = createRequire(import.meta.url)(
    process.argv[2] ?? path.join(root, "native-runtime/knowledge-addon.node")
  ) as DistilleryNativeAddon;
  const runtime = new addon.WebDistilleryRuntime();
  let values: unknown;
  try {
    values = JSON.parse(
      await runtime.run(
        "distillery_cookie_values_strict",
        JSON.stringify(request),
        '{"mode":"none"}'
      )
    );
  } finally {
    runtime.cancel();
    await runtime.shutdown();
  }
  if (
    !Array.isArray(values) ||
    values.length !== request.values.length ||
    values.some((value) => typeof value !== "string")
  )
    throw Error("Invalid native reply");
  const output = JSON.stringify({ ok: true, values });
  if (Buffer.byteLength(output) > COOKIE_CRYPTO_OUTPUT_BYTES)
    throw Error("Output limit");
  process.stdout.write(output);
}
void main().catch(() => {
  // Native/provider diagnostics can contain secrets. Only a fixed domain error leaves this process.
  process.stdout.write(JSON.stringify({ ok: false }));
  process.exitCode = 1;
});
