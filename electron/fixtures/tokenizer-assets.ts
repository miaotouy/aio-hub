// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { BUILTIN_TOKENIZER_ASSET_SOURCES } from "../../src/shared/tokenizers/builtin-tokenizer-assets-manifest";

const require = createRequire(import.meta.url);
const compressed = new Map<string, Promise<Buffer>>();

/** Same installed data and gzip layout as the production Vite asset plugin; no tokenizer mocks. */
export async function installBundledTokenizerFixture(
  directory: string,
  id = "gpt4o"
) {
  const target = path.join(directory, id);
  const source =
    BUILTIN_TOKENIZER_ASSET_SOURCES[
      id as keyof typeof BUILTIN_TOKENIZER_ASSET_SOURCES
    ];
  if (!source) throw new Error(`Unknown fixture tokenizer: ${id}`);
  await fs.mkdir(target, { recursive: true });
  for (const name of ["tokenizer.json", "tokenizer_config.json"]) {
    const key = `${id}/${name}`;
    let pending = compressed.get(key);
    if (!pending) {
      pending = fs
        .readFile(
          "directory" in source
            ? fileURLToPath(
                new URL(`../../${source.directory}/${name}`, import.meta.url)
              )
            : require.resolve(`${source.packageName}/models/${name}`)
        )
        .then((bytes) => gzipSync(bytes));
      compressed.set(key, pending);
    }
    await fs.writeFile(path.join(target, `${name}.gz`), await pending);
  }
}
