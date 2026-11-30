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

import { createRequire } from "node:module";
import { existsSync, rmSync } from "node:fs";
import { parseCommandLine } from "typescript";

const require = createRequire(import.meta.url);

// Full-project Vue checks need more than Node's default heap; keep caller overrides.
const env = { ...process.env };
if (!/--max[-_]old[-_]space[-_]size(?:=|\s)/.test(env.NODE_OPTIONS ?? "")) {
  env.NODE_OPTIONS = (
    (env.NODE_OPTIONS ?? "") + " --max-old-space-size=6144"
  ).trim();
}

export async function runTypecheck(args: string[]): Promise<number> {
  const { options } = parseCommandLine(args);
  const cache = options.incremental ? options.tsBuildInfoFile : undefined;
  const hadCache = !!cache && existsSync(cache);
  const run = () =>
    Bun.spawn(["node", require.resolve("vue-tsc/bin/vue-tsc.js"), ...args], {
      env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    }).exited;

  let exitCode = await run();
  // Cached Vue template diagnostics can survive even when a clean check passes.
  // Rebuild an existing cache once; fresh failures and interruptions exit directly.
  if (cache && hadCache && (exitCode === 1 || exitCode === 2)) {
    console.warn("[Typecheck] 增量检查失败，正在清理类型缓存并重新检查一次…");
    rmSync(cache, { force: true });
    exitCode = await run();
  }
  return exitCode;
}

if (import.meta.main) {
  process.exit(await runTypecheck(process.argv.slice(2)));
}
