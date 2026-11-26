// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import path from "node:path";
import { text } from "node:stream/consumers";

async function main() {
  const { code, options } = JSON.parse(await text(process.stdin));
  const entry = path.resolve(process.argv[1]);
  const addon = createRequire(entry)(
    path.join(path.dirname(entry), "native-runtime", "knowledge-addon.node")
  ) as { formatPhp(code: string, configuration: string): string };
  let reply;
  try {
    reply = { formatted: addon.formatPhp(code, JSON.stringify(options ?? {})) };
  } catch (error) {
    reply = {
      error: error instanceof Error ? error.message : "PHP 格式化失败",
    };
  }
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(JSON.stringify(reply), (error) =>
      error ? reject(error) : resolve()
    );
  });
}

await main().catch(() => {
  process.exitCode = 1;
});
