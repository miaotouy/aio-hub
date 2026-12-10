// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/** All desktop dev/build entry points prepare the same bundled guide resources. */
export function guideSkillPlugin(): Plugin {
  let prepared = false;
  return {
    name: "aiohub-guide-skill",
    apply: (_config, env) => env.mode !== "test",
    buildStart() {
      if (prepared) return;
      execFileSync(
        process.platform === "win32" ? "bun.exe" : "bun",
        ["scripts/docs/build-guide-skill.ts"],
        {
          cwd: fileURLToPath(new URL("../../", import.meta.url)),
          stdio: "inherit",
          windowsHide: true,
        }
      );
      prepared = true;
    },
  };
}
